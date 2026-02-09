# @agentbus/handler-github

GitHub webhook handler for [AgentBus](https://agentbus.dev). Receives raw GitHub webhook events and dispatches fine-grained sub-events onto the bus.

## Installation

```bash
pnpm add @agentbus/handler-github agentbus
```

## Quick Start

```ts
import { AgentBus } from "agentbus";
import { createGitHubHandler } from "@agentbus/handler-github";

const bus = new AgentBus({
  handlers: [
    createGitHubHandler({
      events: ["push", "pull_request", "issues"],
    }),
  ],
});

await bus.start();
```

## Supported Events

| GitHub Event     | Emitted Sub-Events                                         |
| ---------------- | ---------------------------------------------------------- |
| `push`           | `github:push`                                              |
| `pull_request`   | `github:pr.opened`, `github:pr.closed`, `github:pr.merged`, `github:pr.synchronize`, ... |
| `issues`         | `github:issue.opened`, `github:issue.closed`, `github:issue.labeled`, ...                |
| `check_run`      | `github:check.completed`, `github:check.failed`, `github:check.created`, ...             |
| `workflow_run`   | `github:workflow.completed`, `github:workflow.requested`, ...                             |

Any unrecognized event type is logged with a warning and treated as a passthrough (no sub-event emitted).

## Configuration

```ts
interface GitHubHandlerConfig {
  /** Webhook secret for HMAC-SHA256 signature verification. */
  webhookSecret?: string;

  /**
   * Filter which GitHub event types to process.
   * When omitted, all event types are handled.
   */
  events?: string[];
}
```

### Examples

Handle all events:

```ts
const handler = createGitHubHandler();
```

Handle only push and PR events:

```ts
const handler = createGitHubHandler({
  events: ["push", "pull_request"],
});
```

## Sub-Event Metadata

Every emitted sub-event includes structured `metadata` for downstream routing and filtering:

```ts
// Push event metadata
{ repo: "org/repo", branch: "main", commitCount: 3 }

// PR event metadata
{ repo: "org/repo", prNumber: 42, prTitle: "Add feature", action: "opened", merged: false }

// Issue event metadata
{ repo: "org/repo", issueNumber: 7, issueTitle: "Bug report", action: "opened" }

// Check run metadata
{ repo: "org/repo", checkName: "CI / build", conclusion: "success", status: "completed" }

// Workflow run metadata
{ repo: "org/repo", workflowName: "CI Pipeline", conclusion: "success", branch: "main" }
```

## Webhook Verification

For signature verification of incoming webhooks, use the `verifyGitHubWebhook` function from the core `agentbus` package:

```ts
import { verifyGitHubWebhook } from "agentbus";

const result = verifyGitHubWebhook(req.headers, body, process.env.GITHUB_WEBHOOK_SECRET);
if (!result.verified) {
  return res.status(401).json({ error: result.error });
}
```

## License

MIT
