import type { Event, QueueAdapter } from "../types";

export class MemoryQueue implements QueueAdapter {
	private queues = new Map<string, Event[]>();

	async enqueue(event: Event, handler: string): Promise<void> {
		const queue = this.queues.get(handler) ?? [];
		queue.push(event);
		this.queues.set(handler, queue);
	}

	async dequeue(handler: string): Promise<Event | null> {
		const queue = this.queues.get(handler);
		if (!queue || queue.length === 0) return null;
		return queue.shift() ?? null;
	}

	async acknowledge(_event: Event, _handler: string): Promise<void> {
		// In-memory queue: no-op (already removed on dequeue)
	}

	async size(handler: string): Promise<number> {
		return this.queues.get(handler)?.length ?? 0;
	}

	clear(): void {
		this.queues.clear();
	}
}
