import { AgentBus } from "agentbus";

const bus = new AgentBus({
	handlers: [{
		name: "greet",
		pattern: "demo:greeting",
		handle: async ({ event, logger }) => {
			logger.info(`Hello, ${event.payload.name}!`);
			return { success: true };
		},
	}],
});

await bus.emit({ source: "demo", type: "greeting", payload: { name: "AgentBus" } });
