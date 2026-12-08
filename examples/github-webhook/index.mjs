import { createServer } from "node:http";
import { AgentBus, verifyGitHubWebhook } from "agentbus";

const secret = process.env.GITHUB_WEBHOOK_SECRET;
if (!secret) throw new Error("Set GITHUB_WEBHOOK_SECRET before starting the example.");

const bus = new AgentBus({
	handlers: [{
		name: "github-events",
		pattern: "github:*",
		handle: async ({ event, logger }) => {
			logger.info(`Received ${event.type} delivery ${event.metadata?.delivery}`);
			return { success: true };
		},
	}],
});

const server = createServer(async (req, res) => {
	if (req.method !== "POST" || req.url !== "/webhooks/github") {
		res.writeHead(404).end("Not found");
		return;
	}

	try {
		const chunks = [];
		let size = 0;
		for await (const chunk of req) {
			size += chunk.length;
			if (size > 1024 * 1024) {
				res.writeHead(413).end("Payload too large");
				return;
			}
			chunks.push(chunk);
		}
		const rawBody = Buffer.concat(chunks).toString("utf8");
		const result = verifyGitHubWebhook(req.headers, rawBody, secret);
		if (!result.verified) {
			res.writeHead(401).end(result.error ?? "Invalid webhook");
			return;
		}

		await bus.emit({
			source: "github",
			type: result.event,
			payload: result.payload,
			metadata: { delivery: result.delivery },
		});
		res.writeHead(202).end("Accepted");
	} catch (error) {
		console.error(error);
		if (!res.headersSent) res.writeHead(500).end("Webhook processing failed");
	}
});

server.listen(Number(process.env.PORT ?? 3001), "0.0.0.0", () => {
	console.log(`GitHub webhook example listening on port ${process.env.PORT ?? 3001}`);
});
