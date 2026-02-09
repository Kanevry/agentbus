import type { EventHandler, HandlerContext, HandlerResult } from "agentbus";
import type { StripeEventPayload, StripeHandlerConfig } from "./types";
import { STRIPE_EVENT_MAP } from "./types";
import { verifyStripeSignature } from "./verify";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Known keys to copy from the Stripe data object. */
const KNOWN_KEYS: Array<{ src: string; dest: string }> = [
	{ src: "amount", dest: "amount" },
	{ src: "amount_total", dest: "amount" },
	{ src: "amount_paid", dest: "amountPaid" },
	{ src: "currency", dest: "currency" },
	{ src: "customer", dest: "customer" },
	{ src: "status", dest: "status" },
	{ src: "failure_code", dest: "failureCode" },
	{ src: "failure_message", dest: "failureMessage" },
];

/**
 * Extract key information (amount, currency, customer, status, failure info)
 * from the Stripe data object into a flat record.
 */
function extractKeyInfo(payload: StripeEventPayload): Record<string, unknown> {
	const obj = payload.data?.object ?? {};
	const extracted: Record<string, unknown> = {
		stripeEventId: payload.id,
		stripeEventType: payload.type,
		livemode: payload.livemode,
		created: payload.created,
	};

	for (const { src, dest } of KNOWN_KEYS) {
		if (src in obj) {
			extracted[dest] = obj[src];
		}
	}

	return extracted;
}

/**
 * Verify the webhook signature using metadata attached to the event.
 * Returns a `HandlerResult` on failure, or `null` on success.
 */
function verifySignature(
	payload: StripeEventPayload,
	metadata: Record<string, unknown> | undefined,
	secret: string,
	logger: HandlerContext["logger"],
): HandlerResult | null {
	const rawBody = metadata?.rawBody as string | undefined;
	const signatureHeader = metadata?.stripeSignature as string | undefined;

	if (!rawBody || !signatureHeader) {
		logger.error(
			"Stripe signature verification failed: missing rawBody or stripeSignature in metadata",
		);
		return {
			success: false,
			error: "Missing rawBody or stripeSignature in event metadata",
			retryable: false,
		};
	}

	if (!verifyStripeSignature(rawBody, signatureHeader, secret)) {
		logger.error(`Stripe signature verification failed for event ${payload.id}`);
		return {
			success: false,
			error: "Stripe webhook signature verification failed",
			retryable: false,
		};
	}

	logger.info(`Stripe signature verified for event ${payload.id}`);
	return null;
}

/**
 * Check if the event type should be filtered out.
 * Returns a result if filtered, `null` if the event should be processed.
 */
function checkFilter(
	payload: StripeEventPayload,
	eventFilter: string[] | undefined,
	logger: HandlerContext["logger"],
): HandlerResult | null {
	if (!eventFilter?.length) return null;
	if (eventFilter.includes(payload.type)) return null;

	logger.info(`Stripe event ${payload.type} filtered out`);
	return { success: true, data: { filtered: true } };
}

/**
 * Core processing: map, extract, and emit the Stripe event.
 */
async function processEvent(
	payload: StripeEventPayload,
	ctx: HandlerContext,
): Promise<HandlerResult> {
	const { bus, logger } = ctx;

	const mappedType = STRIPE_EVENT_MAP[payload.type];
	if (!mappedType) {
		logger.warn(`Unhandled Stripe event type: ${payload.type}`);
		return { success: true, data: { unmapped: true, stripeType: payload.type } };
	}

	const extracted = extractKeyInfo(payload);
	const obj = payload.data?.object ?? {};

	logger.info(`Stripe event ${payload.type} (${payload.id}) -> ${mappedType}`);

	await bus.emit({
		source: "stripe",
		type: mappedType,
		payload: { ...extracted, raw: obj },
		metadata: { originalEventId: payload.id, livemode: payload.livemode },
	});

	return {
		success: true,
		data: { mappedType, stripeEventId: payload.id, stripeEventType: payload.type },
	};
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a Stripe webhook event handler for AgentBus.
 *
 * Processes incoming Stripe webhook events, optionally verifies their
 * signatures, filters by event type, and re-emits them as typed AgentBus
 * events with extracted key information (amount, currency, customer, status).
 *
 * @example
 * ```ts
 * import { createStripeHandler } from "@agentbus/handler-stripe";
 *
 * const handler = createStripeHandler({
 *   webhookSecret: "whsec_...",
 *   eventFilter: ["charge.succeeded", "invoice.paid"],
 * });
 * ```
 */
export function createStripeHandler(config: StripeHandlerConfig = {}): EventHandler {
	return {
		name: "stripe-handler",
		pattern: "stripe:**",
		handle: async (ctx: HandlerContext): Promise<HandlerResult> => {
			try {
				const payload = ctx.event.payload as unknown as StripeEventPayload;

				// 1. Verify webhook signature (if secret is configured)
				if (config.webhookSecret) {
					const failure = verifySignature(
						payload,
						ctx.event.metadata,
						config.webhookSecret,
						ctx.logger,
					);
					if (failure) return failure;
				}

				// 2. Filter events
				const filtered = checkFilter(payload, config.eventFilter, ctx.logger);
				if (filtered) return filtered;

				// 3. Map, extract, and emit
				return await processEvent(payload, ctx);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				ctx.logger.error(`Stripe handler error: ${message}`);
				return { success: false, error: message, retryable: true };
			}
		},
	};
}
