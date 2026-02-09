import type { ConnectionOptions, Job } from "bullmq";
import { Queue } from "bullmq";
import type { Event, QueueAdapter } from "../types";

export interface BullMQQueueConfig {
	connection: ConnectionOptions;
	prefix?: string;
}

interface SerializedEvent {
	id: string;
	source: string;
	type: string;
	payload: Record<string, unknown>;
	timestamp: string;
	metadata?: Record<string, unknown>;
}

function serializeEvent(event: Event): SerializedEvent {
	return {
		...event,
		timestamp: event.timestamp.toISOString(),
	};
}

function deserializeEvent(data: SerializedEvent): Event {
	return {
		...data,
		timestamp: new Date(data.timestamp),
	};
}

export class BullMQQueue implements QueueAdapter {
	private queues = new Map<string, Queue>();
	private config: BullMQQueueConfig;
	private prefix: string;

	constructor(config: BullMQQueueConfig) {
		this.config = config;
		this.prefix = config.prefix ?? "agentbus";
	}

	getQueue(handler: string): Queue {
		const existing = this.queues.get(handler);
		if (existing) return existing;

		const queue = new Queue(handler, {
			connection: this.config.connection,
			prefix: this.prefix,
		});

		this.queues.set(handler, queue);
		return queue;
	}

	async enqueue(event: Event, handler: string): Promise<void> {
		const queue = this.getQueue(handler);
		const serialized = serializeEvent(event);

		await queue.add(event.type, serialized, {
			jobId: `${event.id}-${handler}`,
			removeOnComplete: true,
			removeOnFail: false,
		});
	}

	async dequeue(handler: string): Promise<Event | null> {
		const queue = this.getQueue(handler);

		// getNextJob requires a token to acquire the job lock.
		// NOTE: getNextJob is available on the Queue instance at runtime but not
		// in the public BullMQ type definitions (it lives on Worker).  We cast to
		// `any` here until the adapter is refactored to use a Worker.
		const token = `agentbus-${handler}-${Date.now()}`;
		const job = await (queue as any).getNextJob(token);

		if (!job) return null;

		const event = deserializeEvent(job.data as SerializedEvent);

		// Attach the job reference as a non-enumerable property for acknowledge to use
		Object.defineProperty(event, "_bullmqJob", {
			value: job,
			enumerable: false,
			writable: false,
			configurable: true,
		});

		return event;
	}

	async acknowledge(event: Event, handler: string): Promise<void> {
		const job = (event as Event & { _bullmqJob?: Job })._bullmqJob;

		if (job) {
			// Complete the job using its lock token
			await job.moveToCompleted(undefined, job.token ?? "0", false);
			return;
		}

		// Fallback: find the job by ID in the queue
		const queue = this.getQueue(handler);
		const jobId = `${event.id}-${handler}`;
		const found = await queue.getJob(jobId);

		if (found) {
			await found.moveToCompleted(undefined, found.token ?? "0", false);
		}
	}

	async size(handler: string): Promise<number> {
		const queue = this.getQueue(handler);
		const counts = await queue.getJobCounts("waiting", "active");
		return (counts.waiting ?? 0) + (counts.active ?? 0);
	}

	async close(): Promise<void> {
		const closePromises = [...this.queues.values()].map((queue) => queue.close());
		await Promise.all(closePromises);
		this.queues.clear();
	}
}
