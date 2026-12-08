# Full setup example

Runs AgentBus in Docker Compose with a local HTTP demo agent, a Prometheus metrics scraper, and optional Discord notifications via an incoming webhook. The demo agent logs events and returns success; it does not call an LLM. The Discord webhook sends event notifications; it is not a Discord bot and does not receive messages.

## Run

Build the package once from the repository root, then start the services:

```bash
pnpm install
pnpm --filter agentbus build
docker compose -f examples/full-setup/compose.yaml up --build
```

- AgentBus health: <http://localhost:3000/api/health>
- Prometheus: <http://localhost:9090>

To enable outbound notifications, set `DISCORD_WEBHOOK_URL` in the environment before running Compose. Store it in a protected environment file and do not commit it. The example uses only AgentBus as a Node package dependency; Docker Compose and Prometheus are required only for this deployment example.

To use a real HTTP agent instead of the local demo, set `AGENT_URL` to its POST endpoint before starting Compose. The endpoint must be reachable from the AgentBus container and accept AgentBus event JSON.

## Send a test event

```bash
curl -X POST http://localhost:3000/api/events \
  -H 'content-type: application/json' \
  -d '{"source":"agentbus","type":"task.completed","payload":{"task":"example"}}'
```

The demo agent processes the event and writes a log entry; the event is also included in the AgentBus metrics endpoint. If the Discord webhook is configured, a notification is sent. Do not expose the generic `/api/events` endpoint publicly without adding authentication at the network or application boundary.

Stop with `docker compose -f examples/full-setup/compose.yaml down`.
