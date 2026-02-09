import type { Event, EventHandler, HandlerContext, HandlerResult } from "agentbus";
import { formatEventToEmbed } from "./formatter";
import type { DiscordHandlerConfig, DiscordWebhookPayload } from "./types";

/**
 * Validate that a string looks like a Discord webhook URL.
 */
function isValidWebhookUrl(url: string): boolean {
	try {
		const parsed = new URL(url);
		return (
			(parsed.protocol === "https:" || parsed.protocol === "http:") &&
			parsed.hostname.includes("discord.com") &&
			parsed.pathname.includes("/api/webhooks/")
		);
	} catch {
		return false;
	}
}

/**
 * Check whether an event type matches any of the given filter patterns.
 *
 * Supports simple glob-style matching:
 * - `*` matches any characters except `:`
 * - `**` matches everything (including `:`)
 *
 * If no filters are provided, everything matches.
 */
function matchesFilter(eventType: string, source: string, filters?: string[]): boolean {
	if (!filters || filters.length === 0) {
		return true;
	}

	const eventKey = `${source}:${eventType}`;

	for (const pattern of filters) {
		const regexStr = pattern
			.replace(/\./g, "\\.")
			.replace(/\*\*/g, "\u00A7DOUBLESTAR\u00A7")
			.replace(/\*/g, "[^:]*")
			.replace(/\u00A7DOUBLESTAR\u00A7/g, ".*");

		const regex = new RegExp(`^${regexStr}$`);
		if (regex.test(eventKey)) {
			return true;
		}
	}

	return false;
}

/**
 * Build the Discord webhook payload from an event and handler config.
 */
function buildWebhookPayload(event: Event, config: DiscordHandlerConfig): DiscordWebhookPayload {
	const embed = formatEventToEmbed(event);
	const body: DiscordWebhookPayload = { embeds: [embed] };

	if (config.username) {
		body.username = config.username;
	}
	if (config.avatarUrl) {
		body.avatar_url = config.avatarUrl;
	}
	if (config.mentionRoles?.length) {
		body.content = config.mentionRoles.map((id) => `<@&${id}>`).join(" ");
	}

	return body;
}

/**
 * Resolve the webhook URL, appending thread_id if configured.
 */
function resolveWebhookUrl(config: DiscordHandlerConfig): string {
	let url = config.webhookUrl;
	if (config.threadId) {
		const separator = url.includes("?") ? "&" : "?";
		url = `${url}${separator}thread_id=${config.threadId}`;
	}
	return url;
}

/**
 * Send the payload to Discord and return a handler result.
 */
async function postToDiscord(
	url: string,
	body: DiscordWebhookPayload,
	event: Event,
	logger: HandlerContext["logger"],
): Promise<HandlerResult> {
	const response = await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

	if (!response.ok) {
		const errorText = await response.text();
		logger.error(`Discord webhook failed (${response.status}): ${errorText}`);
		return {
			success: false,
			error: `Discord webhook returned ${response.status}: ${errorText}`,
			retryable: response.status >= 500 || response.status === 429,
		};
	}

	logger.info(`Discord notification sent for ${event.source}:${event.type}`);
	return {
		success: true,
		data: { eventSource: event.source, eventType: event.type, statusCode: response.status },
	};
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Create a Discord notification handler for AgentBus.
 *
 * Acts as a notification sink -- subscribes to all events (pattern `**`) and
 * posts formatted embed messages to a Discord webhook URL.  Use `eventFilter`
 * in the config to limit which events trigger notifications.
 *
 * @example
 * ```ts
 * import { createDiscordHandler } from "@agentbus/handler-discord";
 *
 * const handler = createDiscordHandler({
 *   webhookUrl: "https://discord.com/api/webhooks/123/abc...",
 *   username: "My Agent",
 *   eventFilter: ["github:**", "sentry:**"],
 * });
 * ```
 *
 * @throws {Error} If `webhookUrl` is not a valid Discord webhook URL.
 */
export function createDiscordHandler(config: DiscordHandlerConfig): EventHandler {
	if (!isValidWebhookUrl(config.webhookUrl)) {
		throw new Error(
			`Invalid Discord webhook URL: ${config.webhookUrl}. ` +
				"Expected a URL like https://discord.com/api/webhooks/<id>/<token>",
		);
	}

	return {
		name: "discord-handler",
		pattern: "**",
		handle: async (ctx: HandlerContext): Promise<HandlerResult> => {
			const { event, logger } = ctx;

			try {
				if (!matchesFilter(event.type, event.source, config.eventFilter)) {
					logger.info(`Discord: event ${event.source}:${event.type} filtered out`);
					return { success: true, data: { filtered: true } };
				}

				const body = buildWebhookPayload(event, config);
				const url = resolveWebhookUrl(config);
				return await postToDiscord(url, body, event, logger);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				logger.error(`Discord handler error: ${message}`);
				return { success: false, error: message, retryable: true };
			}
		},
	};
}
