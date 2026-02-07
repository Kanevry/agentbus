import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AgentBus } from "./agent-bus";
import type { MetricsCollector } from "./metrics";

export interface ServerConfig {
	port?: number;
	host?: string;
}

export class AgentBusServer {
	private server: Server | null = null;
	private bus: AgentBus;
	private config: ServerConfig;
	private connections = new Set<import("node:net").Socket>();
	private metrics?: MetricsCollector;

	constructor(bus: AgentBus, config?: ServerConfig) {
		this.bus = bus;
		this.config = {
			port: config?.port ?? 3000,
			host: config?.host ?? "127.0.0.1",
		};
		this.metrics = bus.getMetrics();
	}

	async start(): Promise<void> {
		if (this.server) {
			throw new Error("Server is already running");
		}

		return new Promise<void>((resolve, reject) => {
			const server = createServer((req, res) => {
				this.handleRequest(req, res);
			});

			server.on("connection", (socket) => {
				this.connections.add(socket);
				socket.on("close", () => {
					this.connections.delete(socket);
				});
			});

			server.on("error", (err) => {
				reject(err);
			});

			server.listen(this.config.port, this.config.host, () => {
				this.server = server;
				resolve();
			});
		});
	}

	async stop(): Promise<void> {
		if (!this.server) {
			return;
		}

		const server = this.server;
		this.server = null;

		// Destroy all open connections to allow graceful shutdown
		for (const socket of this.connections) {
			socket.destroy();
		}
		this.connections.clear();

		return new Promise<void>((resolve, reject) => {
			server.close((err) => {
				if (err) {
					reject(err);
				} else {
					resolve();
				}
			});
		});
	}

	private handleRequest(req: IncomingMessage, res: ServerResponse): void {
		const method = req.method?.toUpperCase() ?? "";
		const url = req.url ?? "/";

		// CORS headers for local development
		res.setHeader("Content-Type", "application/json");

		if (method === "GET" && url === "/api/health") {
			this.handleHealth(res);
			return;
		}

		if (method === "GET" && url === "/metrics") {
			this.handleMetrics(res);
			return;
		}

		if (method === "POST" && url === "/api/events") {
			this.handleEvents(req, res).catch((err) => {
				this.sendJson(res, 500, {
					error: "Internal server error",
					message: err instanceof Error ? err.message : "Unknown error",
				});
			});
			return;
		}

		if (method === "POST" && url.startsWith("/api/webhooks/")) {
			const source = url.slice("/api/webhooks/".length).split("?")[0];
			if (!source) {
				this.sendJson(res, 400, {
					error: "Bad request",
					message: "Webhook source name is required",
				});
				return;
			}
			this.handleWebhook(source, req, res).catch((err) => {
				this.sendJson(res, 500, {
					error: "Internal server error",
					message: err instanceof Error ? err.message : "Unknown error",
				});
			});
			return;
		}

		this.sendJson(res, 404, {
			error: "Not found",
			message: `No route matches ${method} ${url}`,
		});
	}

	private async handleEvents(req: IncomingMessage, res: ServerResponse): Promise<void> {
		let body: string;
		try {
			body = await this.readBody(req);
		} catch {
			this.sendJson(res, 400, {
				error: "Bad request",
				message: "Failed to read request body",
			});
			return;
		}

		let payload: unknown;
		try {
			payload = JSON.parse(body);
		} catch {
			this.sendJson(res, 400, {
				error: "Bad request",
				message: "Invalid JSON in request body",
			});
			return;
		}

		if (
			typeof payload !== "object" ||
			payload === null ||
			!("type" in payload) ||
			typeof (payload as Record<string, unknown>).type !== "string"
		) {
			this.sendJson(res, 422, {
				error: "Unprocessable entity",
				message: "Event must be an object with at least a 'type' field (string)",
			});
			return;
		}

		const event = payload as Record<string, unknown>;

		await this.bus.emit({
			type: event.type as string,
			source: (event.source as string) ?? "http",
			payload: (event.payload ?? event.data ?? {}) as Record<string, unknown>,
			...(event.metadata ? { metadata: event.metadata as Record<string, unknown> } : {}),
		});

		this.sendJson(res, 202, { accepted: true });
	}

	private async handleWebhook(
		source: string,
		req: IncomingMessage,
		res: ServerResponse,
	): Promise<void> {
		let body: string;
		try {
			body = await this.readBody(req);
		} catch {
			this.sendJson(res, 400, {
				error: "Bad request",
				message: "Failed to read request body",
			});
			return;
		}

		let payload: unknown;
		try {
			payload = body.length > 0 ? JSON.parse(body) : {};
		} catch {
			this.sendJson(res, 400, {
				error: "Bad request",
				message: "Invalid JSON in request body",
			});
			return;
		}

		await this.bus.emit({
			type: `webhook.${source}`,
			source,
			payload: payload as Record<string, unknown>,
			metadata: {
				webhookSource: source,
				receivedAt: new Date().toISOString(),
				headers: {
					"content-type": req.headers["content-type"] ?? "",
					"user-agent": req.headers["user-agent"] ?? "",
					"x-request-id": req.headers["x-request-id"] ?? "",
				},
			},
		});

		this.sendJson(res, 202, { accepted: true, source });
	}

	private handleHealth(res: ServerResponse): void {
		const handlers = this.bus.getHandlers();
		const mem = process.memoryUsage();
		this.sendJson(res, 200, {
			status: "ok",
			uptime: process.uptime(),
			handlers: handlers.length,
			timestamp: new Date().toISOString(),
			memory: {
				rss: mem.rss,
				heapUsed: mem.heapUsed,
				heapTotal: mem.heapTotal,
				external: mem.external,
			},
			metrics: this.metrics ? "enabled" : "disabled",
		});
	}

	private handleMetrics(res: ServerResponse): void {
		if (!this.metrics) {
			const body = "# No metrics collector configured\n";
			res.writeHead(200, {
				"Content-Type": "text/plain; version=0.0.4; charset=utf-8",
				"Content-Length": Buffer.byteLength(body),
			});
			res.end(body);
			return;
		}

		const body = this.metrics.serialize();
		res.writeHead(200, {
			"Content-Type": "text/plain; version=0.0.4; charset=utf-8",
			"Content-Length": Buffer.byteLength(body),
		});
		res.end(body);
	}

	private readBody(req: IncomingMessage): Promise<string> {
		return new Promise<string>((resolve, reject) => {
			const chunks: Buffer[] = [];
			let size = 0;
			const maxSize = 1024 * 1024; // 1 MB limit

			req.on("data", (chunk: Buffer) => {
				size += chunk.length;
				if (size > maxSize) {
					req.destroy();
					reject(new Error("Request body too large"));
					return;
				}
				chunks.push(chunk);
			});

			req.on("end", () => {
				resolve(Buffer.concat(chunks).toString("utf-8"));
			});

			req.on("error", (err) => {
				reject(err);
			});
		});
	}

	private sendJson(res: ServerResponse, status: number, data: unknown): void {
		const body = JSON.stringify(data);
		res.writeHead(status, {
			"Content-Type": "application/json",
			"Content-Length": Buffer.byteLength(body),
		});
		res.end(body);
	}
}
