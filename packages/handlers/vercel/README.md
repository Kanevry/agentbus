# @agentbus/handler-vercel

Vercel webhook handler for [AgentBus](https://agentbus.dev). Receives Vercel deployment and domain webhook events and re-emits them as normalized AgentBus events.

## Installation

```bash
npm install @agentbus/handler-vercel agentbus
```

## Quick Start

```ts
import { AgentBus } from "agentbus";
import { createVercelHandler } from "@agentbus/handler-vercel";

const bus = new AgentBus({
  handlers: [
    createVercelHandler({
      webhookSecret: process.env.VERCEL_WEBHOOK_SECRET,
      projectFilter: ["my-app"],
    }),
  ],
});
```

## Event Mapping

| Vercel Webhook Event     | AgentBus Event              |
| ------------------------ | --------------------------- |
| `deployment.created`     | `vercel:deploy.started`     |
| `deployment.succeeded`   | `vercel:deploy.succeeded`   |
| `deployment.ready`       | `vercel:deploy.succeeded`   |
| `deployment.error`       | `vercel:deploy.failed`      |
| `deployment.canceled`    | `vercel:deploy.canceled`    |
| `domain.created`         | `vercel:domain.created`     |

## Configuration

```ts
interface VercelHandlerConfig {
  /** HMAC-SHA1 webhook secret for signature verification */
  webhookSecret?: string;
  /** Only handle events for these project names */
  projectFilter?: string[];
}
```

### Webhook Secret

When `webhookSecret` is set, the handler verifies the `x-vercel-signature` header using HMAC-SHA1. The raw request body and signature must be passed in the event metadata:

```ts
{
  metadata: {
    rawBody: "<raw request body>",
    signature: "<x-vercel-signature header value>"
  }
}
```

### Project Filter

When `projectFilter` is set, events from Vercel projects not in the list are skipped with `{ skipped: true, reason: "project_filtered" }`.

## Emitted Event Payload

For deployment events, the emitted payload contains:

```ts
{
  deploymentId: string;
  project: string;
  url: string;
  target: "production" | "preview" | null;
  state: string;
  gitRef?: string;
  gitCommitMessage?: string;
  gitOrg?: string;
  gitRepo?: string;
  error?: { code: string; message: string };
}
```

## Setting Up Vercel Webhooks

1. Go to your Vercel dashboard > Settings > Webhooks
2. Add a new webhook pointing to your AgentBus endpoint
3. Select the events you want to receive (deployments, domains)
4. Copy the webhook secret and pass it to the handler config

## License

MIT
