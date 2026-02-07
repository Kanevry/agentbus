export interface Event {
	id: string;
	source: string;
	type: string;
	payload: Record<string, unknown>;
	timestamp: Date;
	metadata?: Record<string, unknown>;
}

export interface HandlerContext {
	event: Event;
	bus: { emit: (event: Omit<Event, "id" | "timestamp">) => Promise<void> };
	logger: {
		info: (msg: string) => void;
		error: (msg: string) => void;
		warn: (msg: string) => void;
	};
}

export interface HandlerResult {
	success: boolean;
	data?: unknown;
	error?: string;
	retryable?: boolean;
}

export interface EventHandler {
	name: string;
	pattern: string;
	handle: (ctx: HandlerContext) => Promise<HandlerResult>;
}

export interface AgentAdapter {
	name: string;
	dispatch: (event: Event) => Promise<HandlerResult>;
	healthCheck?: () => Promise<boolean>;
}

export interface QueueAdapter {
	enqueue: (event: Event, handler: string) => Promise<void>;
	dequeue: (handler: string) => Promise<Event | null>;
	acknowledge: (event: Event, handler: string) => Promise<void>;
	size: (handler: string) => Promise<number>;
}

export interface EventStoreAdapter {
	store: (event: Event) => Promise<void>;
	get: (id: string) => Promise<Event | null>;
	query: (filter: EventFilter) => Promise<Event[]>;
}

export interface EventFilter {
	source?: string;
	type?: string;
	after?: Date;
	before?: Date;
	limit?: number;
}

export interface Route {
	pattern: string;
	handler: string;
	priority?: number;
}

export type RoutePattern = string;

export interface AgentBusConfig {
	handlers?: EventHandler[];
	agents?: AgentAdapter[];
	queue?: QueueAdapter;
	store?: EventStoreAdapter;
	routes?: Route[];
	port?: number;
	metrics?: import("./metrics").MetricsCollector;
}
