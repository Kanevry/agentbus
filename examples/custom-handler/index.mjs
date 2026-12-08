import { AgentBus } from "agentbus";

const auditHandler = {
	name: "audit",
	pattern: "orders:*",
	async handle({ event, logger }) {
		logger.info(`Audit event ${event.type}: ${JSON.stringify(event.payload)}`);
		return { success: true };
	},
};

const bus = new AgentBus({ handlers: [auditHandler] });
await bus.emit({
	source: "orders",
	type: "created",
	payload: { orderId: "order-123", total: 49.99 },
});
