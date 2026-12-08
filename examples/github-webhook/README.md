# GitHub webhook example

Receives a GitHub webhook, verifies its HMAC-SHA256 signature against the raw request body, and emits the event through AgentBus.

## Run

```bash
pnpm install
pnpm --filter agentbus build
GITHUB_WEBHOOK_SECRET=replace-with-a-webhook-secret pnpm --filter @agentbus/example-github-webhook start
```

Configure a GitHub webhook to send JSON events to `https://your-host/webhooks/github` and use the same secret. For local testing, expose the service only through a trusted tunnel and use a test repository. The example rejects invalid signatures and payloads larger than 1 MiB. Keep the listener behind TLS and do not publish the secret.
