import { createHash } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";

/**
 * WebSocket frame opcodes per RFC 6455.
 */
const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_BINARY = 0x2;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;

/**
 * Magic GUID used in the WebSocket handshake (RFC 6455 Section 4.2.2).
 */
const WS_MAGIC_GUID = "258EAFA5-E914-47DA-95CA-5AB9AA63C625";

export interface WebSocketServerConfig {
	/** Path to accept WebSocket upgrades on. Default: "/ws" */
	path?: string;
	/** Ping interval in ms. Default: 30000 */
	pingInterval?: number;
}

/**
 * Lightweight WebSocket server for broadcasting events to connected clients.
 *
 * Implements the WebSocket protocol (RFC 6455) using only Node.js built-in
 * modules. Designed for server-to-client event streaming — clients connect
 * and receive JSON-encoded events via text frames.
 */
export class EventWebSocketServer {
	private readonly path: string;
	private readonly pingIntervalMs: number;
	private clients = new Set<Socket>();
	private pingTimer: ReturnType<typeof setInterval> | null = null;

	constructor(config?: WebSocketServerConfig) {
		this.path = config?.path ?? "/ws";
		this.pingIntervalMs = config?.pingInterval ?? 30_000;
	}

	/**
	 * Attach to an existing HTTP server to handle WebSocket upgrade requests.
	 * Only requests whose URL matches the configured `path` will be upgraded.
	 */
	attach(server: Server): void {
		server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
			this.handleUpgrade(req, socket, head);
		});

		this.startPingInterval();
	}

	/**
	 * Broadcast an event to all connected clients as a JSON text frame.
	 * Clients that fail to receive (back-pressure / destroyed) are silently removed.
	 */
	broadcast(event: { type: string; source: string; data: unknown; timestamp: string }): void {
		const payload = JSON.stringify(event);
		const frame = encodeTextFrame(payload);

		for (const socket of this.clients) {
			if (socket.destroyed) {
				this.clients.delete(socket);
				continue;
			}

			// Check for back-pressure: if the socket's write buffer is very full,
			// skip this client rather than risk memory exhaustion.
			if (socket.writableLength > 1024 * 1024) {
				continue;
			}

			socket.write(frame, (err) => {
				if (err) {
					this.removeClient(socket);
				}
			});
		}
	}

	/** Get the number of connected clients. */
	get clientCount(): number {
		return this.clients.size;
	}

	/** Close all connections and stop the ping interval. */
	close(): void {
		this.stopPingInterval();

		for (const socket of this.clients) {
			sendCloseFrame(socket, 1001, "server shutting down");
			socket.destroy();
		}
		this.clients.clear();
	}

	// ---------------------------------------------------------------------------
	// Upgrade handshake
	// ---------------------------------------------------------------------------

	private handleUpgrade(req: IncomingMessage, socket: Socket, _head: Buffer): void {
		const url = req.url ?? "/";

		// Only handle upgrades on our configured path.
		if (url.split("?")[0] !== this.path) {
			return;
		}

		const upgradeHeader = (req.headers.upgrade ?? "").toLowerCase();
		if (upgradeHeader !== "websocket") {
			socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
			return;
		}

		const key = req.headers["sec-websocket-key"];
		if (!key) {
			socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
			return;
		}

		const acceptKey = createHash("sha1")
			.update(key + WS_MAGIC_GUID)
			.digest("base64");

		const responseHeaders = [
			"HTTP/1.1 101 Switching Protocols",
			"Upgrade: websocket",
			"Connection: Upgrade",
			`Sec-WebSocket-Accept: ${acceptKey}`,
			"",
			"",
		].join("\r\n");

		socket.write(responseHeaders);

		// Disable Nagle's algorithm for lower latency.
		socket.setNoDelay(true);

		this.addClient(socket);
	}

	// ---------------------------------------------------------------------------
	// Client management
	// ---------------------------------------------------------------------------

	private addClient(socket: Socket): void {
		this.clients.add(socket);

		// Buffer for accumulating partial frame data from the client.
		let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);

		socket.on("data", (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			buffer = this.processFrames(socket, buffer);
		});

		socket.on("close", () => {
			this.removeClient(socket);
		});

		socket.on("error", () => {
			this.removeClient(socket);
		});
	}

	private removeClient(socket: Socket): void {
		this.clients.delete(socket);
		if (!socket.destroyed) {
			socket.destroy();
		}
	}

	// ---------------------------------------------------------------------------
	// Frame processing (client → server)
	// ---------------------------------------------------------------------------

	/**
	 * Process as many complete frames as possible from `buffer`.
	 * Returns the unconsumed remainder of the buffer.
	 */
	private processFrames(socket: Socket, buffer: Buffer<ArrayBufferLike>): Buffer<ArrayBufferLike> {
		let buf = buffer;

		while (buf.length >= 2) {
			const result = parseFrame(buf);
			if (result === null) {
				// Not enough data yet — wait for more.
				break;
			}

			const { opcode, payload, totalLength } = result;
			buf = buf.subarray(totalLength);

			this.handleFrame(socket, opcode, payload);
		}

		// Safety valve: if a client sends an absurdly large buffer without
		// completing a frame, disconnect them to avoid memory issues.
		if (buf.length > 1024 * 1024) {
			this.removeClient(socket);
			return Buffer.alloc(0);
		}

		return buf;
	}

	private handleFrame(socket: Socket, opcode: number, payload: Buffer): void {
		switch (opcode) {
			case OPCODE_TEXT:
			case OPCODE_BINARY:
			case OPCODE_CONTINUATION:
				// We are a broadcast-only server. We silently ignore text/binary
				// messages from clients but keep the connection alive.
				break;

			case OPCODE_PING:
				sendPongFrame(socket, payload);
				break;

			case OPCODE_PONG:
				// Client responded to our ping. Nothing to do.
				break;

			case OPCODE_CLOSE:
				sendCloseFrame(socket, 1000, "");
				this.removeClient(socket);
				break;

			default:
				// Unknown opcode — close with protocol error.
				sendCloseFrame(socket, 1002, "unsupported opcode");
				this.removeClient(socket);
				break;
		}
	}

	// ---------------------------------------------------------------------------
	// Keepalive pings
	// ---------------------------------------------------------------------------

	private startPingInterval(): void {
		this.stopPingInterval();

		this.pingTimer = setInterval(() => {
			const pingFrame = encodeControlFrame(OPCODE_PING, Buffer.alloc(0));

			for (const socket of this.clients) {
				if (socket.destroyed) {
					this.clients.delete(socket);
					continue;
				}
				socket.write(pingFrame, (err) => {
					if (err) {
						this.removeClient(socket);
					}
				});
			}
		}, this.pingIntervalMs);

		// Allow the process to exit even if the interval is still running.
		if (this.pingTimer.unref) {
			this.pingTimer.unref();
		}
	}

	private stopPingInterval(): void {
		if (this.pingTimer !== null) {
			clearInterval(this.pingTimer);
			this.pingTimer = null;
		}
	}
}

// =============================================================================
// WebSocket frame encoding / decoding helpers (RFC 6455)
// =============================================================================

/**
 * Encode a UTF-8 string as a WebSocket text frame (opcode 0x1, unmasked).
 * Server-to-client frames MUST NOT be masked.
 */
function encodeTextFrame(text: string): Buffer {
	const payload = Buffer.from(text, "utf-8");
	return buildFrame(OPCODE_TEXT, payload);
}

/**
 * Encode a control frame (ping, pong, close).
 * Control frames MUST have a payload of 125 bytes or less.
 */
function encodeControlFrame(opcode: number, payload: Buffer): Buffer {
	return buildFrame(opcode, payload);
}

/**
 * Build a complete WebSocket frame. Server-to-client frames have mask bit = 0.
 *
 * Frame layout (RFC 6455 Section 5.2):
 *   Byte 0: FIN (1) | RSV1-3 (0) | opcode (4 bits)
 *   Byte 1: MASK (0) | payload length (7 bits or extended)
 *   [Extended payload length: 2 bytes (16-bit) or 8 bytes (64-bit)]
 *   Payload data
 */
function buildFrame(opcode: number, payload: Buffer): Buffer {
	const length = payload.length;
	let headerSize: number;
	let extendedLengthBytes: number;

	if (length < 126) {
		headerSize = 2;
		extendedLengthBytes = 0;
	} else if (length < 65536) {
		headerSize = 4; // 2 base + 2 extended
		extendedLengthBytes = 2;
	} else {
		headerSize = 10; // 2 base + 8 extended
		extendedLengthBytes = 8;
	}

	const frame = Buffer.alloc(headerSize + length);

	// Byte 0: FIN bit set (0x80) + opcode.
	frame[0] = 0x80 | opcode;

	// Byte 1: Mask bit = 0, payload length.
	if (extendedLengthBytes === 0) {
		frame[1] = length;
	} else if (extendedLengthBytes === 2) {
		frame[1] = 126;
		frame.writeUInt16BE(length, 2);
	} else {
		frame[1] = 127;
		// JavaScript numbers can safely represent up to 2^53, but we write as
		// a 64-bit big-endian unsigned int. Upper 32 bits first.
		frame.writeUInt32BE(Math.floor(length / 0x1_0000_0000), 2);
		frame.writeUInt32BE(length >>> 0, 6);
	}

	payload.copy(frame, headerSize);
	return frame;
}

/**
 * Send a WebSocket close frame to the client.
 */
function sendCloseFrame(socket: Socket, code: number, reason: string): void {
	if (socket.destroyed) {
		return;
	}

	const reasonBuf = Buffer.from(reason, "utf-8");
	// Close frame payload: 2-byte status code + optional reason (max 123 bytes).
	const maxReason = Math.min(reasonBuf.length, 123);
	const payload = Buffer.alloc(2 + maxReason);
	payload.writeUInt16BE(code, 0);
	reasonBuf.copy(payload, 2, 0, maxReason);

	const frame = encodeControlFrame(OPCODE_CLOSE, payload);
	socket.write(frame, () => {
		// Frame sent; caller is responsible for destroying the socket if needed.
	});
}

/**
 * Send a pong frame echoing the received payload.
 */
function sendPongFrame(socket: Socket, payload: Buffer): void {
	if (socket.destroyed) {
		return;
	}
	// Pong payload must be <= 125 bytes (same as received ping).
	const safePayload = payload.length > 125 ? payload.subarray(0, 125) : payload;
	const frame = encodeControlFrame(OPCODE_PONG, safePayload);
	socket.write(frame);
}

/**
 * Parse a single WebSocket frame from `buffer`.
 *
 * Returns `null` if there isn't enough data for a complete frame.
 * Client-to-server frames MUST be masked (mask bit = 1).
 */
function parseFrame(
	buffer: Buffer,
): { opcode: number; payload: Buffer; totalLength: number } | null {
	if (buffer.length < 2) {
		return null;
	}

	const firstByte = buffer[0];
	const secondByte = buffer[1];

	const opcode = firstByte & 0x0f;
	const isMasked = (secondByte & 0x80) !== 0;
	let payloadLength = secondByte & 0x7f;

	let offset = 2;

	// Extended payload length.
	if (payloadLength === 126) {
		if (buffer.length < 4) {
			return null;
		}
		payloadLength = buffer.readUInt16BE(2);
		offset = 4;
	} else if (payloadLength === 127) {
		if (buffer.length < 10) {
			return null;
		}
		// Read 64-bit length. Reject frames > 2^53 (JavaScript safe integer limit).
		const high = buffer.readUInt32BE(2);
		const low = buffer.readUInt32BE(6);
		payloadLength = high * 0x1_0000_0000 + low;
		if (payloadLength > Number.MAX_SAFE_INTEGER) {
			// Frame too large to handle safely. Return an empty close payload
			// so the caller will tear down the connection.
			return { opcode: OPCODE_CLOSE, payload: Buffer.alloc(0), totalLength: buffer.length };
		}
		offset = 10;
	}

	// Reject absurdly large frames early.
	if (payloadLength > 16 * 1024 * 1024) {
		return { opcode: OPCODE_CLOSE, payload: Buffer.alloc(0), totalLength: buffer.length };
	}

	let maskKey: Buffer | null = null;
	if (isMasked) {
		if (buffer.length < offset + 4) {
			return null;
		}
		maskKey = buffer.subarray(offset, offset + 4);
		offset += 4;
	}

	if (buffer.length < offset + payloadLength) {
		return null; // Not enough data yet.
	}

	let payload = buffer.subarray(offset, offset + payloadLength);

	// Unmask client-to-server payload.
	if (maskKey) {
		payload = unmaskPayload(payload, maskKey);
	}

	return {
		opcode,
		payload,
		totalLength: offset + payloadLength,
	};
}

/**
 * XOR-unmask a payload using the 4-byte mask key (RFC 6455 Section 5.3).
 */
function unmaskPayload(data: Buffer, maskKey: Buffer): Buffer {
	const output = Buffer.alloc(data.length);
	for (let i = 0; i < data.length; i++) {
		output[i] = data[i] ^ maskKey[i % 4];
	}
	return output;
}
