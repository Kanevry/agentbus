/**
 * Configuration for the Vercel webhook handler.
 */
export interface VercelHandlerConfig {
	/**
	 * Webhook secret for verifying request signatures.
	 * When set, incoming webhook payloads are verified using HMAC-SHA1
	 * against the `x-vercel-signature` header.
	 */
	webhookSecret?: string;

	/**
	 * Optional list of Vercel project names to handle.
	 * When set, events from projects not in this list are skipped.
	 */
	projectFilter?: string[];
}

/**
 * Vercel deployment metadata extracted from the git provider.
 */
export interface VercelDeploymentMeta {
	githubCommitRef?: string;
	githubCommitMessage?: string;
	githubCommitOrg?: string;
	githubCommitRepo?: string;
	githubOrg?: string;
	githubRepo?: string;
}

/**
 * Payload shape for Vercel deployment webhook events.
 */
export interface VercelDeploymentPayload {
	/** Unique deployment ID */
	id: string;
	/** Project name */
	name: string;
	/** Deployment URL (without protocol) */
	url: string;
	/** Deployment state */
	state: "READY" | "ERROR" | "BUILDING" | "CANCELED" | "QUEUED" | "INITIALIZING";
	/** Deployment target environment */
	target: "production" | "preview" | null;
	/** Git and build metadata */
	meta: VercelDeploymentMeta;
	/** Error message when state is ERROR */
	error?: {
		code: string;
		message: string;
	};
	/** Vercel project ID */
	projectId?: string;
	/** Deployment creator */
	creator?: {
		uid: string;
		username: string;
	};
}

/**
 * Payload shape for Vercel domain webhook events.
 */
export interface VercelDomainPayload {
	/** Domain name */
	domain: string;
	/** Whether the domain has been verified */
	verified: boolean;
	/** Associated project ID */
	projectId?: string;
	/** Timestamp of the event */
	createdAt?: number;
}

/**
 * Normalized event data emitted by the Vercel handler.
 */
export interface VercelDeploymentEvent {
	deploymentId: string;
	project: string;
	url: string;
	target: "production" | "preview" | null;
	state: string;
	gitRef?: string;
	gitCommitMessage?: string;
	gitOrg?: string;
	gitRepo?: string;
	error?: { code: string; message: string };
}
