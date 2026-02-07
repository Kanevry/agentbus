import { createHmac, timingSafeEqual } from "node:crypto";

export interface GitHubWebhookHeaders {
	event: string;
	delivery: string;
	signature: string;
}

export interface GitHubWebhookResult {
	verified: boolean;
	event: string;
	delivery: string;
	payload: Record<string, unknown>;
	error?: string;
}

const SIGNATURE_PREFIX = "sha256=";

/**
 * Extract GitHub webhook headers from a request.
 *
 * Handles both single-value and array-value header maps (compatible with
 * Node.js `http.IncomingHttpHeaders`).
 */
export function parseGitHubHeaders(
	headers: Record<string, string | string[] | undefined>,
): GitHubWebhookHeaders | null {
	const event = headerValue(headers, "x-github-event");
	const delivery = headerValue(headers, "x-github-delivery");
	const signature = headerValue(headers, "x-hub-signature-256");

	if (!event || !delivery || !signature) {
		return null;
	}

	return { event, delivery, signature };
}

/**
 * Compute the HMAC-SHA256 signature for a payload using the given secret.
 *
 * Returns the signature in GitHub's canonical format: `sha256=<hex>`.
 */
export function computeSignature(payload: string, secret: string): string {
	const hmac = createHmac("sha256", secret);
	hmac.update(payload, "utf8");
	return `${SIGNATURE_PREFIX}${hmac.digest("hex")}`;
}

/**
 * Verify a GitHub webhook signature using timing-safe comparison.
 *
 * Compares the provided `signature` header value against a freshly computed
 * HMAC-SHA256 over `payload` with `secret`.  Uses `crypto.timingSafeEqual` to
 * prevent timing side-channel attacks.
 */
export function verifySignature(payload: string, signature: string, secret: string): boolean {
	if (!signature.startsWith(SIGNATURE_PREFIX)) {
		return false;
	}

	const expected = computeSignature(payload, secret);

	const sigBuffer = Buffer.from(signature);
	const expectedBuffer = Buffer.from(expected);

	// timingSafeEqual requires buffers of equal length.
	if (sigBuffer.length !== expectedBuffer.length) {
		return false;
	}

	return timingSafeEqual(sigBuffer, expectedBuffer);
}

/**
 * Full verification pipeline for an incoming GitHub webhook request.
 *
 * 1. Parses the required GitHub headers.
 * 2. Verifies the HMAC-SHA256 signature.
 * 3. Parses the JSON body into a typed payload.
 *
 * Returns a `GitHubWebhookResult` that always contains `verified` and either
 * the parsed payload or a descriptive `error` string.
 */
export function verifyGitHubWebhook(
	headers: Record<string, string | string[] | undefined>,
	body: string,
	secret: string,
): GitHubWebhookResult {
	const emptyResult: Omit<GitHubWebhookResult, "error"> = {
		verified: false,
		event: "",
		delivery: "",
		payload: {},
	};

	// --- 1. Parse headers ---------------------------------------------------
	const parsed = parseGitHubHeaders(headers);
	if (!parsed) {
		return {
			...emptyResult,
			error:
				"Missing required GitHub webhook headers (X-GitHub-Event, X-GitHub-Delivery, X-Hub-Signature-256)",
		};
	}

	// --- 2. Verify signature ------------------------------------------------
	if (!verifySignature(body, parsed.signature, secret)) {
		return {
			...emptyResult,
			event: parsed.event,
			delivery: parsed.delivery,
			error: "Signature verification failed",
		};
	}

	// --- 3. Parse JSON body -------------------------------------------------
	let payload: Record<string, unknown>;
	try {
		payload = JSON.parse(body) as Record<string, unknown>;
	} catch {
		return {
			...emptyResult,
			event: parsed.event,
			delivery: parsed.delivery,
			error: "Invalid JSON payload",
		};
	}

	return {
		verified: true,
		event: parsed.event,
		delivery: parsed.delivery,
		payload,
	};
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Resolve a single string value from a header map entry.
 *
 * HTTP header names are case-insensitive; this helper lowercases the lookup key
 * and also tries the original casing so it works with a broad set of server
 * frameworks.
 */
function headerValue(
	headers: Record<string, string | string[] | undefined>,
	name: string,
): string | undefined {
	const value = headers[name] ?? headers[name.toLowerCase()];
	if (Array.isArray(value)) {
		return value[0];
	}
	return value;
}
