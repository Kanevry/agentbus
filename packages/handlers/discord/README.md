# @agentbus/handler-discord

Discord notification handler for [AgentBus](https://github.com/agentbus/agentbus).

Sends formatted embed messages to a Discord webhook when events are processed. Zero external dependencies -- uses only native `fetch` (Node.js 20+).

## Installation

```bash
pnpm add @agentbus/handler-discord agentbus
```

## Usage

```ts
import { AgentBus } from "agentbus";
import { createDiscordHandler } from "@agentbus/handler-discord";

const handler = createDiscordHandler({
  webhookUrl: process.env.DISCORD_WEBHOOK_URL!,
  username: "AgentBus",
  eventFilter: ["github:**", "sentry:**"], // optional
});

const bus = new AgentBus({ handlers: [handler] });
```

## Configuration

```ts
interface DiscordHandlerConfig {
  /** Discord webhook URL (required) */
  webhookUrl: string;
  /** Override the displayed username */
  username?: string;
  /** URL for the webhook avatar */
  avatarUrl?: string;
  /** Post to a specific thread */
  threadId?: string;
  /** Discord role IDs to mention */
  mentionRoles?: string[];
  /** Glob patterns to filter which events trigger notifications */
  eventFilter?: string[];
}
```

## Event Formatting

Events are formatted as Discord embeds with:

- **Color** based on the event source (GitHub=grey, Sentry=red, Vercel=black, Stripe=purple, system=blue)
- **Title** in the format `[source] type`
- **Description** summarized from the payload
- **Fields** extracted from key-value pairs in the payload (max 5)
- **Timestamp** from the event
- **Footer** showing the event ID

## Filtering

By default, the handler subscribes to **all** events (pattern `**`). Use `eventFilter` to limit which events trigger Discord notifications. Patterns use the same glob syntax as AgentBus routes:

- `github:**` -- all GitHub events
- `sentry:**` -- all Sentry events
- `stripe:charge.*` -- only Stripe charge events

## License

MIT
