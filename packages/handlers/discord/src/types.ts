// ---------------------------------------------------------------------------
// Discord Handler Configuration
// ---------------------------------------------------------------------------

/**
 * Configuration options for the Discord notification handler.
 */
export interface DiscordHandlerConfig {
	/**
	 * Discord webhook URL to post notifications to.
	 * Must be a valid Discord webhook URL.
	 *
	 * @example "https://discord.com/api/webhooks/123456/abcdef..."
	 */
	webhookUrl: string;

	/**
	 * Override the default webhook username displayed in Discord.
	 * @default "AgentBus"
	 */
	username?: string;

	/**
	 * URL of the avatar image displayed for the webhook messages.
	 */
	avatarUrl?: string;

	/**
	 * When set, messages are posted to this specific thread within the
	 * webhook's channel.
	 */
	threadId?: string;

	/**
	 * Role IDs to mention in the notification content.
	 * Each entry should be a Discord role snowflake ID.
	 *
	 * @example ["1234567890"]
	 */
	mentionRoles?: string[];

	/**
	 * Only send notifications for events matching these patterns.
	 * Uses the same glob-style pattern matching as AgentBus routes.
	 * When omitted, **all** events trigger a notification.
	 *
	 * @example ["github:**", "sentry:**"]
	 */
	eventFilter?: string[];
}

// ---------------------------------------------------------------------------
// Discord Embed
// ---------------------------------------------------------------------------

/**
 * A Discord embed object.
 *
 * Reference: https://discord.com/developers/docs/resources/message#embed-object
 */
export interface DiscordEmbed {
	/** Embed title (max 256 characters). */
	title?: string;

	/** Embed description (max 4096 characters). */
	description?: string;

	/** Color of the embed sidebar (integer representation of hex color). */
	color?: number;

	/** Inline fields (max 25). */
	fields?: DiscordEmbedField[];

	/** ISO 8601 timestamp displayed in the footer area. */
	timestamp?: string;

	/** Footer text. */
	footer?: { text: string };

	/** URL that the title links to. */
	url?: string;
}

/**
 * A single field within a Discord embed.
 */
export interface DiscordEmbedField {
	name: string;
	value: string;
	inline?: boolean;
}

// ---------------------------------------------------------------------------
// Discord Webhook Payload
// ---------------------------------------------------------------------------

/**
 * The JSON body sent to a Discord webhook endpoint.
 */
export interface DiscordWebhookPayload {
	content?: string;
	username?: string;
	avatar_url?: string;
	embeds?: DiscordEmbed[];
}
