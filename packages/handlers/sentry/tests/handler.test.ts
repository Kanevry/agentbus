import type { Event, HandlerContext } from "agentbus";
import { describe, expect, it, vi } from "vitest";
import { createSentryHandler } from "../src/handler";
import type { SentryAlertPayload, SentryIssuePayload } from "../src/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEvent(payload: Record<string, unknown>, meta?: Record<string, unknown>): Event {
	return {
		id: crypto.randomUUID(),
		source: "sentry",
		type: "webhook",
		payload,
		timestamp: new Date(),
		metadata: meta,
	};
}

function makeContext(event: Event): HandlerContext & { emitted: Array<Record<string, unknown>> } {
	const emitted: Array<Record<string, unknown>> = [];
	return {
		event,
		bus: {
			emit: vi.fn(async (e) => {
				emitted.push(e as Record<string, unknown>);
			}),
		},
		logger: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		},
		emitted,
	};
}

function issuePayload(
	overrides: Partial<{ action: string; level: string; slug: string }> = {},
): SentryIssuePayload {
	return {
		action: overrides.action ?? "created",
		data: {
			issue: {
				id: "123456",
				title: "TypeError: Cannot read property 'foo' of undefined",
				culprit: "app/utils/helpers.ts",
				level: (overrides.level as SentryIssuePayload["data"]["issue"]["level"]) ?? "error",
				status: "unresolved",
				shortId: "PROJ-42",
				url: "https://sentry.io/issues/123456/",
				project: {
					id: "1",
					name: "My Project",
					slug: overrides.slug ?? "my-project",
				},
			},
			event: {
				event_id: "evt-abc",
				title: "TypeError: Cannot read property 'foo' of undefined",
				message: "Cannot read property 'foo' of undefined",
				platform: "node",
				tags: [{ key: "environment", value: "production" }],
			},
			triggering_rules: [{ id: "rule-1", label: "Production errors" }],
		},
	};
}

function metricAlertPayload(action = "triggered"): SentryAlertPayload {
	return {
		action,
		data: {
			metric_alert: {
				id: "alert-789",
				title: "High Error Rate",
				status: action === "resolved" ? "closed" : "critical",
				dateCreated: "2026-02-09T10:00:00Z",
				dateStarted: "2026-02-09T10:05:00Z",
				query: "is:unresolved",
				aggregate: "count()",
				alertRule: {
					id: "rule-456",
					name: "Error rate > 100/min",
				},
			},
			description_title: "High Error Rate Alert",
			description_text: "Error rate exceeded threshold",
			web_url: "https://sentry.io/alerts/789/",
		},
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("SentryHandler", () => {
	it("should have correct name and pattern", () => {
		const handler = createSentryHandler();
		expect(handler.name).toBe("sentry-handler");
		expect(handler.pattern).toBe("sentry:**");
	});

	// --- Issue events -------------------------------------------------------

	it("should handle issue creation event", async () => {
		const handler = createSentryHandler();
		const payload = issuePayload();
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toEqual({
			action: "created",
			title: "TypeError: Cannot read property 'foo' of undefined",
			level: "error",
			project: "my-project",
			url: "https://sentry.io/issues/123456/",
		});

		// Verify sub-event was emitted
		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].source).toBe("sentry");
		expect(ctx.emitted[0].type).toBe("issue.created");
		const emittedPayload = ctx.emitted[0].payload as Record<string, unknown>;
		expect(emittedPayload.title).toBe("TypeError: Cannot read property 'foo' of undefined");
		expect(emittedPayload.level).toBe("error");
	});

	it("should handle issue resolution event", async () => {
		const handler = createSentryHandler();
		const payload = issuePayload({ action: "resolved" });
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).action).toBe("resolved");

		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].type).toBe("issue.resolved");
	});

	it("should handle issue regression event", async () => {
		const handler = createSentryHandler();
		const payload = issuePayload({ action: "regression" });
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].type).toBe("issue.regression");
	});

	// --- Severity filtering -------------------------------------------------

	it("should filter by severity (fatal only)", async () => {
		const handler = createSentryHandler({ severityFilter: ["fatal"] });

		// Error-level issue should be filtered out
		const errorPayload = issuePayload({ level: "error" });
		const errorEvent = makeEvent(errorPayload as unknown as Record<string, unknown>);
		const errorCtx = makeContext(errorEvent);

		const errorResult = await handler.handle(errorCtx);
		expect(errorResult.success).toBe(true);
		expect((errorResult.data as Record<string, unknown>).filtered).toBe(true);
		expect((errorResult.data as Record<string, unknown>).reason).toBe("severity");
		expect(errorCtx.emitted).toHaveLength(0);

		// Fatal-level issue should pass through
		const fatalPayload = issuePayload({ level: "fatal" });
		const fatalEvent = makeEvent(fatalPayload as unknown as Record<string, unknown>);
		const fatalCtx = makeContext(fatalEvent);

		const fatalResult = await handler.handle(fatalCtx);
		expect(fatalResult.success).toBe(true);
		expect((fatalResult.data as Record<string, unknown>).filtered).toBeUndefined();
		expect(fatalCtx.emitted).toHaveLength(1);
	});

	// --- Project filtering --------------------------------------------------

	it("should filter by project slug", async () => {
		const handler = createSentryHandler({ projectFilter: ["frontend"] });

		// Non-matching project
		const payload = issuePayload({ slug: "backend" });
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);
		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).filtered).toBe(true);
		expect((result.data as Record<string, unknown>).reason).toBe("project");
		expect(ctx.emitted).toHaveLength(0);

		// Matching project
		const matchPayload = issuePayload({ slug: "frontend" });
		const matchEvent = makeEvent(matchPayload as unknown as Record<string, unknown>);
		const matchCtx = makeContext(matchEvent);

		const matchResult = await handler.handle(matchCtx);
		expect(matchResult.success).toBe(true);
		expect((matchResult.data as Record<string, unknown>).filtered).toBeUndefined();
		expect(matchCtx.emitted).toHaveLength(1);
	});

	// --- Unknown action -----------------------------------------------------

	it("should handle unknown issue action gracefully", async () => {
		const handler = createSentryHandler();
		const payload = issuePayload({ action: "some_future_action" });
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).skipped).toBe(true);
		expect((result.data as Record<string, unknown>).reason).toBe("unknown_action");
		expect(ctx.emitted).toHaveLength(0);
	});

	it("should handle unknown payload structure gracefully", async () => {
		const handler = createSentryHandler();
		const event = makeEvent({ something: "unexpected" });
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).skipped).toBe(true);
		expect(ctx.emitted).toHaveLength(0);
	});

	// --- Metric alerts ------------------------------------------------------

	it("should handle metric alert triggered event", async () => {
		const handler = createSentryHandler();
		const payload = metricAlertPayload("triggered");
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).action).toBe("triggered");
		expect((result.data as Record<string, unknown>).title).toBe("High Error Rate");

		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].source).toBe("sentry");
		expect(ctx.emitted[0].type).toBe("alert.triggered");

		const emittedPayload = ctx.emitted[0].payload as Record<string, unknown>;
		expect(emittedPayload.alertId).toBe("alert-789");
		expect(emittedPayload.title).toBe("High Error Rate");
		expect(emittedPayload.webUrl).toBe("https://sentry.io/alerts/789/");
	});

	it("should handle metric alert resolved event", async () => {
		const handler = createSentryHandler();
		const payload = metricAlertPayload("resolved");
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].type).toBe("alert.resolved");
	});

	it("should handle unknown metric alert action gracefully", async () => {
		const handler = createSentryHandler();
		const payload = metricAlertPayload("some_unknown_status");
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).skipped).toBe(true);
		expect(ctx.emitted).toHaveLength(0);
	});

	// --- Signature verification ---------------------------------------------

	it("should reject events with missing signature when clientSecret is set", async () => {
		const handler = createSentryHandler({ clientSecret: "my-secret" });
		const payload = issuePayload();
		const event = makeEvent(payload as unknown as Record<string, unknown>);
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.error).toBe("Missing signature");
		expect(result.retryable).toBe(false);
	});

	it("should reject events with invalid signature", async () => {
		const handler = createSentryHandler({ clientSecret: "my-secret" });
		const payload = issuePayload();
		const event = makeEvent(payload as unknown as Record<string, unknown>, {
			rawBody: JSON.stringify(payload),
			sentrySignature: "invalid-sig",
		});
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.error).toBe("Invalid signature");
	});

	it("should accept events with valid signature", async () => {
		const { createHmac } = await import("node:crypto");
		const secret = "test-secret-key";
		const payload = issuePayload();
		const rawBody = JSON.stringify(payload);
		const validSig = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");

		const handler = createSentryHandler({ clientSecret: secret });
		const event = makeEvent(payload as unknown as Record<string, unknown>, {
			rawBody,
			sentrySignature: validSig,
		});
		const ctx = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted).toHaveLength(1);
	});
});
