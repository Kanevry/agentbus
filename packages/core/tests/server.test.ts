import http from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentBus } from "../src/agent-bus";
import { MetricsCollector } from "../src/metrics";
import { AgentBusServer } from "../src/server";

// ---------------------------------------------------------------------------
// HTTP request helper
// ---------------------------------------------------------------------------

function request(
	port: number,
	method: string,
	path: string,
	body?: string,
): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				hostname: "127.0.0.1",
				port,
				method,
				path,
				headers: body ? { "content-type": "application/json" } : {},
			},
			(res) => {
				let data = "";
				res.on("data", (chunk) => {
					data += chunk;
				});
				res.on("end", () => resolve({ status: res.statusCode!, body: data }));
			},
		);
		req.on("error", reject);
		if (body) req.write(body);
		req.end();
	});
}

function randomPort(): number {
	return 10000 + Math.floor(Math.random() * 50000);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("AgentBusServer", () => {
	let bus: AgentBus;
	let server: AgentBusServer;
	let port: number;

	beforeEach(() => {
		port = randomPort();
		bus = new AgentBus();
	});

	afterEach(async () => {
		await server?.stop();
	});

	// ---------------------------------------------------------------------------
	// Start / Stop
	// ---------------------------------------------------------------------------

	describe("lifecycle", () => {
		it("should start and accept requests", async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();

			const res = await request(port, "GET", "/api/health");
			expect(res.status).toBe(200);
		});

		it("should stop cleanly and refuse connections afterwards", async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
			await server.stop();

			await expect(request(port, "GET", "/api/health")).rejects.toThrow();
		});

		it("should throw when starting an already-running server", async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();

			await expect(server.start()).rejects.toThrow("Server is already running");
		});

		it("should be safe to call stop on a server that was never started", async () => {
			server = new AgentBusServer(bus, { port });
			// Should not throw
			await expect(server.stop()).resolves.toBeUndefined();
		});
	});

	// ---------------------------------------------------------------------------
	// POST /api/events
	// ---------------------------------------------------------------------------

	describe("POST /api/events", () => {
		beforeEach(async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
		});

		it("should accept a valid event and return 202", async () => {
			const res = await request(
				port,
				"POST",
				"/api/events",
				JSON.stringify({ type: "push", source: "github", data: { ref: "main" } }),
			);

			expect(res.status).toBe(202);
			const json = JSON.parse(res.body);
			expect(json.accepted).toBe(true);
		});

		it("should return 400 for invalid JSON", async () => {
			const res = await request(port, "POST", "/api/events", "not json{{{");

			expect(res.status).toBe(400);
			const json = JSON.parse(res.body);
			expect(json.error).toBe("Bad request");
			expect(json.message).toContain("Invalid JSON");
		});

		it("should return 422 when type field is missing", async () => {
			const res = await request(
				port,
				"POST",
				"/api/events",
				JSON.stringify({ source: "github", data: {} }),
			);

			expect(res.status).toBe(422);
			const json = JSON.parse(res.body);
			expect(json.error).toBe("Unprocessable entity");
			expect(json.message).toContain("type");
		});

		it("should return 422 when type field is not a string", async () => {
			const res = await request(
				port,
				"POST",
				"/api/events",
				JSON.stringify({ type: 123, source: "github" }),
			);

			expect(res.status).toBe(422);
			const json = JSON.parse(res.body);
			expect(json.error).toBe("Unprocessable entity");
		});

		it("should return 422 when body is a JSON array instead of object", async () => {
			const res = await request(port, "POST", "/api/events", JSON.stringify([1, 2, 3]));

			expect(res.status).toBe(422);
		});

		it("should emit the event on the bus", async () => {
			const emitSpy = vi.spyOn(bus, "emit");

			await request(
				port,
				"POST",
				"/api/events",
				JSON.stringify({ type: "deployment.started", source: "vercel", data: { id: "d1" } }),
			);

			expect(emitSpy).toHaveBeenCalledOnce();
			const emitted = emitSpy.mock.calls[0][0];
			expect(emitted.type).toBe("deployment.started");
			expect(emitted.source).toBe("vercel");
		});

		it("should default source to 'http' when not provided", async () => {
			const emitSpy = vi.spyOn(bus, "emit");

			await request(port, "POST", "/api/events", JSON.stringify({ type: "test.event" }));

			expect(emitSpy).toHaveBeenCalledOnce();
			const emitted = emitSpy.mock.calls[0][0];
			expect(emitted.source).toBe("http");
		});
	});

	// ---------------------------------------------------------------------------
	// POST /api/webhooks/:source
	// ---------------------------------------------------------------------------

	describe("POST /api/webhooks/:source", () => {
		beforeEach(async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
		});

		it("should accept a webhook and return 202 with source", async () => {
			const res = await request(
				port,
				"POST",
				"/api/webhooks/stripe",
				JSON.stringify({ id: "evt_123", type: "payment_intent.succeeded" }),
			);

			expect(res.status).toBe(202);
			const json = JSON.parse(res.body);
			expect(json.accepted).toBe(true);
			expect(json.source).toBe("stripe");
		});

		it("should emit event with correct type and source", async () => {
			const emitSpy = vi.spyOn(bus, "emit");

			await request(
				port,
				"POST",
				"/api/webhooks/github",
				JSON.stringify({ action: "opened", issue: { number: 42 } }),
			);

			expect(emitSpy).toHaveBeenCalledOnce();
			const emitted = emitSpy.mock.calls[0][0];
			expect(emitted.type).toBe("webhook.github");
			expect(emitted.source).toBe("github");
		});

		it("should include webhook metadata in the emitted event", async () => {
			const emitSpy = vi.spyOn(bus, "emit");

			await request(
				port,
				"POST",
				"/api/webhooks/slack",
				JSON.stringify({ event: { type: "message" } }),
			);

			const emitted = emitSpy.mock.calls[0][0];
			expect(emitted.metadata).toBeDefined();
			expect(emitted.metadata!.webhookSource).toBe("slack");
			expect(emitted.metadata!.receivedAt).toBeDefined();
			expect(emitted.metadata!.headers).toBeDefined();
		});

		it("should accept an empty body for webhooks", async () => {
			const res = await request(port, "POST", "/api/webhooks/ping", "");

			expect(res.status).toBe(202);
		});

		it("should return 400 for invalid JSON in webhook body", async () => {
			const res = await request(port, "POST", "/api/webhooks/github", "not-json{bad");

			expect(res.status).toBe(400);
			const json = JSON.parse(res.body);
			expect(json.message).toContain("Invalid JSON");
		});
	});

	// ---------------------------------------------------------------------------
	// GET /api/health
	// ---------------------------------------------------------------------------

	describe("GET /api/health", () => {
		beforeEach(async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
		});

		it("should return 200 with health information", async () => {
			const res = await request(port, "GET", "/api/health");

			expect(res.status).toBe(200);
			const json = JSON.parse(res.body);
			expect(json.status).toBe("ok");
			expect(typeof json.uptime).toBe("number");
			expect(typeof json.handlers).toBe("number");
			expect(json.timestamp).toBeDefined();
		});

		it("should report the correct number of handlers", async () => {
			const busWithHandlers = new AgentBus({
				handlers: [
					{ name: "h1", pattern: "test:*", handle: async () => ({ success: true }) },
					{ name: "h2", pattern: "other:*", handle: async () => ({ success: true }) },
				],
			});
			await server.stop();
			server = new AgentBusServer(busWithHandlers, { port });
			await server.start();

			const res = await request(port, "GET", "/api/health");
			const json = JSON.parse(res.body);
			expect(json.handlers).toBe(2);
		});

		it("should include memory usage information", async () => {
			const res = await request(port, "GET", "/api/health");
			const json = JSON.parse(res.body);

			expect(json.memory).toBeDefined();
			expect(typeof json.memory.rss).toBe("number");
			expect(typeof json.memory.heapUsed).toBe("number");
			expect(typeof json.memory.heapTotal).toBe("number");
		});

		it("should report metrics as disabled when no MetricsCollector is configured", async () => {
			const res = await request(port, "GET", "/api/health");
			const json = JSON.parse(res.body);

			expect(json.metrics).toBe("disabled");
		});

		it("should report metrics as enabled when MetricsCollector is configured", async () => {
			const metricsCollector = new MetricsCollector();
			const busWithMetrics = new AgentBus({ metrics: metricsCollector });
			await server.stop();
			server = new AgentBusServer(busWithMetrics, { port });
			await server.start();

			const res = await request(port, "GET", "/api/health");
			const json = JSON.parse(res.body);

			expect(json.metrics).toBe("enabled");
		});
	});

	// ---------------------------------------------------------------------------
	// GET /metrics
	// ---------------------------------------------------------------------------

	describe("GET /metrics", () => {
		it("should return Prometheus text format when metrics are configured", async () => {
			const metricsCollector = new MetricsCollector();
			metricsCollector.increment("agentbus_events_total", { type: "test", source: "http" });

			const busWithMetrics = new AgentBus({ metrics: metricsCollector });
			server = new AgentBusServer(busWithMetrics, { port });
			await server.start();

			const res = await request(port, "GET", "/metrics");

			expect(res.status).toBe(200);
			expect(res.body).toContain("# HELP agentbus_events_total");
			expect(res.body).toContain("# TYPE agentbus_events_total counter");
			expect(res.body).toContain("agentbus_events_total");
		});

		it("should return a placeholder message when no metrics collector is configured", async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();

			const res = await request(port, "GET", "/metrics");

			expect(res.status).toBe(200);
			expect(res.body).toContain("No metrics collector configured");
		});
	});

	// ---------------------------------------------------------------------------
	// 404 - Unknown routes
	// ---------------------------------------------------------------------------

	describe("unknown routes", () => {
		beforeEach(async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
		});

		it("should return 404 for unknown GET paths", async () => {
			const res = await request(port, "GET", "/api/nonexistent");

			expect(res.status).toBe(404);
			const json = JSON.parse(res.body);
			expect(json.error).toBe("Not found");
			expect(json.message).toContain("GET /api/nonexistent");
		});

		it("should return 404 for unknown POST paths", async () => {
			const res = await request(port, "POST", "/api/unknown", JSON.stringify({ test: true }));

			expect(res.status).toBe(404);
		});

		it("should return 404 for unsupported methods on known paths", async () => {
			const res = await request(port, "DELETE", "/api/events");

			expect(res.status).toBe(404);
		});
	});

	// ---------------------------------------------------------------------------
	// Body size limit
	// ---------------------------------------------------------------------------

	describe("body size limit", () => {
		beforeEach(async () => {
			server = new AgentBusServer(bus, { port });
			await server.start();
		});

		it("should reject bodies larger than 1MB", async () => {
			// Create a payload slightly over 1MB
			const largeData = "x".repeat(1024 * 1024 + 100);
			const body = JSON.stringify({ type: "test", data: largeData });

			// The server calls req.destroy() when the body exceeds 1MB,
			// which tears down the socket. This surfaces as either a
			// response with an error status or a connection-level error
			// ("socket hang up" / ECONNRESET).
			try {
				const res = await request(port, "POST", "/api/events", body);
				// If we got a response, it must be an error status
				expect(res.status).toBeGreaterThanOrEqual(400);
			} catch (err: unknown) {
				// Connection destroyed before a response could be sent
				expect(err).toBeDefined();
				const message = err instanceof Error ? err.message : String(err);
				expect(message.includes("socket hang up") || message.includes("ECONNRESET")).toBe(true);
			}
		});

		it("should accept bodies under 1MB", async () => {
			// ~500KB payload
			const data = "y".repeat(500 * 1024);
			const body = JSON.stringify({ type: "test.large", source: "test", data });

			const res = await request(port, "POST", "/api/events", body);
			expect(res.status).toBe(202);
		});
	});
});
