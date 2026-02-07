import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import net from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventWebSocketServer } from "../src/websocket";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Connect a raw TCP socket and perform the WebSocket handshake. */
async function connectWebSocket(port: number, path = "/ws"): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			socket.destroy();
			reject(new Error("Connection timed out"));
		}, 5000);

		const socket = net.connect(port, "127.0.0.1", () => {
			const key = Buffer.from(crypto.randomUUID()).toString("base64");
			socket.write(
				`GET ${path} HTTP/1.1\r\n` +
					`Host: 127.0.0.1:${port}\r\n` +
					`Upgrade: websocket\r\n` +
					`Connection: Upgrade\r\n` +
					`Sec-WebSocket-Key: ${key}\r\n` +
					`Sec-WebSocket-Version: 13\r\n\r\n`,
			);
			socket.once("data", (data) => {
				clearTimeout(timeout);
				const response = data.toString();
				if (response.includes("101")) {
					resolve(socket);
				} else {
					socket.destroy();
					reject(new Error("WebSocket upgrade failed: " + response));
				}
			});
		});
		socket.on("error", (err) => {
			clearTimeout(timeout);
			reject(err);
		});
	});
}

/**
 * Attempt a WebSocket connection and return the raw HTTP response status.
 * Returns null if no response is received within the timeout.
 */
async function attemptUpgrade(
	port: number,
	path: string,
	timeoutMs = 500,
): Promise<{ status: number; socket: net.Socket } | null> {
	return new Promise((resolve) => {
		const timeout = setTimeout(() => {
			socket.destroy();
			resolve(null);
		}, timeoutMs);

		const socket = net.connect(port, "127.0.0.1", () => {
			const key = Buffer.from(crypto.randomUUID()).toString("base64");
			socket.write(
				`GET ${path} HTTP/1.1\r\n` +
					`Host: 127.0.0.1:${port}\r\n` +
					`Upgrade: websocket\r\n` +
					`Connection: Upgrade\r\n` +
					`Sec-WebSocket-Key: ${key}\r\n` +
					`Sec-WebSocket-Version: 13\r\n\r\n`,
			);
			socket.once("data", (data) => {
				clearTimeout(timeout);
				const response = data.toString();
				const statusMatch = response.match(/HTTP\/1\.1 (\d+)/);
				const status = statusMatch ? Number.parseInt(statusMatch[1], 10) : 0;
				resolve({ status, socket });
			});
		});
		socket.on("error", () => {
			clearTimeout(timeout);
			resolve(null);
		});
	});
}

/**
 * Read a text frame from a WebSocket data buffer (server-to-client, unmasked).
 * Returns the decoded UTF-8 string or null if not a text frame.
 */
function readTextFrame(data: Buffer): string | null {
	if (data.length < 2) return null;
	const opcode = data[0] & 0x0f;
	if (opcode !== 1) return null; // not a text frame
	let payloadLength = data[1] & 0x7f;
	let offset = 2;
	if (payloadLength === 126) {
		payloadLength = data.readUInt16BE(2);
		offset = 4;
	} else if (payloadLength === 127) {
		const high = data.readUInt32BE(2);
		const low = data.readUInt32BE(6);
		payloadLength = high * 0x100000000 + low;
		offset = 10;
	}
	return data.subarray(offset, offset + payloadLength).toString("utf-8");
}

/**
 * Send a raw HTTP upgrade request with a non-websocket Upgrade header.
 * Returns the HTTP response string or null on timeout.
 */
async function sendBadUpgrade(
	port: number,
	path: string,
	upgradeValue: string,
	timeoutMs = 1000,
): Promise<string | null> {
	return new Promise((resolve) => {
		const timeout = setTimeout(() => {
			socket.destroy();
			resolve(null);
		}, timeoutMs);

		const socket = net.connect(port, "127.0.0.1", () => {
			const key = Buffer.from(crypto.randomUUID()).toString("base64");
			socket.write(
				`GET ${path} HTTP/1.1\r\n` +
					`Host: 127.0.0.1:${port}\r\n` +
					`Upgrade: ${upgradeValue}\r\n` +
					`Connection: Upgrade\r\n` +
					`Sec-WebSocket-Key: ${key}\r\n` +
					`Sec-WebSocket-Version: 13\r\n\r\n`,
			);
			socket.once("data", (data) => {
				clearTimeout(timeout);
				resolve(data.toString());
				socket.destroy();
			});
		});
		socket.on("error", () => {
			clearTimeout(timeout);
			resolve(null);
		});
	});
}

/** Wait for a specified number of milliseconds. */
function wait(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Build a masked WebSocket close frame to send from client to server.
 * Client-to-server frames MUST be masked per RFC 6455.
 */
function buildMaskedCloseFrame(code: number): Buffer {
	const maskKey = Buffer.from([0x12, 0x34, 0x56, 0x78]);
	const payload = Buffer.alloc(2);
	payload.writeUInt16BE(code, 0);

	// Mask the payload
	const maskedPayload = Buffer.alloc(payload.length);
	for (let i = 0; i < payload.length; i++) {
		maskedPayload[i] = payload[i] ^ maskKey[i % 4];
	}

	// Frame: FIN + opcode 0x8 (close), mask bit + length, mask key, masked payload
	const frame = Buffer.alloc(2 + 4 + maskedPayload.length);
	frame[0] = 0x88; // FIN + close opcode
	frame[1] = 0x80 | maskedPayload.length; // mask bit + length
	maskKey.copy(frame, 2);
	maskedPayload.copy(frame, 6);
	return frame;
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("EventWebSocketServer", () => {
	let httpServer: Server;
	let wsServer: EventWebSocketServer;
	let port: number;
	const sockets: net.Socket[] = [];

	// Track all connections to the HTTP server so we can force-close them
	const serverConnections = new Set<net.Socket>();

	beforeEach(async () => {
		httpServer = createServer();
		httpServer.on("connection", (socket) => {
			serverConnections.add(socket);
			socket.on("close", () => serverConnections.delete(socket));
		});

		// Use pingInterval of 60s to avoid interference during tests
		wsServer = new EventWebSocketServer({ path: "/ws", pingInterval: 60_000 });
		wsServer.attach(httpServer);

		// Listen on a random available port
		await new Promise<void>((resolve) => {
			httpServer.listen(0, "127.0.0.1", () => {
				const addr = httpServer.address();
				port = typeof addr === "object" && addr !== null ? addr.port : 0;
				resolve();
			});
		});
	});

	afterEach(async () => {
		// Close all test client sockets
		for (const socket of sockets) {
			if (!socket.destroyed) {
				socket.destroy();
			}
		}
		sockets.length = 0;

		// Close WebSocket server (disconnects WS clients)
		wsServer.close();

		// Destroy any remaining server-side connections to allow server.close() to complete
		for (const conn of serverConnections) {
			conn.destroy();
		}
		serverConnections.clear();

		// Close HTTP server
		await new Promise<void>((resolve) => {
			httpServer.close(() => resolve());
		});
	});

	/** Helper to connect and track the socket for cleanup. */
	async function connect(path = "/ws"): Promise<net.Socket> {
		const socket = await connectWebSocket(port, path);
		sockets.push(socket);
		return socket;
	}

	// -----------------------------------------------------------------------
	// Connection & Upgrade
	// -----------------------------------------------------------------------

	it("accepts WebSocket upgrades on the configured path", async () => {
		const socket = await connect("/ws");

		expect(socket.destroyed).toBe(false);
		// Give the server a moment to register the client
		await wait(50);
		expect(wsServer.clientCount).toBe(1);
	});

	it("rejects upgrade requests on the wrong path", async () => {
		// The server ignores upgrades on non-matching paths (returns early
		// without sending a response). We verify by checking that no response
		// arrives within a reasonable timeout.
		const result = await attemptUpgrade(port, "/wrong", 500);

		// No response should be received - result is null (timed out)
		expect(result).toBeNull();

		// Verify that no client was registered
		expect(wsServer.clientCount).toBe(0);
	});

	it("rejects non-WebSocket upgrade requests", async () => {
		// Send an upgrade request with a non-websocket Upgrade header value.
		// Node.js fires the 'upgrade' event for any Connection: Upgrade request.
		// The WS server checks the Upgrade header and responds 400 if not "websocket".
		const response = await sendBadUpgrade(port, "/ws", "h2c");

		expect(response).not.toBeNull();
		expect(response).toContain("400");
	});

	// -----------------------------------------------------------------------
	// Client count
	// -----------------------------------------------------------------------

	it("tracks client count on connect", async () => {
		expect(wsServer.clientCount).toBe(0);

		await connect();
		await wait(50);
		expect(wsServer.clientCount).toBe(1);

		await connect();
		await wait(50);
		expect(wsServer.clientCount).toBe(2);
	});

	it("decrements client count when client sends close frame", async () => {
		const socket = await connect();
		await connect();
		await wait(50);
		expect(wsServer.clientCount).toBe(2);

		// Send a proper WebSocket close frame (masked, as required by RFC 6455)
		const closeFrame = buildMaskedCloseFrame(1000);
		socket.write(closeFrame);

		// Wait for the server to process the close frame and remove the client
		await wait(200);
		expect(wsServer.clientCount).toBe(1);
	});

	// -----------------------------------------------------------------------
	// Broadcast
	// -----------------------------------------------------------------------

	it("broadcasts a message to all connected clients", async () => {
		const client1 = await connect();
		const client2 = await connect();
		await wait(50);

		const event = {
			type: "test.event",
			source: "unit-test",
			data: { message: "hello" },
			timestamp: new Date().toISOString(),
		};

		// Set up listeners before broadcasting
		const received1 = new Promise<string>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error("Timeout waiting for broadcast")), 3000);
			client1.once("data", (data) => {
				clearTimeout(timeout);
				const text = readTextFrame(data);
				if (text !== null) resolve(text);
				else reject(new Error("Not a text frame"));
			});
		});

		const received2 = new Promise<string>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error("Timeout waiting for broadcast")), 3000);
			client2.once("data", (data) => {
				clearTimeout(timeout);
				const text = readTextFrame(data);
				if (text !== null) resolve(text);
				else reject(new Error("Not a text frame"));
			});
		});

		wsServer.broadcast(event);

		const [msg1, msg2] = await Promise.all([received1, received2]);
		const parsed1 = JSON.parse(msg1);
		const parsed2 = JSON.parse(msg2);

		expect(parsed1.type).toBe("test.event");
		expect(parsed1.source).toBe("unit-test");
		expect(parsed1.data).toEqual({ message: "hello" });

		expect(parsed2.type).toBe("test.event");
		expect(parsed2.source).toBe("unit-test");
	});

	it("broadcast does not fail when no clients are connected", () => {
		expect(wsServer.clientCount).toBe(0);

		// Should not throw
		wsServer.broadcast({
			type: "test.noop",
			source: "unit-test",
			data: null,
			timestamp: new Date().toISOString(),
		});
	});

	// -----------------------------------------------------------------------
	// Close
	// -----------------------------------------------------------------------

	it("close() disconnects all clients and resets count", async () => {
		await connect();
		await connect();
		await wait(50);

		expect(wsServer.clientCount).toBe(2);

		wsServer.close();
		await wait(100);

		expect(wsServer.clientCount).toBe(0);
	});

	it("close() can be called multiple times safely", () => {
		wsServer.close();
		wsServer.close();
		// Should not throw
		expect(wsServer.clientCount).toBe(0);
	});

	// -----------------------------------------------------------------------
	// Multiple clients
	// -----------------------------------------------------------------------

	it("handles multiple simultaneous connections", async () => {
		const clients = await Promise.all([connect(), connect(), connect()]);
		await wait(50);

		expect(wsServer.clientCount).toBe(3);

		// Use server-side close to reliably disconnect all clients
		wsServer.close();
		await wait(100);

		expect(wsServer.clientCount).toBe(0);
	});
});
