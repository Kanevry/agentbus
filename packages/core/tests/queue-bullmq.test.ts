import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Event } from "../src/types";

// Mock bullmq module — must be before any import that uses it
const mockAdd = vi.fn();
const mockGetNextJob = vi.fn();
const mockGetJob = vi.fn();
const mockGetJobCounts = vi.fn();
const mockQueueClose = vi.fn();
const mockMoveToCompleted = vi.fn();

const MockQueue = vi.fn().mockImplementation(() => ({
	add: mockAdd,
	getNextJob: mockGetNextJob,
	getJob: mockGetJob,
	getJobCounts: mockGetJobCounts,
	close: mockQueueClose,
}));

vi.mock("bullmq", () => ({
	Queue: MockQueue,
}));

// Import after mock setup
const { BullMQQueue } = await import("../src/queue/bullmq");

function createTestEvent(overrides?: Partial<Event>): Event {
	return {
		id: "evt-001",
		source: "github",
		type: "issues.opened",
		payload: { title: "Test issue" },
		timestamp: new Date("2026-02-09T12:00:00.000Z"),
		...overrides,
	};
}

describe("BullMQQueue", () => {
	let queue: InstanceType<typeof BullMQQueue>;

	beforeEach(() => {
		vi.clearAllMocks();
		queue = new BullMQQueue({
			connection: { host: "localhost", port: 6379 },
		});
	});

	afterEach(async () => {
		await queue.close();
	});

	describe("enqueue", () => {
		it("should add event to the correct handler queue", async () => {
			const event = createTestEvent();

			await queue.enqueue(event, "issue-handler");

			expect(MockQueue).toHaveBeenCalledWith("issue-handler", {
				connection: { host: "localhost", port: 6379 },
				prefix: "agentbus",
			});

			expect(mockAdd).toHaveBeenCalledWith(
				"issues.opened",
				{
					id: "evt-001",
					source: "github",
					type: "issues.opened",
					payload: { title: "Test issue" },
					timestamp: "2026-02-09T12:00:00.000Z",
				},
				{
					jobId: "evt-001-issue-handler",
					removeOnComplete: true,
					removeOnFail: false,
				},
			);
		});

		it("should serialize Date to ISO string", async () => {
			const event = createTestEvent({
				timestamp: new Date("2026-01-15T08:30:00.000Z"),
			});

			await queue.enqueue(event, "handler-a");

			const addedData = mockAdd.mock.calls[0][1];
			expect(addedData.timestamp).toBe("2026-01-15T08:30:00.000Z");
			expect(typeof addedData.timestamp).toBe("string");
		});

		it("should use custom prefix when configured", async () => {
			const customQueue = new BullMQQueue({
				connection: { host: "localhost", port: 6379 },
				prefix: "myapp",
			});

			await customQueue.enqueue(createTestEvent(), "handler-b");

			expect(MockQueue).toHaveBeenCalledWith("handler-b", {
				connection: { host: "localhost", port: 6379 },
				prefix: "myapp",
			});

			await customQueue.close();
		});
	});

	describe("dequeue", () => {
		it("should return null when no jobs available", async () => {
			mockGetNextJob.mockResolvedValue(null);

			const result = await queue.dequeue("empty-handler");

			expect(result).toBeNull();
		});

		it("should return event with Date deserialization", async () => {
			mockGetNextJob.mockResolvedValue({
				data: {
					id: "evt-002",
					source: "stripe",
					type: "payment.completed",
					payload: { amount: 1000 },
					timestamp: "2026-02-09T15:00:00.000Z",
				},
				token: "lock-token-123",
			});

			const event = await queue.dequeue("payment-handler");

			expect(event).not.toBeNull();
			expect(event!.id).toBe("evt-002");
			expect(event!.source).toBe("stripe");
			expect(event!.type).toBe("payment.completed");
			expect(event!.payload).toEqual({ amount: 1000 });
			expect(event!.timestamp).toBeInstanceOf(Date);
			expect(event!.timestamp.toISOString()).toBe("2026-02-09T15:00:00.000Z");
		});

		it("should attach job reference for acknowledgement", async () => {
			const mockJob = {
				data: {
					id: "evt-003",
					source: "test",
					type: "test.event",
					payload: {},
					timestamp: "2026-02-09T10:00:00.000Z",
				},
				token: "token-abc",
			};
			mockGetNextJob.mockResolvedValue(mockJob);

			const event = await queue.dequeue("test-handler");

			expect(event).not.toBeNull();
			// The job reference should be attached as a non-enumerable property
			const descriptor = Object.getOwnPropertyDescriptor(event, "_bullmqJob");
			expect(descriptor).toBeDefined();
			expect(descriptor!.enumerable).toBe(false);
			expect(descriptor!.value).toBe(mockJob);
		});
	});

	describe("acknowledge", () => {
		it("should complete job via attached reference", async () => {
			const mockJob = {
				data: {
					id: "evt-004",
					source: "test",
					type: "test.event",
					payload: {},
					timestamp: "2026-02-09T10:00:00.000Z",
				},
				token: "token-xyz",
				moveToCompleted: mockMoveToCompleted,
			};
			mockGetNextJob.mockResolvedValue(mockJob);

			const event = await queue.dequeue("ack-handler");
			expect(event).not.toBeNull();

			await queue.acknowledge(event!, "ack-handler");

			expect(mockMoveToCompleted).toHaveBeenCalledWith(undefined, "token-xyz", false);
		});

		it("should fall back to finding job by ID", async () => {
			const event = createTestEvent({ id: "evt-005" });

			const mockFoundJob = {
				token: "found-token",
				moveToCompleted: mockMoveToCompleted,
			};
			mockGetJob.mockResolvedValue(mockFoundJob);

			// Event without attached job reference
			await queue.acknowledge(event, "fallback-handler");

			expect(mockGetJob).toHaveBeenCalledWith("evt-005-fallback-handler");
			expect(mockMoveToCompleted).toHaveBeenCalledWith(undefined, "found-token", false);
		});

		it("should handle missing job gracefully", async () => {
			const event = createTestEvent({ id: "evt-006" });
			mockGetJob.mockResolvedValue(null);

			// Should not throw
			await expect(queue.acknowledge(event, "missing-handler")).resolves.not.toThrow();
		});
	});

	describe("size", () => {
		it("should return sum of waiting and active jobs", async () => {
			mockGetJobCounts.mockResolvedValue({ waiting: 5, active: 3 });

			const count = await queue.size("sized-handler");

			expect(count).toBe(8);
			expect(mockGetJobCounts).toHaveBeenCalledWith("waiting", "active");
		});

		it("should return 0 for empty queue", async () => {
			mockGetJobCounts.mockResolvedValue({ waiting: 0, active: 0 });

			const count = await queue.size("empty-handler");

			expect(count).toBe(0);
		});
	});

	describe("separate queues per handler", () => {
		it("should create distinct queues for different handlers", async () => {
			const event = createTestEvent();

			await queue.enqueue(event, "handler-a");
			await queue.enqueue(event, "handler-b");

			// MockQueue should be called twice with different names
			expect(MockQueue).toHaveBeenCalledTimes(2);
			expect(MockQueue).toHaveBeenCalledWith("handler-a", expect.any(Object));
			expect(MockQueue).toHaveBeenCalledWith("handler-b", expect.any(Object));
		});

		it("should reuse queue instance for same handler", async () => {
			const event = createTestEvent();

			await queue.enqueue(event, "handler-a");
			await queue.enqueue(event, "handler-a");

			// MockQueue should be called only once for same handler
			const handlerACalls = MockQueue.mock.calls.filter(
				(call: unknown[]) => call[0] === "handler-a",
			);
			expect(handlerACalls).toHaveLength(1);
		});
	});

	describe("getQueue", () => {
		it("should return the underlying BullMQ queue instance", () => {
			const bullQueue = queue.getQueue("direct-access");

			expect(bullQueue).toBeDefined();
			expect(MockQueue).toHaveBeenCalledWith("direct-access", expect.any(Object));
		});
	});

	describe("close", () => {
		it("should close all queue instances", async () => {
			// Create multiple queues
			queue.getQueue("handler-1");
			queue.getQueue("handler-2");
			queue.getQueue("handler-3");

			await queue.close();

			expect(mockQueueClose).toHaveBeenCalledTimes(3);
		});

		it("should clear the internal queue map", async () => {
			queue.getQueue("handler-x");

			await queue.close();

			// After close, getting the queue again should create a new instance
			MockQueue.mockClear();
			queue.getQueue("handler-x");
			expect(MockQueue).toHaveBeenCalledTimes(1);
		});
	});
});
