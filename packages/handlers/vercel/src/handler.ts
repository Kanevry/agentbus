import { createHmac, timingSafeEqual } from "node:crypto";
import type { EventHandler, HandlerContext, HandlerResult } from "agentbus";
import type {
	VercelDeploymentEvent,
	VercelDeploymentPayload,
	VercelDomainPayload,
	VercelHandlerConfig,
} from "./types";

/**
 * Map of Vercel webhook event types to internal AgentBus event types.
 */
const EVENT_TYPE_MAP: Record<string, string> = {
	"deployment.created": "vercel:deploy.started",
	"deployment.succeeded": "vercel:deploy.succeeded",
	"deployment.ready": "vercel:deploy.succeeded",
	"deployment.error": "vercel:deploy.failed",
	"deployment.canceled": "vercel:deploy.canceled",
	"deployment.cancelled": "vercel:deploy.canceled",
	"domain.created": "vercel:domain.created",
};

/**
 * Verify a Vercel webhook signature using HMAC-SHA1.
 *
 * Vercel signs webhook payloads with the webhook secret using HMAC-SHA1
 * and sends the signature in the `x-vercel-signature` header.
 */
function verifyWebhookSignature(rawBody: string, signature: string, secret: string): boolean {
	const hmac = createHmac("sha1", secret);
	hmac.update(rawBody, "utf8");
	const expected = hmac.digest("hex");

	const sigBuffer = Buffer.from(signature);
	const expectedBuffer = Buffer.from(expected);

	if (sigBuffer.length !== expectedBuffer.length) {
		return false;
	}

	return timingSafeEqual(sigBuffer, expectedBuffer);
}

/**
 * Extract normalized deployment data from a Vercel webhook payload.
 */
function extractDeploymentData(payload: Record<string, unknown>): VercelDeploymentEvent | null {
	const deployment = (payload.payload ?? payload) as Partial<VercelDeploymentPayload>;

	if (!deployment.id || !deployment.name) {
		return null;
	}

	const meta = deployment.meta ?? {};

	return {
		deploymentId: deployment.id,
		project: deployment.name,
		url: deployment.url ?? "",
		target: deployment.target ?? null,
		state: deployment.state ?? "BUILDING",
		gitRef: meta.githubCommitRef,
		gitCommitMessage: meta.githubCommitMessage,
		gitOrg: meta.githubCommitOrg ?? meta.githubOrg,
		gitRepo: meta.githubCommitRepo ?? meta.githubRepo,
		error: deployment.error,
	};
}

/**
 * Extract domain data from a Vercel webhook payload.
 */
function extractDomainData(payload: Record<string, unknown>): Partial<VercelDomainPayload> | null {
	const domain = (payload.payload ?? payload) as Partial<VercelDomainPayload>;

	if (!domain.domain) {
		return null;
	}

	return {
		domain: domain.domain,
		verified: domain.verified ?? false,
		projectId: domain.projectId,
		createdAt: domain.createdAt,
	};
}

/**
 * Verify the webhook signature from event metadata.
 * Returns a failure HandlerResult if verification fails, or null if OK.
 */
function checkSignature(ctx: HandlerContext, webhookSecret: string): HandlerResult | null {
	const rawBody = ctx.event.metadata?.rawBody as string | undefined;
	const signature = ctx.event.metadata?.signature as string | undefined;

	if (!rawBody || !signature) {
		ctx.logger.warn("Webhook secret configured but no rawBody/signature in metadata");
		return {
			success: false,
			error: "Missing webhook signature for verification",
			retryable: false,
		};
	}

	if (!verifyWebhookSignature(rawBody, signature, webhookSecret)) {
		ctx.logger.error("Vercel webhook signature verification failed");
		return {
			success: false,
			error: "Webhook signature verification failed",
			retryable: false,
		};
	}

	return null;
}

/**
 * Handle a Vercel deployment event (deployment.created, .succeeded, .error, .canceled).
 */
async function handleDeploymentEvent(
	ctx: HandlerContext,
	rawType: string,
	mappedType: string,
	projectFilter: string[] | undefined,
): Promise<HandlerResult> {
	const deploymentData = extractDeploymentData(ctx.event.payload);
	if (!deploymentData) {
		ctx.logger.warn("Could not extract deployment data from payload");
		return {
			success: false,
			error: "Invalid deployment payload: missing id or name",
			retryable: false,
		};
	}

	if (projectFilter?.length && !projectFilter.includes(deploymentData.project)) {
		ctx.logger.info(`Skipping event for project "${deploymentData.project}" (not in filter)`);
		return {
			success: true,
			data: { skipped: true, reason: "project_filtered", project: deploymentData.project },
		};
	}

	ctx.logger.info(
		`Vercel ${rawType}: ${deploymentData.project} → ${deploymentData.url} (${deploymentData.target ?? "unknown"})`,
	);

	await ctx.bus.emit({
		source: "vercel-handler",
		type: mappedType,
		payload: deploymentData as unknown as Record<string, unknown>,
		metadata: {
			vercelEventType: rawType,
			project: deploymentData.project,
			target: deploymentData.target,
			gitRef: deploymentData.gitRef,
		},
	});

	return {
		success: true,
		data: {
			emitted: mappedType,
			project: deploymentData.project,
			deploymentId: deploymentData.deploymentId,
			url: deploymentData.url,
		},
	};
}

/**
 * Handle a Vercel domain event (domain.created).
 */
async function handleDomainEvent(
	ctx: HandlerContext,
	rawType: string,
	mappedType: string,
): Promise<HandlerResult> {
	const domainData = extractDomainData(ctx.event.payload);
	if (!domainData) {
		ctx.logger.warn("Could not extract domain data from payload");
		return {
			success: false,
			error: "Invalid domain payload: missing domain",
			retryable: false,
		};
	}

	ctx.logger.info(`Vercel ${rawType}: ${domainData.domain}`);

	await ctx.bus.emit({
		source: "vercel-handler",
		type: mappedType,
		payload: domainData as unknown as Record<string, unknown>,
		metadata: {
			vercelEventType: rawType,
			domain: domainData.domain,
		},
	});

	return {
		success: true,
		data: { emitted: mappedType, domain: domainData.domain },
	};
}

/**
 * Create a Vercel webhook handler for AgentBus.
 *
 * Handles Vercel webhook events and re-emits them as normalized AgentBus events:
 * - `deployment.created` -> `vercel:deploy.started`
 * - `deployment.succeeded` / `deployment.ready` -> `vercel:deploy.succeeded`
 * - `deployment.error` -> `vercel:deploy.failed`
 * - `deployment.canceled` -> `vercel:deploy.canceled`
 * - `domain.created` -> `vercel:domain.created`
 *
 * @example
 * ```ts
 * import { createVercelHandler } from "@agentbus/handler-vercel";
 *
 * const handler = createVercelHandler({
 *   webhookSecret: process.env.VERCEL_WEBHOOK_SECRET,
 *   projectFilter: ["my-app"],
 * });
 * ```
 */
export function createVercelHandler(config: VercelHandlerConfig = {}): EventHandler {
	return {
		name: "vercel-handler",
		pattern: "vercel:**",

		async handle(ctx: HandlerContext): Promise<HandlerResult> {
			const { event, logger } = ctx;

			// --- 1. Determine event type -------------------------------------------
			const vercelEventType = event.metadata?.vercelEvent as string | undefined;
			const rawType = vercelEventType ?? event.type.replace(/^vercel:/, "");

			const mappedType = EVENT_TYPE_MAP[rawType];
			if (!mappedType) {
				logger.warn(`Unknown Vercel event type: ${rawType}`);
				return { success: true, data: { skipped: true, reason: "unknown_event_type" } };
			}

			// --- 2. Verify webhook signature if configured -------------------------
			if (config.webhookSecret) {
				const signatureError = checkSignature(ctx, config.webhookSecret);
				if (signatureError) return signatureError;
			}

			// --- 3. Dispatch to category handler -----------------------------------
			if (rawType.startsWith("deployment.")) {
				return handleDeploymentEvent(ctx, rawType, mappedType, config.projectFilter);
			}

			if (rawType.startsWith("domain.")) {
				return handleDomainEvent(ctx, rawType, mappedType);
			}

			return { success: true, data: { skipped: true, reason: "unhandled_category" } };
		},
	};
}
