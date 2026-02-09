# @agentbus/handler-stripe

Stripe webhook handler for [AgentBus](https://github.com/agentbus/agentbus).

Receives Stripe webhook events, verifies their signatures, and re-emits them as typed AgentBus events.

## Installation

```bash
pnpm add @agentbus/handler-stripe agentbus
```

## Usage

```ts
import { AgentBus } from "agentbus";
import { createStripeHandler } from "@agentbus/handler-stripe";

const handler = createStripeHandler({
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET, // optional
  eventFilter: ["charge.succeeded", "invoice.paid"], // optional
});

const bus = new AgentBus({ handlers: [handler] });
```

## Event Mapping

| Stripe Event | AgentBus Event |
|---|---|
| `charge.succeeded` | `stripe:charge.succeeded` |
| `charge.failed` | `stripe:charge.failed` |
| `invoice.paid` | `stripe:invoice.paid` |
| `invoice.payment_failed` | `stripe:invoice.failed` |
| `customer.subscription.created` | `stripe:subscription.created` |
| `customer.subscription.deleted` | `stripe:subscription.canceled` |
| `checkout.session.completed` | `stripe:checkout.completed` |

## Signature Verification

When `webhookSecret` is set, the handler expects `rawBody` (string) and `stripeSignature` (the `stripe-signature` header value) to be present in `event.metadata`.

The verification uses HMAC-SHA256 with timing-safe comparison, matching Stripe's official signature scheme.

## Configuration

```ts
interface StripeHandlerConfig {
  /** Stripe webhook signing secret (whsec_...) */
  webhookSecret?: string;
  /** Only process these Stripe event types */
  eventFilter?: string[];
}
```

## License

MIT
