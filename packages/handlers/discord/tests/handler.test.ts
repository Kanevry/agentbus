import type { Event, HandlerContext } from "agentbus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	colorForSource,
	extractFields,
	formatEventToEmbed,
	summarizePayload,
} from "../src/formatter";
import { createDiscordHandler } from "../src/handler";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEvent(overrides: Partial<Event> = {}): Event {
	return {
		id: "evt-001",
		source: "github",
		type: "push",
		payload: {
			message: "Pushed 3 commits to main",
			branch: "main",
			commits: 3,
		},
		timestamp: new Date("2026-01-15T12:00:00Z"),
		...overrides,
	};
}

function makeContext(event: Event): {
	ctx: HandlerContext;
	emitted: Array<Record<string, unknown>>;
} {
	const emitted: Array<Record<string, unknown>> = [];

	const ctx: HandlerContext = {
		event,
		bus: {
			emit: async (e) => {
				emitted.push(e as Record<string, unknown>);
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

const VALID_WEBHOOK_URL = "https://discord.com/api/webhooks/123456789/abcdeftoken";

// ---------------------------------------------------------------------------
// Mock fetch
// ---------------------------------------------------------------------------

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	fetchMock = vi.fn().mockResolvedValue({
		ok: true,
		status: 204,
		text: async () => "",
	});
	vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
	vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Formatter — color mapping
// ---------------------------------------------------------------------------

describe("colorForSource", () => {
	it("returns grey for github", () => {
		expect(colorForSource("github")).toBe(0x6e7681);
	});

	it("returns red for sentry", () => {
		expect(colorForSource("sentry")).toBe(0xe03e2f);
	});

	it("returns black for vercel", () => {
		expect(colorForSource("vercel")).toBe(0x000000);
	});

	it("returns purple for stripe", () => {
		expect(colorForSource("stripe")).toBe(0x635bff);
	});

	it("returns blue for system", () => {
		expect(colorForSource("system")).toBe(0x3498db);
	});

	it("returns default grey for unknown source", () => {
		expect(colorForSource("unknown")).toBe(0x95a5a6);
	});

	it("is case-insensitive", () => {
		expect(colorForSource("GitHub")).toBe(0x6e7681);
		expect(colorForSource("SENTRY")).toBe(0xe03e2f);
	});
});

// ---------------------------------------------------------------------------
// Formatter — summarizePayload
// ---------------------------------------------------------------------------

describe("summarizePayload", () => {
	it("picks message field first", () => {
		expect(summarizePayload({ message: "Hello", title: "World" })).toBe("Hello");
	});

	it("picks description if no message", () => {
		expect(summarizePayload({ description: "A description" })).toBe("A description");
	});

	it("picks title if no message or description", () => {
		expect(summarizePayload({ title: "A title" })).toBe("A title");
	});

	it("truncates long values", () => {
		const long = "x".repeat(300);
		const result = summarizePayload({ message: long }, 200);
		expect(result.length).toBe(200);
		expect(result.endsWith("...")).toBe(true);
	});

	it("falls back to JSON for payloads without known keys", () => {
		const result = summarizePayload({ foo: 42, bar: true });
		expect(result).toBe('{"foo":42,"bar":true}');
	});
});

// ---------------------------------------------------------------------------
// Formatter — extractFields
// ---------------------------------------------------------------------------

describe("extractFields", () => {
	it("extracts string, number, and boolean values", () => {
		const fields = extractFields({
			branch: "main",
			commits: 3,
			forced: false,
		});

		expect(fields).toHaveLength(3);
		expect(fields[0]).toEqual({ name: "branch", value: "main", inline: true });
		expect(fields[1]).toEqual({ name: "commits", value: "3", inline: true });
		expect(fields[2]).toEqual({ name: "forced", value: "false", inline: true });
	});

	it("skips known description keys and 'raw'", () => {
		const fields = extractFields({
			message: "skip me",
			description: "skip me too",
			raw: { nested: true },
			branch: "main",
		});

		expect(fields).toHaveLength(1);
		expect(fields[0].name).toBe("branch");
	});

	it("limits to maxFields", () => {
		const fields = extractFields({ a: "1", b: "2", c: "3", d: "4", e: "5", f: "6" }, 3);
		expect(fields).toHaveLength(3);
	});

	it("skips non-scalar values", () => {
		const fields = extractFields({
			nested: { deep: true },
			array: [1, 2, 3],
			valid: "yes",
		});

		expect(fields).toHaveLength(1);
		expect(fields[0].name).toBe("valid");
	});
});

// ---------------------------------------------------------------------------
// Formatter — formatEventToEmbed
// ---------------------------------------------------------------------------

describe("formatEventToEmbed", () => {
	it("creates a well-formed embed from an event", () => {
		const event = makeEvent();
		const embed = formatEventToEmbed(event);

		expect(embed.title).toBe("[github] push");
		expect(embed.description).toBe("Pushed 3 commits to main");
		expect(embed.color).toBe(0x6e7681);
		expect(embed.timestamp).toBe("2026-01-15T12:00:00.000Z");
		expect(embed.footer?.text).toBe("Event ID: evt-001");
		expect(embed.fields).toBeDefined();
		expect(embed.fields!.length).toBeGreaterThan(0);
	});

	it("maps sentry source to red", () => {
		const event = makeEvent({ source: "sentry", type: "issue.alert" });
		const embed = formatEventToEmbed(event);
		expect(embed.color).toBe(0xe03e2f);
	});
});

// ---------------------------------------------------------------------------
// Handler — creation & validation
// ---------------------------------------------------------------------------

describe("createDiscordHandler — creation", () => {
	it("creates handler with correct name and pattern", () => {
		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		expect(handler.name).toBe("discord-handler");
		expect(handler.pattern).toBe("**");
	});

	it("throws on invalid webhook URL", () => {
		expect(() => createDiscordHandler({ webhookUrl: "not-a-url" })).toThrow(
			"Invalid Discord webhook URL",
		);
	});

	it("throws on non-Discord URL", () => {
		expect(() => createDiscordHandler({ webhookUrl: "https://example.com/webhook" })).toThrow(
			"Invalid Discord webhook URL",
		);
	});
});

// ---------------------------------------------------------------------------
// Handler — Discord webhook POST
// ---------------------------------------------------------------------------

describe("createDiscordHandler — POST behavior", () => {
	it("sends a POST request with embed to webhook URL", async () => {
		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		const event = makeEvent();
		const { ctx } = makeContext(event);

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		const [url, opts] = fetchMock.mock.calls[0];
		expect(url).toBe(VALID_WEBHOOK_URL);
		expect(opts.method).toBe("POST");
		expect(opts.headers["Content-Type"]).toBe("application/json");

		const body = JSON.parse(opts.body);
		expect(body.embeds).toHaveLength(1);
		expect(body.embeds[0].title).toBe("[github] push");
	});

	it("includes username and avatar when configured", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			username: "TestBot",
			avatarUrl: "https://example.com/avatar.png",
		});
		const { ctx } = makeContext(makeEvent());

		await handler.handle(ctx);

		const body = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(body.username).toBe("TestBot");
		expect(body.avatar_url).toBe("https://example.com/avatar.png");
	});

	it("includes role mentions in content", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			mentionRoles: ["111", "222"],
		});
		const { ctx } = makeContext(makeEvent());

		await handler.handle(ctx);

		const body = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(body.content).toBe("<@&111> <@&222>");
	});

	it("appends thread_id query parameter when configured", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			threadId: "thread-999",
		});
		const { ctx } = makeContext(makeEvent());

		await handler.handle(ctx);

		const [url] = fetchMock.mock.calls[0];
		expect(url).toBe(`${VALID_WEBHOOK_URL}?thread_id=thread-999`);
	});

	it("handles webhook failure (5xx) as retryable", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 500,
			text: async () => "Internal Server Error",
		});

		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		const { ctx } = makeContext(makeEvent());

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.retryable).toBe(true);
		expect(result.error).toContain("500");
	});

	it("handles rate limiting (429) as retryable", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 429,
			text: async () => "Rate limited",
		});

		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		const { ctx } = makeContext(makeEvent());

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.retryable).toBe(true);
	});

	it("handles 4xx errors as non-retryable", async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 400,
			text: async () => "Bad Request",
		});

		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		const { ctx } = makeContext(makeEvent());

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.retryable).toBe(false);
	});

	it("handles network errors as retryable", async () => {
		fetchMock.mockRejectedValueOnce(new Error("fetch failed"));

		const handler = createDiscordHandler({ webhookUrl: VALID_WEBHOOK_URL });
		const { ctx } = makeContext(makeEvent());

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.retryable).toBe(true);
		expect(result.error).toBe("fetch failed");
	});
});

// ---------------------------------------------------------------------------
// Handler — event filtering
// ---------------------------------------------------------------------------

describe("createDiscordHandler — event filtering", () => {
	it("sends notification when event matches filter", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			eventFilter: ["github:**"],
		});
		const { ctx } = makeContext(makeEvent({ source: "github", type: "push" }));

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("filters out events that do not match", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			eventFilter: ["sentry:**"],
		});
		const { ctx } = makeContext(makeEvent({ source: "github", type: "push" }));

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect((result.data as Record<string, unknown>).filtered).toBe(true);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("sends all events when no filter is configured", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
		});
		const { ctx } = makeContext(makeEvent({ source: "custom", type: "anything" }));

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("supports multiple filter patterns", async () => {
		const handler = createDiscordHandler({
			webhookUrl: VALID_WEBHOOK_URL,
			eventFilter: ["github:**", "stripe:**"],
		});

		// GitHub event should match
		const { ctx: ctx1 } = makeContext(makeEvent({ source: "github", type: "push" }));
		await handler.handle(ctx1);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		// Stripe event should match
		const { ctx: ctx2 } = makeContext(makeEvent({ source: "stripe", type: "charge.succeeded" }));
		await handler.handle(ctx2);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		// Vercel event should NOT match
		const { ctx: ctx3 } = makeContext(makeEvent({ source: "vercel", type: "deployment.ready" }));
		const result3 = await handler.handle(ctx3);
		expect((result3.data as Record<string, unknown>).filtered).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
