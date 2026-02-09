import { createHmac } from "node:crypto";
import type { HandlerContext, HandlerResult } from "agentbus";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStripeHandler } from "../src/handler";
import { computeStripeSignature, parseStripeSignature, verifyStripeSignature } from "../src/verify";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeStripeEvent(
	type: string,
	dataObject: Record<string, unknown> = {},
	overrides: Partial<{ id: string; livemode: boolean; created: number }> = {},
): Record<string, unknown> {
	return {
		id: overrides.id ?? "evt_test_123",
		type,
		data: { object: dataObject },
		livemode: overrides.livemode ?? false,
		created: overrides.created ?? Math.floor(Date.now() / 1000),
	};
}

function makeContext(
	payload: Record<string, unknown>,
	metadata: Record<string, unknown> = {},
): { ctx: HandlerContext; emitted: Array<Record<string, unknown>> } {
	const emitted: Array<Record<string, unknown>> = [];

	const ctx: HandlerContext = {
		event: {
			id: "bus-event-1",
			source: "stripe",
			type: "stripe:webhook",
			payload,
			timestamp: new Date(),
			metadata,
		},
		bus: {
			emit: async (event) => {
				emitted.push(event as Record<string, unknown>);
			},
		},
		logger: {
			info: vi.fn(),
			error: vi.fn(),
			warn: vi.fn(),
		},
	};

	return { ctx, emitted };
}

function makeSignature(payload: string, secret: string): string {
	const timestamp = Math.floor(Date.now() / 1000).toString();
	const sig = computeStripeSignature(payload, timestamp, secret);
	return `t=${timestamp},v1=${sig}`;
}

// ---------------------------------------------------------------------------
// Signature verification
// ---------------------------------------------------------------------------

describe("parseStripeSignature", () => {
	it("parses a valid stripe-signature header", () => {
		const result = parseStripeSignature("t=1234567890,v1=abc123def456");
		expect(result).toEqual({
			timestamp: "1234567890",
			signatures: ["abc123def456"],
		});
	});

	it("handles multiple v1 signatures", () => {
		const result = parseStripeSignature("t=123,v1=sig1,v1=sig2");
		expect(result).toEqual({
			timestamp: "123",
			signatures: ["sig1", "sig2"],
		});
	});

	it("returns null for missing timestamp", () => {
		expect(parseStripeSignature("v1=abc")).toBeNull();
	});

	it("returns null for missing signatures", () => {
		expect(parseStripeSignature("t=123")).toBeNull();
	});

	it("returns null for empty string", () => {
		expect(parseStripeSignature("")).toBeNull();
	});
});

describe("computeStripeSignature", () => {
	it("computes HMAC-SHA256 of timestamp.payload", () => {
		const secret = "whsec_test_secret";
		const payload = '{"id":"evt_1"}';
		const timestamp = "1234567890";

		const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");

		expect(computeStripeSignature(payload, timestamp, secret)).toBe(expected);
	});
});

describe("verifyStripeSignature", () => {
	const secret = "whsec_test_secret";
	const payload = '{"id":"evt_1","type":"charge.succeeded"}';

	it("returns true for a valid signature", () => {
		const header = makeSignature(payload, secret);
		expect(verifyStripeSignature(payload, header, secret)).toBe(true);
	});

	it("returns false for wrong secret", () => {
		const header = makeSignature(payload, secret);
		expect(verifyStripeSignature(payload, header, "wrong_secret")).toBe(false);
	});

	it("returns false for tampered payload", () => {
		const header = makeSignature(payload, secret);
		expect(verifyStripeSignature('{"tampered":true}', header, secret)).toBe(false);
	});

	it("returns false for malformed header", () => {
		expect(verifyStripeSignature(payload, "garbage", secret)).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// Charge events
// ---------------------------------------------------------------------------

describe("StripeHandler — charge events", () => {
	it("handles charge.succeeded and emits stripe:charge.succeeded", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("charge.succeeded", {
			amount: 2000,
			currency: "usd",
			customer: "cus_abc",
			status: "succeeded",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toEqual({
			mappedType: "stripe:charge.succeeded",
			stripeEventId: "evt_test_123",
			stripeEventType: "charge.succeeded",
		});
		expect(emitted).toHaveLength(1);
		expect(emitted[0].type).toBe("stripe:charge.succeeded");
		expect(emitted[0].source).toBe("stripe");
		expect((emitted[0].payload as Record<string, unknown>).amount).toBe(2000);
		expect((emitted[0].payload as Record<string, unknown>).currency).toBe("usd");
		expect((emitted[0].payload as Record<string, unknown>).customer).toBe("cus_abc");
	});

	it("handles charge.failed and extracts failure info", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("charge.failed", {
			amount: 5000,
			currency: "eur",
			customer: "cus_xyz",
			status: "failed",
			failure_code: "card_declined",
			failure_message: "Your card was declined.",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted).toHaveLength(1);
		expect(emitted[0].type).toBe("stripe:charge.failed");
		const p = emitted[0].payload as Record<string, unknown>;
		expect(p.failureCode).toBe("card_declined");
		expect(p.failureMessage).toBe("Your card was declined.");
	});
});

// ---------------------------------------------------------------------------
// Invoice events
// ---------------------------------------------------------------------------

describe("StripeHandler — invoice events", () => {
	it("handles invoice.paid and emits stripe:invoice.paid", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("invoice.paid", {
			amount_paid: 9900,
			currency: "usd",
			customer: "cus_invoice",
			status: "paid",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted).toHaveLength(1);
		expect(emitted[0].type).toBe("stripe:invoice.paid");
		expect((emitted[0].payload as Record<string, unknown>).amountPaid).toBe(9900);
	});

	it("handles invoice.payment_failed and emits stripe:invoice.failed", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("invoice.payment_failed", {
			amount_paid: 0,
			currency: "usd",
			customer: "cus_fail",
			status: "open",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted).toHaveLength(1);
		expect(emitted[0].type).toBe("stripe:invoice.failed");
	});
});

// ---------------------------------------------------------------------------
// Subscription and checkout events
// ---------------------------------------------------------------------------

describe("StripeHandler — subscription & checkout events", () => {
	it("handles customer.subscription.created", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("customer.subscription.created", {
			customer: "cus_sub",
			status: "active",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted[0].type).toBe("stripe:subscription.created");
	});

	it("handles customer.subscription.deleted", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("customer.subscription.deleted", {
			customer: "cus_sub",
			status: "canceled",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted[0].type).toBe("stripe:subscription.canceled");
	});

	it("handles checkout.session.completed", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("checkout.session.completed", {
			amount_total: 4999,
			currency: "usd",
			customer: "cus_checkout",
			status: "complete",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted[0].type).toBe("stripe:checkout.completed");
		expect((emitted[0].payload as Record<string, unknown>).amount).toBe(4999);
	});
});

// ---------------------------------------------------------------------------
// Event filtering
// ---------------------------------------------------------------------------

describe("StripeHandler — event filtering", () => {
	it("filters out events not in eventFilter", async () => {
		const handler = createStripeHandler({
			eventFilter: ["charge.succeeded"],
		});
		const stripeEvent = makeStripeEvent("invoice.paid", {});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).filtered).toBe(true);
		expect(emitted).toHaveLength(0);
	});

	it("allows events that match eventFilter", async () => {
		const handler = createStripeHandler({
			eventFilter: ["charge.succeeded", "invoice.paid"],
		});
		const stripeEvent = makeStripeEvent("charge.succeeded", {
			amount: 1000,
			currency: "usd",
		});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted).toHaveLength(1);
	});

	it("handles unmapped Stripe event types gracefully", async () => {
		const handler = createStripeHandler();
		const stripeEvent = makeStripeEvent("payment_method.attached", {});

		const { ctx, emitted } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).unmapped).toBe(true);
		expect(emitted).toHaveLength(0);
	});
});

// ---------------------------------------------------------------------------
// Signature verification in handler
// ---------------------------------------------------------------------------

describe("StripeHandler — signature verification", () => {
	const secret = "whsec_test_secret";

	it("rejects events with missing metadata when secret is configured", async () => {
		const handler = createStripeHandler({ webhookSecret: secret });
		const stripeEvent = makeStripeEvent("charge.succeeded", {});

		const { ctx } = makeContext(stripeEvent);
		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.error).toContain("Missing rawBody or stripeSignature");
		expect(result.retryable).toBe(false);
	});

	it("rejects events with invalid signature", async () => {
		const handler = createStripeHandler({ webhookSecret: secret });
		const rawBody = JSON.stringify(makeStripeEvent("charge.succeeded", {}));

		const { ctx } = makeContext(JSON.parse(rawBody), {
			rawBody,
			stripeSignature: "t=123,v1=invalid",
		});
		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.error).toContain("signature verification failed");
	});

	it("accepts events with valid signature", async () => {
		const handler = createStripeHandler({ webhookSecret: secret });
		const rawBody = JSON.stringify(
			makeStripeEvent("charge.succeeded", { amount: 100, currency: "usd" }),
		);
		const signatureHeader = makeSignature(rawBody, secret);

		const { ctx, emitted } = makeContext(JSON.parse(rawBody), {
			rawBody,
			stripeSignature: signatureHeader,
		});
		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(emitted).toHaveLength(1);
	});
});

// ---------------------------------------------------------------------------
// Handler metadata
// ---------------------------------------------------------------------------

describe("StripeHandler — metadata", () => {
	it("has the correct name and pattern", () => {
		const handler = createStripeHandler();
		expect(handler.name).toBe("stripe-handler");
		expect(handler.pattern).toBe("stripe:**");
	});
});
