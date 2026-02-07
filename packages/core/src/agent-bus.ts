import { Router } from "./router";
import type { AgentBusConfig, Event, EventHandler, HandlerContext, HandlerResult } from "./types";

export class AgentBus {
	private handlers = new Map<string, EventHandler>();
	private router: Router;
	private config: AgentBusConfig;

	constructor(config: AgentBusConfig = {}) {
		this.config = config;
		this.router = new Router(config.routes ?? []);

		for (const handler of config.handlers ?? []) {
			this.registerHandler(handler);
		}
	}

	registerHandler(handler: EventHandler): void {
		this.handlers.set(handler.name, handler);
		this.router.addRoute({ pattern: handler.pattern, handler: handler.name });
	}

	async emit(event: Omit<Event, "id" | "timestamp">): Promise<void> {
		const fullEvent: Event = {
			...event,
			id: crypto.randomUUID(),
			timestamp: new Date(),
		};

		// Store event if store adapter is configured
		if (this.config.store) {
			await this.config.store.store(fullEvent);
		}

		// Route event to matching handlers
		const matchingHandlers = this.router.match(fullEvent);

		for (const handlerName of matchingHandlers) {
			const handler = this.handlers.get(handlerName);
			if (!handler) continue;

			if (this.config.queue) {
				await this.config.queue.enqueue(fullEvent, handlerName);
			} else {
				// Direct execution (no queue)
				await this.executeHandler(handler, fullEvent);
			}
		}
	}

	private async executeHandler(handler: EventHandler, event: Event): Promise<HandlerResult> {
		const ctx: HandlerContext = {
			event,
			bus: { emit: (e) => this.emit(e) },
			logger: {
				info: (msg) => console.log(`[${handler.name}] ${msg}`),
				error: (msg) => console.error(`[${handler.name}] ${msg}`),
				warn: (msg) => console.warn(`[${handler.name}] ${msg}`),
			},
		};

		try {
			return await handler.handle(ctx);
		} catch (error) {
			const message = error instanceof Error ? error.message : "Unknown error";
			return { success: false, error: message, retryable: true };
		}
	}

	getHandler(name: string): EventHandler | undefined {
		return this.handlers.get(name);
	}

	getHandlers(): EventHandler[] {
		return [...this.handlers.values()];
	}

	getRouter(): Router {
		return this.router;
	}
}
