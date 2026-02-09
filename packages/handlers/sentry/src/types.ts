/** Severity levels used by Sentry. */
export type SentrySeverity = "fatal" | "error" | "warning" | "info";

/**
 * Configuration options for the Sentry webhook handler.
 */
export interface SentryHandlerConfig {
	/**
	 * Sentry client secret used to verify webhook signatures.
	 * When set, the handler validates the `sentry-hook-signature` header
	 * against an HMAC-SHA256 digest of the request body.
	 */
	clientSecret?: string;

	/**
	 * Only process events whose severity matches one of the given levels.
	 * When omitted, all severity levels are accepted.
	 */
	severityFilter?: SentrySeverity[];

	/**
	 * Only process events originating from the listed project slugs.
	 * When omitted, events from all projects are accepted.
	 */
	projectFilter?: string[];
}

// ---------------------------------------------------------------------------
// Issue Alert Payloads
// ---------------------------------------------------------------------------

export interface SentryProject {
	id: string;
	name: string;
	slug: string;
}

export interface SentryEventData {
	event_id: string;
	title: string;
	message: string;
	platform: string;
	tags: Array<{ key: string; value: string }>;
}

export interface SentryTriggeringRule {
	id: string;
	label: string;
}

/**
 * Payload shape for Sentry *issue alert* webhooks.
 *
 * Reference: https://docs.sentry.io/product/integrations/integration-platform/webhooks/issue-alerts/
 */
export interface SentryIssuePayload {
	action: string;
	data: {
		issue: {
			id: string;
			title: string;
			culprit: string;
			level: SentrySeverity;
			status: string;
			shortId: string;
			url: string;
			project: SentryProject;
		};
		event?: SentryEventData;
		triggering_rules?: SentryTriggeringRule[];
	};
}

// ---------------------------------------------------------------------------
// Metric Alert Payloads
// ---------------------------------------------------------------------------

/**
 * Payload shape for Sentry *metric alert* webhooks.
 *
 * Reference: https://docs.sentry.io/product/integrations/integration-platform/webhooks/metric-alerts/
 */
export interface SentryAlertPayload {
	action: string;
	data: {
		metric_alert: {
			id: string;
			title: string;
			status: string;
			dateCreated: string;
			dateStarted?: string;
			query: string;
			aggregate: string;
			alertRule: {
				id: string;
				name: string;
			};
		};
		description_title: string;
		description_text: string;
		web_url: string;
	};
}
