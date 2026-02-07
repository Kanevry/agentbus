import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpAgentAdapter } from "../src/adapters/http";
import type { Event } from "../src/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createMockServer(
	handler: (
		req: import("node:http").IncomingMessage,
		res: import("node:http").ServerResponse,
	) => void,
): Promise<{ server: Server; port: number }> {
	return new Promise((resolve) => {
		const server = createServer(handler);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address() as AddressInfo;
			resolve({ server, port: addr.port });
		});
	});
}

function closeServer(server: Server): Promise<void> {
	return new Promise((resolve, reject) => {
		server.close((err) => (err ? reject(err) : resolve()));
	});
}

function makeEvent(overrides: Partial<Event> = {}): Event {
	return {
		id: "evt-001",
		source: "test",
		type: "test.ping",
		payload: { hello: "world" },
		timestamp: new Date("2026-01-15T12:00:00Z"),
		metadata: { traceId: "abc123" },
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("HttpAgentAdapter", () => {
	let servers: Server[] = [];

	afterEach(async () => {
		for (const s of servers) {
			await closeServer(s).catch(() => {});
		}
		servers = [];
	});

	// -----------------------------------------------------------------------
	// Default config values
	// -----------------------------------------------------------------------

	describe("default config values", () => {
		it("should use the provided name", () => {
			const adapter = new HttpAgentAdapter({
				name: "my-agent",
				url: "http://127.0.0.1:9999",
			});
			expect(adapter.name).toBe("my-agent");
		});

		it("should strip trailing slashes from url", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "slash-test",
				url: `http://127.0.0.1:${port}///`,
				maxRetries: 0,
			});

			const result = await adapter.dispatch(makeEvent());
			expect(result.success).toBe(true);
		});
	});

	// -----------------------------------------------------------------------
	// Successful dispatch
	// -----------------------------------------------------------------------

	describe("successful dispatch", () => {
		it("should dispatch event and return success with response data", async () => {
			let receivedBody = "";

			const { server, port } = await createMockServer((req, res) => {
				const chunks: Buffer[] = [];
				req.on("data", (chunk: Buffer) => chunks.push(chunk));
				req.on("end", () => {
					receivedBody = Buffer.concat(chunks).toString("utf8");
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ received: true }));
				});
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "test-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
			});

			const event = makeEvent();
			const result = await adapter.dispatch(event);

			expect(result.success).toBe(true);
			expect(result.data).toEqual({ received: true });

			// Verify the request body was correctly serialized
			const parsed = JSON.parse(receivedBody);
			expect(parsed.id).toBe("evt-001");
			expect(parsed.source).toBe("test");
			expect(parsed.type).toBe("test.ping");
			expect(parsed.payload).toEqual({ hello: "world" });
			expect(parsed.timestamp).toBe("2026-01-15T12:00:00.000Z");
			expect(parsed.metadata).toEqual({ traceId: "abc123" });
		});

		it("should handle non-JSON response body gracefully", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(200, { "Content-Type": "text/plain" });
				res.end("OK");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "text-response",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
			});

			const result = await adapter.dispatch(makeEvent());
			expect(result.success).toBe(true);
			expect(result.data).toBeUndefined();
		});
	});

	// -----------------------------------------------------------------------
	// Failed dispatch (non-2xx)
	// -----------------------------------------------------------------------

	describe("failed dispatch", () => {
		it("should return failure with retryable flag for 500 errors", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(500, { "Content-Type": "text/plain" });
				res.end("Internal Server Error");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "failing-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 1,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(result.success).toBe(false);
			expect(result.retryable).toBe(true);
			expect(result.error).toContain("failing-adapter");
			expect(result.error).toContain("Failed after 2 attempts");
		});

		it("should return non-retryable failure for 400 errors", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("Bad Request");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "bad-request-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 3,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(result.success).toBe(false);
			expect(result.retryable).toBe(false);
			expect(result.error).toContain("bad-request-adapter");
			expect(result.error).toContain("400");
		});

		it("should return non-retryable failure for 404 errors", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(404, { "Content-Type": "text/plain" });
				res.end("Not Found");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "not-found-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(result.success).toBe(false);
			expect(result.retryable).toBe(false);
		});
	});

	// -----------------------------------------------------------------------
	// Timeout handling
	// -----------------------------------------------------------------------

	describe("timeout handling", () => {
		it("should time out on slow server and retry", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				// Never respond - simulate a hanging server
				setTimeout(() => {
					res.writeHead(200);
					res.end("too late");
				}, 5000);
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "slow-adapter",
				url: `http://127.0.0.1:${port}`,
				timeout: 50,
				maxRetries: 0,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(result.success).toBe(false);
			expect(result.error).toContain("timed out");
		});
	});

	// -----------------------------------------------------------------------
	// Health check
	// -----------------------------------------------------------------------

	describe("healthCheck", () => {
		it("should return true when health endpoint returns 200", async () => {
			const { server, port } = await createMockServer((req, res) => {
				if (req.url === "/health") {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ status: "ok" }));
				} else {
					res.writeHead(404);
					res.end();
				}
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "healthy-adapter",
				url: `http://127.0.0.1:${port}`,
			});

			const healthy = await adapter.healthCheck();
			expect(healthy).toBe(true);
		});

		it("should return false when health endpoint returns non-200", async () => {
			const { server, port } = await createMockServer((_req, res) => {
				res.writeHead(503);
				res.end();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "unhealthy-adapter",
				url: `http://127.0.0.1:${port}`,
			});

			const healthy = await adapter.healthCheck();
			expect(healthy).toBe(false);
		});

		it("should return false when server is unreachable", async () => {
			const adapter = new HttpAgentAdapter({
				name: "unreachable",
				url: "http://127.0.0.1:1",
				timeout: 100,
			});

			const healthy = await adapter.healthCheck();
			expect(healthy).toBe(false);
		});

		it("should use custom health path", async () => {
			let requestedPath = "";

			const { server, port } = await createMockServer((req, res) => {
				requestedPath = req.url ?? "";
				res.writeHead(200);
				res.end();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "custom-health",
				url: `http://127.0.0.1:${port}`,
				healthPath: "/api/status",
			});

			await adapter.healthCheck();
			expect(requestedPath).toBe("/api/status");
		});

		it("should normalize health path without leading slash", async () => {
			let requestedPath = "";

			const { server, port } = await createMockServer((req, res) => {
				requestedPath = req.url ?? "";
				res.writeHead(200);
				res.end();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "no-leading-slash",
				url: `http://127.0.0.1:${port}`,
				healthPath: "status",
			});

			await adapter.healthCheck();
			expect(requestedPath).toBe("/status");
		});
	});

	// -----------------------------------------------------------------------
	// Retry logic
	// -----------------------------------------------------------------------

	describe("retry logic", () => {
		it("should retry the correct number of times on retryable errors", async () => {
			let requestCount = 0;

			const { server, port } = await createMockServer((_req, res) => {
				requestCount++;
				res.writeHead(500, { "Content-Type": "text/plain" });
				res.end("Server Error");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "retry-counter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 2,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			// 1 initial + 2 retries = 3 total requests
			expect(requestCount).toBe(3);
			expect(result.success).toBe(false);
			expect(result.retryable).toBe(true);
			expect(result.error).toContain("Failed after 3 attempts");
		});

		it("should succeed on retry if server recovers", async () => {
			let requestCount = 0;

			const { server, port } = await createMockServer((_req, res) => {
				requestCount++;
				if (requestCount < 3) {
					res.writeHead(503, { "Content-Type": "text/plain" });
					res.end("Unavailable");
				} else {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ recovered: true }));
				}
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "recovering-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 3,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(requestCount).toBe(3);
			expect(result.success).toBe(true);
			expect(result.data).toEqual({ recovered: true });
		});

		it("should not retry non-retryable status codes", async () => {
			let requestCount = 0;

			const { server, port } = await createMockServer((_req, res) => {
				requestCount++;
				res.writeHead(422, { "Content-Type": "text/plain" });
				res.end("Unprocessable Entity");
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "no-retry-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 3,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			// Should only make 1 request (no retries for 422)
			expect(requestCount).toBe(1);
			expect(result.success).toBe(false);
			expect(result.retryable).toBe(false);
		});

		it("should retry on network errors", async () => {
			let requestCount = 0;

			const { server, port } = await createMockServer((_req, res) => {
				requestCount++;
				// Destroy the socket to simulate network error
				res.socket?.destroy();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "network-error-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 1,
				retryDelay: 10,
			});

			const result = await adapter.dispatch(makeEvent());

			expect(requestCount).toBe(2); // 1 initial + 1 retry
			expect(result.success).toBe(false);
			expect(result.retryable).toBe(true);
		});

		it("should retry on retryable status codes (429, 502, 503, 504)", async () => {
			const retryableCodes = [429, 502, 503, 504];

			for (const code of retryableCodes) {
				let requestCount = 0;

				const { server, port } = await createMockServer((_req, res) => {
					requestCount++;
					res.writeHead(code);
					res.end();
				});
				servers.push(server);

				const adapter = new HttpAgentAdapter({
					name: `retry-${code}`,
					url: `http://127.0.0.1:${port}`,
					maxRetries: 1,
					retryDelay: 10,
				});

				const result = await adapter.dispatch(makeEvent());

				expect(requestCount).toBe(2); // 1 initial + 1 retry
				expect(result.success).toBe(false);
				expect(result.retryable).toBe(true);
			}
		});
	});

	// -----------------------------------------------------------------------
	// Custom headers
	// -----------------------------------------------------------------------

	describe("custom headers", () => {
		it("should send custom headers with the request", async () => {
			let receivedHeaders: Record<string, string | string[] | undefined> = {};

			const { server, port } = await createMockServer((req, res) => {
				receivedHeaders = req.headers;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "headers-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
				headers: {
					Authorization: "Bearer test-token-123",
					"X-Custom-Header": "custom-value",
				},
			});

			await adapter.dispatch(makeEvent());

			expect(receivedHeaders["authorization"]).toBe("Bearer test-token-123");
			expect(receivedHeaders["x-custom-header"]).toBe("custom-value");
		});

		it("should always include Content-Type: application/json", async () => {
			let receivedHeaders: Record<string, string | string[] | undefined> = {};

			const { server, port } = await createMockServer((req, res) => {
				receivedHeaders = req.headers;
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "content-type-adapter",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
			});

			await adapter.dispatch(makeEvent());

			expect(receivedHeaders["content-type"]).toBe("application/json");
		});

		it("should allow overriding Content-Type header", async () => {
			let receivedHeaders: Record<string, string | string[] | undefined> = {};

			const { server, port } = await createMockServer((req, res) => {
				receivedHeaders = req.headers;
				res.writeHead(200);
				res.end();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "override-ct",
				url: `http://127.0.0.1:${port}`,
				maxRetries: 0,
				headers: {
					"Content-Type": "application/vnd.custom+json",
				},
			});

			await adapter.dispatch(makeEvent());

			expect(receivedHeaders["content-type"]).toBe("application/vnd.custom+json");
		});

		it("should send custom headers on health check too", async () => {
			let receivedHeaders: Record<string, string | string[] | undefined> = {};

			const { server, port } = await createMockServer((req, res) => {
				receivedHeaders = req.headers;
				res.writeHead(200);
				res.end();
			});
			servers.push(server);

			const adapter = new HttpAgentAdapter({
				name: "health-headers",
				url: `http://127.0.0.1:${port}`,
				headers: {
					"X-API-Key": "secret-key",
				},
			});

			await adapter.healthCheck();

			expect(receivedHeaders["x-api-key"]).toBe("secret-key");
		});
	});
});
