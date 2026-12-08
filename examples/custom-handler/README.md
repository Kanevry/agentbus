# Custom handler example

This example shows the handler contract: a unique `name`, a `pattern`, and an async `handle` function that returns a `HandlerResult`.

## Run

```bash
pnpm install
pnpm --filter agentbus build
pnpm --filter @agentbus/example-custom-handler start
```

Expected output includes the `orders:created` event. To adapt the example, change the pattern and implement your own validation and event handling inside `handle`.
