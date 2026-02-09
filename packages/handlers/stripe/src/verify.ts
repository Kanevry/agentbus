import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Parsed components of a Stripe `stripe-signature` header.
 */
export interface StripeSignatureParts {
	timestamp: string;
	signatures: string[];
}

/**
 * Parse the `stripe-signature` header value into its constituent parts.
 *
 * The header format is a comma-separated list of `key=value` pairs:
 *   `t=<timestamp>,v1=<signature>[,v1=<signature>...]`
 *
 * @returns Parsed parts, or `null` if the header is malformed.
 */
export function parseStripeSignature(header: string): StripeSignatureParts | null {
	const parts = header.split(",");

	let timestamp: string | undefined;
	const signatures: string[] = [];

	for (const part of parts) {
		const [key, value] = part.split("=", 2);
		if (!key || !value) {
			continue;
		}
		const trimmedKey = key.trim();
		const trimmedValue = value.trim();

		if (trimmedKey === "t") {
			timestamp = trimmedValue;
		} else if (trimmedKey === "v1") {
			signatures.push(trimmedValue);
		}
	}

	if (!timestamp || signatures.length === 0) {
		return null;
	}

	return { timestamp, signatures };
}

/**
 * Compute the expected Stripe webhook signature.
 *
 * Stripe signs payloads by computing:
 *   `HMAC-SHA256(secret, "${timestamp}.${payload}")`
 *
 * @param payload   - The raw request body (string).
 * @param timestamp - The `t` value from the `stripe-signature` header.
 * @param secret    - The webhook endpoint signing secret (`whsec_...`).
 * @returns The hex-encoded HMAC digest.
 */
export function computeStripeSignature(payload: string, timestamp: string, secret: string): string {
	const signedPayload = `${timestamp}.${payload}`;
	const hmac = createHmac("sha256", secret);
	hmac.update(signedPayload, "utf8");
	return hmac.digest("hex");
}

/**
 * Verify a Stripe webhook signature using timing-safe comparison.
 *
 * Parses the `stripe-signature` header, computes the expected HMAC-SHA256
 * digest, and compares it against each `v1` signature in the header using
 * `crypto.timingSafeEqual` to prevent timing side-channel attacks.
 *
 * @param payload   - The raw request body (string).
 * @param signature - The full `stripe-signature` header value.
 * @param secret    - The webhook endpoint signing secret.
 * @returns `true` if any `v1` signature matches the expected digest.
 */
export function verifyStripeSignature(payload: string, signature: string, secret: string): boolean {
	const parsed = parseStripeSignature(signature);
	if (!parsed) {
		return false;
	}

	const expected = computeStripeSignature(payload, parsed.timestamp, secret);
	const expectedBuffer = Buffer.from(expected, "utf8");

	for (const sig of parsed.signatures) {
		const sigBuffer = Buffer.from(sig, "utf8");

		// timingSafeEqual requires buffers of equal length.
		if (sigBuffer.length !== expectedBuffer.length) {
			continue;
		}

		if (timingSafeEqual(sigBuffer, expectedBuffer)) {
			return true;
		}
	}

	return false;
}
