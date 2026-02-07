import type { Event, EventFilter, EventStoreAdapter } from "../types";

export class SqliteEventStore implements EventStoreAdapter {
	private events = new Map<string, Event>();

	async store(event: Event): Promise<void> {
		this.events.set(event.id, event);
	}

	async get(id: string): Promise<Event | null> {
		return this.events.get(id) ?? null;
	}

	async query(filter: EventFilter): Promise<Event[]> {
		let results = [...this.events.values()];

		if (filter.source) {
			results = results.filter((e) => e.source === filter.source);
		}
		if (filter.type) {
			results = results.filter((e) => e.type === filter.type);
		}
		if (filter.after) {
			const after = filter.after;
			results = results.filter((e) => e.timestamp > after);
		}
		if (filter.before) {
			const before = filter.before;
			results = results.filter((e) => e.timestamp < before);
		}

		results.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

		if (filter.limit) {
			results = results.slice(0, filter.limit);
		}

		return results;
	}
}
