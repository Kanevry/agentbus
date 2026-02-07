import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	computeSignature,
	parseGitHubHeaders,
	verifyGitHubWebhook,
	verifySignature,
} from "../src/webhooks/github";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const TEST_SECRET = "whsec_test_secret_12345";

function sign(body: string, secret: string): string {
	return "sha256=" + createHmac("sha256", secret).update(body, "utf8").digest("hex");
}

function makeHeaders(
	overrides: Partial<Record<string, string>> = {},
): Record<string, string | undefined> {
	return {
		"x-github-event": "issues",
		"x-github-delivery": "delivery-001",
		"x-hub-signature-256": sign('{"action":"opened"}', TEST_SECRET),
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// verifySignature
// ---------------------------------------------------------------------------

describe("verifySignature", () => {
	const body = '{"action":"opened","issue":{"id":1}}';

	it("should return true for a valid signature", () => {
		const signature = sign(body, TEST_SECRET);
		expect(verifySignature(body, signature, TEST_SECRET)).toBe(true);
	});

	it("should return false for an invalid signature", () => {
		const badSignature = "sha256=" + "a".repeat(64);
		expect(verifySignature(body, badSignature, TEST_SECRET)).toBe(false);
	});

	it("should return false when signature header is missing the sha256= prefix", () => {
		const rawHex = createHmac("sha256", TEST_SECRET).update(body, "utf8").digest("hex");
		expect(verifySignature(body, rawHex, TEST_SECRET)).toBe(false);
	});

	it("should return false for a tampered body", () => {
		const originalBody = '{"action":"opened"}';
		const signature = sign(originalBody, TEST_SECRET);
		const tamperedBody = '{"action":"closed"}';
		expect(verifySignature(tamperedBody, signature, TEST_SECRET)).toBe(false);
	});

	it("should return false with a different secret", () => {
		const signature = sign(body, TEST_SECRET);
		expect(verifySignature(body, signature, "wrong-secret")).toBe(false);
	});

	it("should handle an empty body", () => {
		const emptyBody = "";
		const signature = sign(emptyBody, TEST_SECRET);
		expect(verifySignature(emptyBody, signature, TEST_SECRET)).toBe(true);
	});

	it("should return false for empty body with wrong signature", () => {
		const emptyBody = "";
		const badSignature = sign("non-empty", TEST_SECRET);
		expect(verifySignature(emptyBody, badSignature, TEST_SECRET)).toBe(false);
	});

	it("should correctly handle the sha256= prefix", () => {
		const signature = sign(body, TEST_SECRET);
		expect(signature.startsWith("sha256=")).toBe(true);
		expect(verifySignature(body, signature, TEST_SECRET)).toBe(true);

		// Double-prefix should fail
		expect(verifySignature(body, "sha256=" + signature, TEST_SECRET)).toBe(false);
	});

	it("should return false for a truncated signature", () => {
		const signature = sign(body, TEST_SECRET);
		const truncated = signature.slice(0, -4);
		expect(verifySignature(body, truncated, TEST_SECRET)).toBe(false);
	});

	it("should return false for an extended signature", () => {
		const signature = sign(body, TEST_SECRET) + "extra";
		expect(verifySignature(body, signature, TEST_SECRET)).toBe(false);
	});
});

// ---------------------------------------------------------------------------
// computeSignature
// ---------------------------------------------------------------------------

describe("computeSignature", () => {
	it("should produce a sha256= prefixed hex string", () => {
		const sig = computeSignature("test-payload", TEST_SECRET);
		expect(sig).toMatch(/^sha256=[a-f0-9]{64}$/);
	});

	it("should match the sign helper output", () => {
		const body = '{"hello":"world"}';
		expect(computeSignature(body, TEST_SECRET)).toBe(sign(body, TEST_SECRET));
	});

	it("should produce different signatures for different payloads", () => {
		const sig1 = computeSignature("payload-1", TEST_SECRET);
		const sig2 = computeSignature("payload-2", TEST_SECRET);
		expect(sig1).not.toBe(sig2);
	});

	it("should produce different signatures for different secrets", () => {
		const body = "same-body";
		const sig1 = computeSignature(body, "secret-a");
		const sig2 = computeSignature(body, "secret-b");
		expect(sig1).not.toBe(sig2);
	});
});

// ---------------------------------------------------------------------------
// parseGitHubHeaders
// ---------------------------------------------------------------------------

describe("parseGitHubHeaders", () => {
	it("should parse all required headers", () => {
		const headers = makeHeaders();
		const parsed = parseGitHubHeaders(headers);

		expect(parsed).not.toBeNull();
		expect(parsed!.event).toBe("issues");
		expect(parsed!.delivery).toBe("delivery-001");
		expect(parsed!.signature).toMatch(/^sha256=/);
	});

	it("should return null when x-github-event is missing", () => {
		const headers = makeHeaders({ "x-github-event": undefined });
		expect(parseGitHubHeaders(headers)).toBeNull();
	});

	it("should return null when x-github-delivery is missing", () => {
		const headers = makeHeaders({ "x-github-delivery": undefined });
		expect(parseGitHubHeaders(headers)).toBeNull();
	});

	it("should return null when x-hub-signature-256 is missing", () => {
		const headers = makeHeaders({ "x-hub-signature-256": undefined });
		expect(parseGitHubHeaders(headers)).toBeNull();
	});

	it("should handle array-value headers (first element)", () => {
		const headers: Record<string, string | string[] | undefined> = {
			"x-github-event": ["push", "issues"],
			"x-github-delivery": ["del-123"],
			"x-hub-signature-256": [sign("{}", TEST_SECRET)],
		};

		const parsed = parseGitHubHeaders(headers);
		expect(parsed).not.toBeNull();
		expect(parsed!.event).toBe("push");
		expect(parsed!.delivery).toBe("del-123");
	});
});

// ---------------------------------------------------------------------------
// verifyGitHubWebhook (full pipeline)
// ---------------------------------------------------------------------------

describe("verifyGitHubWebhook", () => {
	it("should verify a valid webhook", () => {
		const body = JSON.stringify({ action: "opened", issue: { id: 42 } });
		const headers = {
			"x-github-event": "issues",
			"x-github-delivery": "del-abc",
			"x-hub-signature-256": sign(body, TEST_SECRET),
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(true);
		expect(result.event).toBe("issues");
		expect(result.delivery).toBe("del-abc");
		expect(result.payload).toEqual({ action: "opened", issue: { id: 42 } });
		expect(result.error).toBeUndefined();
	});

	it("should fail when required headers are missing", () => {
		const body = "{}";
		const headers = {
			"x-github-event": "push",
			// missing delivery and signature
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.error).toContain("Missing required GitHub webhook headers");
	});

	it("should fail with invalid signature", () => {
		const body = '{"action":"opened"}';
		const headers = {
			"x-github-event": "issues",
			"x-github-delivery": "del-xyz",
			"x-hub-signature-256": "sha256=" + "0".repeat(64),
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.event).toBe("issues");
		expect(result.delivery).toBe("del-xyz");
		expect(result.error).toContain("Signature verification failed");
	});

	it("should fail with tampered body", () => {
		const originalBody = '{"action":"opened"}';
		const tamperedBody = '{"action":"closed"}';
		const headers = {
			"x-github-event": "issues",
			"x-github-delivery": "del-tampered",
			"x-hub-signature-256": sign(originalBody, TEST_SECRET),
		};

		const result = verifyGitHubWebhook(headers, tamperedBody, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.error).toContain("Signature verification failed");
	});

	it("should fail with wrong secret", () => {
		const body = '{"action":"opened"}';
		const headers = {
			"x-github-event": "issues",
			"x-github-delivery": "del-wrong-secret",
			"x-hub-signature-256": sign(body, "correct-secret"),
		};

		const result = verifyGitHubWebhook(headers, body, "wrong-secret");

		expect(result.verified).toBe(false);
		expect(result.error).toContain("Signature verification failed");
	});

	it("should fail with invalid JSON body even if signature is valid", () => {
		const body = "not-valid-json{{{";
		const headers = {
			"x-github-event": "push",
			"x-github-delivery": "del-bad-json",
			"x-hub-signature-256": sign(body, TEST_SECRET),
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.error).toContain("Invalid JSON payload");
	});

	it("should handle an empty JSON body", () => {
		const body = "{}";
		const headers = {
			"x-github-event": "ping",
			"x-github-delivery": "del-empty",
			"x-hub-signature-256": sign(body, TEST_SECRET),
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(true);
		expect(result.payload).toEqual({});
	});

	it("should populate event and delivery even on signature failure", () => {
		const body = '{"action":"opened"}';
		const headers = {
			"x-github-event": "pull_request",
			"x-github-delivery": "del-sig-fail",
			"x-hub-signature-256": "sha256=invalid",
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.event).toBe("pull_request");
		expect(result.delivery).toBe("del-sig-fail");
	});

	it("should handle signature without sha256= prefix", () => {
		const body = '{"action":"opened"}';
		const rawHex = createHmac("sha256", TEST_SECRET).update(body, "utf8").digest("hex");
		const headers = {
			"x-github-event": "issues",
			"x-github-delivery": "del-no-prefix",
			"x-hub-signature-256": rawHex, // Missing sha256= prefix
		};

		const result = verifyGitHubWebhook(headers, body, TEST_SECRET);

		expect(result.verified).toBe(false);
		expect(result.error).toContain("Signature verification failed");
	});
});
