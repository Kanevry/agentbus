import { createServer } from "node:http";
import { AgentBus, AgentBusServer, HttpAgentAdapter, MetricsCollector } from "agentbus";

const discordWebhookUrl = process.env.DISCORD_WEBHOOK_URL;
const agentPort = Number(process.env.AGENT_PORT ?? 3001);
const configuredAgentUrl = process.env.AGENT_URL?.trim();
let mockAgentServer;
const agentUrl = configuredAgentUrl || `http://127.0.0.1:${agentPort}/agent`;

if (!configuredAgentUrl) {
	mockAgentServer = createServer(async (req, res) => {
		if (req.method !== "POST" || req.url !== "/agent") {
			res.writeHead(404).end("Not found");
			return;
		}

		try {
			const chunks = [];
			for await (const chunk of req) chunks.push(chunk);
			const event = JSON.parse(Buffer.concat(chunks).toString("utf8"));
			console.log(`[demo-agent] Processed ${event.source}:${event.type}`);
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ success: true }));
		} catch (error) {
			console.error("[demo-agent] Invalid event", error);
			res.writeHead(400).end("Invalid event");
		}
	});
	mockAgentServer.listen(agentPort, "127.0.0.1");
}

const agent = new HttpAgentAdapter({ name: "demo-agent", url: agentUrl });
const metrics = new MetricsCollector();
const bus = new AgentBus({
	metrics,
	handlers: [{
		name: "notifications",
		pattern: "agentbus:*",
		async handle({ event, logger }) {
			const agentResult = await agent.dispatch(event);
			if (!agentResult.success) {
				logger.error(agentResult.error ?? "Agent dispatch failed");
				return agentResult;
			}
			logger.info(`Agent processed ${event.type}`);
			if (!discordWebhookUrl) return agentResult;

			const response = await fetch(discordWebhookUrl, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ content: `AgentBus event: ${event.type}` }),
			});
			if (!response.ok) {
				logger.error(`Discord webhook returned HTTP ${response.status}`);
				return { success: false, error: `Discord webhook returned HTTP ${response.status}` };
			}
			return agentResult;
		},
	}],
});

const server = new AgentBusServer(bus, {
	host: "0.0.0.0",
	port: Number(process.env.PORT ?? 3000),
});
await server.start();
console.log(`AgentBus listening on port ${process.env.PORT ?? 3000}`);

for (const signal of ["SIGINT", "SIGTERM"]) {
	process.on(signal, async () => {
		await server.stop();
		if (mockAgentServer) {
			await new Promise((resolve, reject) => {
				mockAgentServer.close((error) => (error ? reject(error) : resolve()));
			});
		}
		process.exit(0);
	});
}
