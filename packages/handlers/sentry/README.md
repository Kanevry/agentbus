# @agentbus/handler-sentry

Sentry webhook handler for [AgentBus](https://github.com/agentbus/agentbus). Receives Sentry issue alerts and metric alerts, validates signatures, applies configurable filters, and re-emits typed sub-events onto the bus.

## Installation

```bash
pnpm add @agentbus/handler-sentry
```

## Quick start

```ts
import { AgentBus } from "agentbus";
import { createSentryHandler } from "@agentbus/handler-sentry";

const bus = new AgentBus({
  handlers: [
    createSentryHandler({
      clientSecret: process.env.SENTRY_CLIENT_SECRET,
      severityFilter: ["fatal", "error"],
      projectFilter: ["my-app"],
    }),
  ],
});
```

## Configuration

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `clientSecret` | `string` | — | Sentry client secret for HMAC-SHA256 signature verification. When set, the handler validates the `sentry-hook-signature` header. |
| `severityFilter` | `('fatal' \| 'error' \| 'warning' \| 'info')[]` | all | Only process issue events matching these severity levels. |
| `projectFilter` | `string[]` | all | Only process events from these Sentry project slugs. |

## Supported events

### Issue alerts

The handler maps Sentry issue webhook actions to the following bus events:

| Sentry action | Bus event type |
|---------------|---------------|
| `created` / `triggered` | `sentry:issue.created` |
| `resolved` | `sentry:issue.resolved` |
| `regression` | `sentry:issue.regression` |
| `ignored` | `sentry:issue.ignored` |
| `assigned` | `sentry:issue.assigned` |

### Metric alerts

| Sentry action | Bus event type |
|---------------|---------------|
| `triggered` / `critical` / `warning` | `sentry:alert.triggered` |
| `resolved` | `sentry:alert.resolved` |

Unknown actions are handled gracefully without errors.

## Event metadata

When posting Sentry webhooks to AgentBus, include the raw body and signature in the event metadata so the handler can verify authenticity:

```ts
{
  metadata: {
    rawBody: "<raw request body string>",
    sentrySignature: "<value of sentry-hook-signature header>",
  }
}
```

## License

MIT
