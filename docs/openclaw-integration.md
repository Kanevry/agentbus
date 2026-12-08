# OpenClaw integration

OpenClaw can run multiple agents and connect them to chat channels. AgentBus complements it by accepting events over HTTP and routing them to handlers. OpenClaw owns its agents, models, and Discord channel; AgentBus owns webhook ingestion and event routing.

> OpenClaw's configuration schema changes over time. Validate changes against the version installed on your gateway with `openclaw config schema` and `openclaw doctor`. Merge these examples into your existing `openclaw.json`; do not replace an existing configuration.

## Prerequisites

- Node.js supported by the installed OpenClaw release (check the [install guide](https://docs.openclaw.ai/install)); AgentBus itself supports Node.js 20+.
- A Discord bot configured in OpenClaw and access to the target Discord channel.
- AgentBus installed and a handler that should receive events.
- A private network path from the OpenClaw host to the AgentBus HTTP server.

## 1. Install and configure OpenClaw

Follow the [official OpenClaw installation guide](https://docs.openclaw.ai/install), then complete `openclaw onboard` on the machine that will run the Gateway. Configure at least one model provider and verify that the Gateway starts before adding the integration below.

Install and configure the Discord channel plugin according to the [Discord channel guide](https://docs.openclaw.ai/channels/discord). Create or select a Discord channel, copy its channel ID, and restrict bot access to the users who should interact with it.

## 2. Start AgentBus

Create a small AgentBus service with an event handler:

```ts
import { AgentBus, AgentBusServer } from "agentbus";

const bus = new AgentBus({
	handlers: [
		{
			name: "openclaw-events",
			pattern: "openclaw:*",
			handle: async ({ event, logger }) => {
				logger.info(`Received ${event.type}`);
				// Add the application-specific OpenClaw action here.
				return { success: true };
			},
		},
	],
});

const server = new AgentBusServer(bus, { host: "127.0.0.1", port: 3000 });
await server.start();
```

The HTTP API is available at `POST /api/events`. Keep it on a trusted network; the generic event endpoint is not an authenticated public webhook receiver.

## 3. Configure agents

OpenClaw reads JSON5 from `~/.openclaw/openclaw.json` by default. Keep channel and provider credentials in the gateway's normal secret store; do not commit them. The following illustrates a default model and two named agents. Replace model IDs with providers and models enabled for your installation:

```json5
{
  agents: {
    defaults: {
      model: { primary: "anthropic/claude-opus-4-6" },
    },
    entries: {
      main: {
        name: "Main",
        model: { primary: "anthropic/claude-opus-4-6" },
        subagents: { allowAgents: ["triage"] },
      },
      triage: { name: "Triage", model: { primary: "openai/gpt-5.4-mini" } },
    },
  },
}
```

The model identifiers are examples only. Confirm that the provider is configured and the model is available for your OpenClaw release before starting the gateway.

### Bind a Discord channel to an agent

Agent bindings are configured at the root of `openclaw.json` in `bindings`. Merge a binding for the channel into your existing file:

```json5
{
  bindings: [
    {
      agentId: "triage",
      match: {
        channel: "discord",
        peer: { kind: "channel", id: "YOUR_DISCORD_CHANNEL_ID" },
      },
    },
  ],
}
```

Bindings follow OpenClaw's routing rules. Confirm the exact `match` fields accepted by your installed schema (`openclaw config schema`) and use the channel ID, not the channel name. Configure Discord access restrictions so only intended users can address the agent.

## 4. Route AgentBus events to an OpenClaw agent

OpenClaw's HTTP hooks provide a supported bridge from an AgentBus handler to an agent. Enable the hook endpoint and restrict it to the intended agent:

```json5
{
  hooks: {
    enabled: true,
    token: "${OPENCLAW_HOOK_TOKEN}",
    path: "/hooks",
    allowedAgentIds: ["triage"],
    allowRequestSessionKey: false,
  },
}
```

Set `OPENCLAW_HOOK_TOKEN` in the OpenClaw Gateway service environment and in the AgentBus process environment. Use a dedicated long random value, keep the endpoint on a trusted network, and do not commit the token. OpenClaw's hook token is an ingress credential, not an authenticated user identity.

An AgentBus handler can forward a matching event to that agent:

```ts
const hookToken = process.env.OPENCLAW_HOOK_TOKEN;
const gatewayUrl = process.env.OPENCLAW_GATEWAY_URL;

if (!hookToken || !gatewayUrl) {
	throw new Error("Set OPENCLAW_HOOK_TOKEN and OPENCLAW_GATEWAY_URL");
}

const response = await fetch(`${gatewayUrl}/hooks/agent`, {
	method: "POST",
	headers: {
		authorization: `Bearer ${hookToken}`,
		"content-type": "application/json",
	},
	body: JSON.stringify({
		message: `AgentBus event ${event.type}: ${JSON.stringify(event.payload)}`,
		agentId: "triage",
		sessionMode: "isolated",
		deliver: false,
	}),
});
if (!response.ok) {
	throw new Error(`OpenClaw hook returned HTTP ${response.status}`);
}
```

Wrap the request in your handler and return a failed `HandlerResult` if forwarding fails. For sensitive workloads, filter/redact payloads before forwarding and constrain the OpenClaw agent's tools and workspace. OpenClaw documents the hook payload and response contract in its [HTTP hooks reference](https://docs.openclaw.ai/gateway/config-hooks).

## 5. Send events through the bus

An application or trusted webhook handler can submit an event to AgentBus:

```bash
curl -X POST http://127.0.0.1:3000/api/events \
  -H 'content-type: application/json' \
  -d '{"source":"openclaw","type":"task.requested","payload":{"task":"summarize the latest alerts"}}'
```

To pass results back to an AgentBus workflow, have the OpenClaw-side application publish a new event through an authenticated integration endpoint or queue. AgentBus does not provide an OpenClaw-specific transport; keep that boundary explicit and apply authentication at the application integration.

## 6. Memory and cross-agent communication

- Let OpenClaw own conversational memory and agent sessions. Use its configured workspace and memory plugin; AgentBus event storage is not a substitute for agent memory.
- Put durable operational state in an application database or AgentBus event store. Avoid copying secrets or full conversation histories into event payloads.
- Use AgentBus events for asynchronous notifications and workflow handoffs. Include only the context required by the receiving handler and use stable event names, such as `openclaw:task.requested` and `openclaw:task.completed`.
- For direct agent-to-agent conversation, use OpenClaw's own multi-agent/session features. An event bus handoff is not a shared conversation.

## 7. Verify the setup

1. Validate the OpenClaw config with `openclaw config schema` and run `openclaw doctor`.
2. Start the gateway and confirm its configured Discord channel is connected.
3. Start AgentBus and check `GET /api/health`.
4. Submit a test event from a trusted host and confirm the handler logs it.
5. Verify that only the configured Discord channel and allowed users can address the intended agent.

## References

- [OpenClaw configuration overview](https://docs.openclaw.ai/gateway/configuration)
- [OpenClaw installation](https://docs.openclaw.ai/install)
- [OpenClaw multi-agent routing](https://docs.openclaw.ai/gateway/config-agents/entries-and-multi-agent)
- [OpenClaw HTTP hooks](https://docs.openclaw.ai/gateway/config-hooks)
- [OpenClaw Discord channel](https://docs.openclaw.ai/channels/discord)
- [AgentBus README](../README.md)
