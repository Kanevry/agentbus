import { describe, expect, it, vi } from "vitest";
import { AgentBus } from "../src/agent-bus";
import { MemoryQueue } from "../src/queue/memory";
import type { EventHandler, HandlerResult } from "../src/types";

describe("AgentBus", () => {
	it("should create an instance", () => {
		const bus = new AgentBus();
		expect(bus).toBeDefined();
	});

	it("should register handlers", () => {
		const handler: EventHandler = {
			name: "test-handler",
			pattern: "github:*",
			handle: async () => ({ success: true }),
		};

		const bus = new AgentBus({ handlers: [handler] });
		expect(bus.getHandler("test-handler")).toBeDefined();
		expect(bus.getHandlers()).toHaveLength(1);
	});

	it("should emit events and route to handlers", async () => {
		const handleFn = vi.fn(async (): Promise<HandlerResult> => ({ success: true, data: "ok" }));

		const handler: EventHandler = {
			name: "issue-handler",
			pattern: "github:issues.*",
			handle: handleFn,
		};

		const bus = new AgentBus({ handlers: [handler] });

		await bus.emit({
			source: "github",
			type: "issues.opened",
			payload: { title: "Test issue" },
		});

		expect(handleFn).toHaveBeenCalledOnce();
		const ctx = handleFn.mock.calls[0][0];
		expect(ctx.event.source).toBe("github");
		expect(ctx.event.type).toBe("issues.opened");
	});

	it("should not route to non-matching handlers", async () => {
		const handleFn = vi.fn(async (): Promise<HandlerResult> => ({ success: true }));

		const handler: EventHandler = {
			name: "issue-handler",
			pattern: "github:issues.*",
			handle: handleFn,
		};

		const bus = new AgentBus({ handlers: [handler] });

		await bus.emit({
			source: "stripe",
			type: "payment.completed",
			payload: {},
		});

		expect(handleFn).not.toHaveBeenCalled();
	});

	it("should handle errors gracefully", async () => {
		const handler: EventHandler = {
			name: "failing-handler",
			pattern: "test:*",
			handle: async () => {
				throw new Error("Handler failed");
			},
		};

		const bus = new AgentBus({ handlers: [handler] });

		// Should not throw
		await expect(bus.emit({ source: "test", type: "event", payload: {} })).resolves.not.toThrow();
	});

	it("should use queue when configured", async () => {
		const queue = new MemoryQueue();
		const handler: EventHandler = {
			name: "queued-handler",
			pattern: "test:*",
			handle: async () => ({ success: true }),
		};

		const bus = new AgentBus({ handlers: [handler], queue });

		await bus.emit({ source: "test", type: "event", payload: {} });

		const size = await queue.size("queued-handler");
		expect(size).toBe(1);
	});

	it("should store events when store is configured", async () => {
		const stored: unknown[] = [];
		const bus = new AgentBus({
			store: {
				store: async (event) => {
					stored.push(event);
				},
				get: async () => null,
				query: async () => [],
			},
		});

		await bus.emit({ source: "test", type: "event", payload: { data: 1 } });
		expect(stored).toHaveLength(1);
	});
});
