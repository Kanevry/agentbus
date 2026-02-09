// ---------------------------------------------------------------------------
// Stripe Handler Configuration
// ---------------------------------------------------------------------------

/**
 * Configuration options for the Stripe webhook handler.
 */
export interface StripeHandlerConfig {
	/**
	 * Stripe webhook endpoint secret (`whsec_...`) used to verify webhook
	 * signatures.  When set, the handler validates the `stripe-signature`
	 * header using HMAC-SHA256 before processing the event.
	 */
	webhookSecret?: string;

	/**
	 * Only process events whose `type` matches one of the given strings.
	 * When omitted, all Stripe event types are accepted.
	 *
	 * @example ["charge.succeeded", "invoice.paid"]
	 */
	eventFilter?: string[];
}

// ---------------------------------------------------------------------------
// Stripe Event Payload
// ---------------------------------------------------------------------------

/**
 * Represents the relevant fields of a Stripe event object as received via
 * webhook.  This is intentionally a lightweight subset -- consumers should
 * cast `data.object` to a more specific type when needed.
 *
 * Reference: https://docs.stripe.com/api/events/object
 */
export interface StripeEventPayload {
	/** Unique identifier for the event (e.g. `evt_...`). */
	id: string;

	/** The Stripe event type (e.g. `charge.succeeded`). */
	type: string;

	/** Contains the object that triggered the event. */
	data: {
		object: Record<string, unknown>;
	};

	/** `true` when the event originates from a live-mode API key. */
	livemode: boolean;

	/** Unix timestamp (seconds) when the event was created. */
	created: number;
}

// ---------------------------------------------------------------------------
// Event type mapping
// ---------------------------------------------------------------------------

/**
 * Maps incoming Stripe event types to the AgentBus event types that the
 * handler emits.
 */
export const STRIPE_EVENT_MAP: Record<string, string> = {
	"charge.succeeded": "stripe:charge.succeeded",
	"charge.failed": "stripe:charge.failed",
	"invoice.paid": "stripe:invoice.paid",
	"invoice.payment_failed": "stripe:invoice.failed",
	"customer.subscription.created": "stripe:subscription.created",
	"customer.subscription.deleted": "stripe:subscription.canceled",
	"checkout.session.completed": "stripe:checkout.completed",
};
