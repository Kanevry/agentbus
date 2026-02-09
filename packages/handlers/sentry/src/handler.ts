import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventHandler, HandlerContext, HandlerResult } from "agentbus";
import type { SentryAlertPayload, SentryHandlerConfig, SentryIssuePayload } from "./types";

/**
 * Map Sentry webhook `action` values to the sub-event types emitted by this
 * handler. Actions that don't map to a known sub-event are handled gracefully.
 */
const ISSUE_ACTION_MAP: Record<string, string> = {
	created: "sentry:issue.created",
	triggered: "sentry:issue.created",
	resolved: "sentry:issue.resolved",
	regression: "sentry:issue.regression",
	ignored: "sentry:issue.ignored",
	assigned: "sentry:issue.assigned",
};

const ALERT_ACTION_MAP: Record<string, string> = {
	triggered: "sentry:alert.triggered",
	critical: "sentry:alert.triggered",
	warning: "sentry:alert.triggered",
	resolved: "sentry:alert.resolved",
};

// ---------------------------------------------------------------------------
// Signature verification
// ---------------------------------------------------------------------------

function verifySignature(body: string, signature: string, secret: string): boolean {
	const expected = createHmac("sha256", secret).update(body, "utf8").digest("hex");

	const sigBuffer = Buffer.from(signature);
	const expectedBuffer = Buffer.from(expected);

	if (sigBuffer.length !== expectedBuffer.length) {
		return false;
	}

	return timingSafeEqual(sigBuffer, expectedBuffer);
}

// ---------------------------------------------------------------------------
// Payload helpers
// ---------------------------------------------------------------------------

function isMetricAlert(payload: Record<string, unknown>): boolean {
	const data = payload.data as Record<string, unknown> | undefined;
	return data != null && "metric_alert" in data;
}

function isIssueAlert(payload: Record<string, unknown>): boolean {
	const data = payload.data as Record<string, unknown> | undefined;
	return data != null && "issue" in data;
}

// ---------------------------------------------------------------------------
// Handler implementation
// ---------------------------------------------------------------------------

/**
 * Create a `SentryHandler` that implements the {@link EventHandler} interface.
 *
 * The handler processes incoming Sentry webhook events and re-emits them as
 * typed sub-events on the bus (`sentry:issue.*`, `sentry:alert.*`).
 */
export function createSentryHandler(config: SentryHandlerConfig = {}): EventHandler {
	const handler: EventHandler = {
		name: "sentry-handler",
		pattern: "sentry:**",

		async handle(ctx: HandlerContext): Promise<HandlerResult> {
			const { event, logger } = ctx;
			const payload = event.payload;

			// -----------------------------------------------------------------
			// 1. Signature verification (optional)
			// -----------------------------------------------------------------
			if (config.clientSecret) {
				const rawBody = (event.metadata?.rawBody as string) ?? "";
				const signature = (event.metadata?.sentrySignature as string) ?? "";

				if (!signature) {
					logger.warn("Missing sentry-hook-signature header — rejecting event");
					return { success: false, error: "Missing signature", retryable: false };
				}

				if (!verifySignature(rawBody, signature, config.clientSecret)) {
					logger.warn("Sentry signature verification failed");
					return { success: false, error: "Invalid signature", retryable: false };
				}
			}

			// -----------------------------------------------------------------
			// 2. Route to the appropriate sub-handler
			// -----------------------------------------------------------------
			if (isMetricAlert(payload)) {
				return handleMetricAlert(payload as unknown as SentryAlertPayload, ctx, config);
			}

			if (isIssueAlert(payload)) {
				return handleIssueAlert(payload as unknown as SentryIssuePayload, ctx, config);
			}

			logger.warn(`Unknown Sentry payload structure for event ${event.id}`);
			return {
				success: true,
				data: { action: "unknown", skipped: true },
			};
		},
	};

	return handler;
}

// ---------------------------------------------------------------------------
// Issue alert handler
// ---------------------------------------------------------------------------

async function handleIssueAlert(
	payload: SentryIssuePayload,
	ctx: HandlerContext,
	config: SentryHandlerConfig,
): Promise<HandlerResult> {
	const { bus, logger } = ctx;
	const { action, data } = payload;
	const issue = data.issue;

	// Severity filter
	if (config.severityFilter && config.severityFilter.length > 0) {
		if (!config.severityFilter.includes(issue.level)) {
			logger.info(`Skipping issue ${issue.shortId} — severity "${issue.level}" not in filter`);
			return {
				success: true,
				data: { action, filtered: true, reason: "severity" },
			};
		}
	}

	// Project filter
	if (config.projectFilter && config.projectFilter.length > 0) {
		if (!config.projectFilter.includes(issue.project.slug)) {
			logger.info(
				`Skipping issue ${issue.shortId} — project "${issue.project.slug}" not in filter`,
			);
			return {
				success: true,
				data: { action, filtered: true, reason: "project" },
			};
		}
	}

	// Determine sub-event type
	const subEventType = ISSUE_ACTION_MAP[action];
	if (!subEventType) {
		logger.warn(`Unknown Sentry issue action: "${action}"`);
		return {
			success: true,
			data: { action, skipped: true, reason: "unknown_action" },
		};
	}

	logger.info(`Sentry issue ${action}: [${issue.level}] ${issue.title} (${issue.project.slug})`);

	// Emit sub-event
	await bus.emit({
		source: "sentry",
		type: subEventType.replace("sentry:", ""),
		payload: {
			issueId: issue.id,
			shortId: issue.shortId,
			title: issue.title,
			culprit: issue.culprit,
			level: issue.level,
			status: issue.status,
			url: issue.url,
			project: {
				name: issue.project.name,
				slug: issue.project.slug,
			},
			event: data.event
				? {
						eventId: data.event.event_id,
						title: data.event.title,
						message: data.event.message,
						platform: data.event.platform,
						tags: data.event.tags,
					}
				: undefined,
			triggeringRules: data.triggering_rules,
		},
		metadata: { originalAction: action },
	});

	return {
		success: true,
		data: {
			action,
			title: issue.title,
			level: issue.level,
			project: issue.project.slug,
			url: issue.url,
		},
	};
}

// ---------------------------------------------------------------------------
// Metric alert handler
// ---------------------------------------------------------------------------

async function handleMetricAlert(
	payload: SentryAlertPayload,
	ctx: HandlerContext,
	_config: SentryHandlerConfig,
): Promise<HandlerResult> {
	const { bus, logger } = ctx;
	const { action, data } = payload;
	const alert = data.metric_alert;

	// Determine sub-event type
	const subEventType = ALERT_ACTION_MAP[action];
	if (!subEventType) {
		logger.warn(`Unknown Sentry metric alert action: "${action}"`);
		return {
			success: true,
			data: { action, skipped: true, reason: "unknown_action" },
		};
	}

	logger.info(`Sentry metric alert ${action}: ${alert.title} (status: ${alert.status})`);

	// Emit sub-event
	await bus.emit({
		source: "sentry",
		type: subEventType.replace("sentry:", ""),
		payload: {
			alertId: alert.id,
			title: alert.title,
			status: alert.status,
			dateCreated: alert.dateCreated,
			dateStarted: alert.dateStarted,
			query: alert.query,
			aggregate: alert.aggregate,
			alertRule: alert.alertRule,
			descriptionTitle: data.description_title,
			descriptionText: data.description_text,
			webUrl: data.web_url,
		},
		metadata: { originalAction: action },
	});

	return {
		success: true,
		data: {
			action,
			title: alert.title,
			status: alert.status,
			url: data.web_url,
		},
	};
}
