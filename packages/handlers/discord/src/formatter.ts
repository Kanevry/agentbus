import type { Event } from "agentbus";
import type { DiscordEmbed, DiscordEmbedField } from "./types";

// ---------------------------------------------------------------------------
// Color mapping by event source
// ---------------------------------------------------------------------------

/**
 * Decimal color values for Discord embeds, keyed by event source.
 */
const SOURCE_COLORS: Record<string, number> = {
	github: 0x6e7681, // grey
	sentry: 0xe03e2f, // red
	vercel: 0x000000, // black
	stripe: 0x635bff, // purple
	system: 0x3498db, // blue
};

/** Default color when the source is not recognized. */
const DEFAULT_COLOR = 0x95a5a6; // grey

/**
 * Resolve an embed color for a given event source.
 */
export function colorForSource(source: string): number {
	return SOURCE_COLORS[source.toLowerCase()] ?? DEFAULT_COLOR;
}

// ---------------------------------------------------------------------------
// Payload summarization
// ---------------------------------------------------------------------------

/**
 * Create a short human-readable summary from an event payload.
 *
 * Tries common keys (`message`, `description`, `title`, `text`, `summary`)
 * and falls back to a truncated JSON representation.  The result is capped
 * at `maxLength` characters.
 */
export function summarizePayload(payload: Record<string, unknown>, maxLength = 200): string {
	const candidates = ["message", "description", "title", "text", "summary"];

	for (const key of candidates) {
		const value = payload[key];
		if (typeof value === "string" && value.length > 0) {
			return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
		}
	}

	// Fallback: compact JSON
	const json = JSON.stringify(payload);
	return json.length > maxLength ? `${json.slice(0, maxLength - 3)}...` : json;
}

// ---------------------------------------------------------------------------
// Field extraction
// ---------------------------------------------------------------------------

/**
 * Extract key-value pairs from a payload as embed fields.
 *
 * Picks up to `maxFields` top-level string/number/boolean values and
 * formats them as inline Discord embed fields.
 */
export function extractFields(
	payload: Record<string, unknown>,
	maxFields = 5,
): DiscordEmbedField[] {
	const fields: DiscordEmbedField[] = [];
	const skipKeys = new Set(["message", "description", "title", "text", "summary", "raw"]);

	for (const [key, value] of Object.entries(payload)) {
		if (fields.length >= maxFields) {
			break;
		}
		if (skipKeys.has(key)) {
			continue;
		}
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
			fields.push({
				name: key,
				value: String(value),
				inline: true,
			});
		}
	}

	return fields;
}

// ---------------------------------------------------------------------------
// Public: format event to embed
// ---------------------------------------------------------------------------

/**
 * Format an AgentBus {@link Event} into a {@link DiscordEmbed}.
 *
 * - **Color** is derived from the event source.
 * - **Title** follows the pattern `[source] type`.
 * - **Description** is a short summary of the payload.
 * - **Fields** are the first few scalar values from the payload.
 * - **Timestamp** comes from the event itself.
 */
export function formatEventToEmbed(event: Event): DiscordEmbed {
	const embed: DiscordEmbed = {
		title: `[${event.source}] ${event.type}`,
		description: summarizePayload(event.payload),
		color: colorForSource(event.source),
		fields: extractFields(event.payload),
		timestamp: event.timestamp.toISOString(),
		footer: { text: `Event ID: ${event.id}` },
	};

	return embed;
}
