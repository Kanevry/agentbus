import type { EventHandler, HandlerContext, HandlerResult } from "agentbus";
import type {
	GitHubCheckRunPayload,
	GitHubHandlerConfig,
	GitHubIssuePayload,
	GitHubPRPayload,
	GitHubPushPayload,
	GitHubWorkflowRunPayload,
} from "./types";

// ---------------------------------------------------------------------------
// GitHubHandler — processes incoming GitHub webhook events and emits
// fine-grained sub-events on the bus.
// ---------------------------------------------------------------------------

export class GitHubHandler implements EventHandler {
	readonly name = "github";
	readonly pattern = "github:**";

	private readonly config: GitHubHandlerConfig;

	constructor(config: GitHubHandlerConfig = {}) {
		this.config = config;
	}

	async handle(ctx: HandlerContext): Promise<HandlerResult> {
		const { event, bus, logger } = ctx;
		const payload = event.payload;

		// The original GitHub event type is stored in `event.type` (e.g. "push",
		// "pull_request", "issues").  The metadata may also carry it explicitly.
		const githubEvent = (event.metadata?.githubEvent as string) ?? event.type;

		// If the handler is configured to filter specific event types, skip
		// events that are not in the allow-list.
		if (this.config.events && this.config.events.length > 0) {
			if (!this.config.events.includes(githubEvent)) {
				logger.info(`Skipping unsubscribed GitHub event: ${githubEvent}`);
				return { success: true, data: { skipped: true, event: githubEvent } };
			}
		}

		logger.info(`Processing GitHub event: ${githubEvent}`);

		try {
			switch (githubEvent) {
				case "push":
					return await this.handlePush(payload as unknown as GitHubPushPayload, bus, logger);

				case "pull_request":
					return await this.handlePullRequest(payload as unknown as GitHubPRPayload, bus, logger);

				case "issues":
					return await this.handleIssue(payload as unknown as GitHubIssuePayload, bus, logger);

				case "check_run":
					return await this.handleCheckRun(
						payload as unknown as GitHubCheckRunPayload,
						bus,
						logger,
					);

				case "workflow_run":
					return await this.handleWorkflowRun(
						payload as unknown as GitHubWorkflowRunPayload,
						bus,
						logger,
					);

				default:
					logger.warn(`Unhandled GitHub event type: ${githubEvent}`);
					return {
						success: true,
						data: { event: githubEvent, action: "passthrough" },
					};
			}
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			logger.error(`Error processing GitHub ${githubEvent} event: ${message}`);
			return { success: false, error: message, retryable: true };
		}
	}

	// -----------------------------------------------------------------------
	// Push
	// -----------------------------------------------------------------------

	private async handlePush(
		payload: GitHubPushPayload,
		bus: HandlerContext["bus"],
		logger: HandlerContext["logger"],
	): Promise<HandlerResult> {
		const branch = payload.ref.replace("refs/heads/", "");
		const repo = payload.repository?.full_name ?? "unknown";
		const commitCount = payload.commits?.length ?? 0;

		logger.info(`Push to ${repo}#${branch} — ${commitCount} commit(s)`);

		await bus.emit({
			source: "github",
			type: "push",
			payload: {
				ref: payload.ref,
				branch,
				before: payload.before,
				after: payload.after,
				repository: payload.repository,
				sender: payload.sender,
				commits: payload.commits,
				headCommit: payload.head_commit,
				created: payload.created,
				deleted: payload.deleted,
				forced: payload.forced,
				compare: payload.compare,
			},
			metadata: { repo, branch, commitCount },
		});

		return {
			success: true,
			data: { event: "push", repo, branch, commitCount },
		};
	}

	// -----------------------------------------------------------------------
	// Pull Request
	// -----------------------------------------------------------------------

	private async handlePullRequest(
		payload: GitHubPRPayload,
		bus: HandlerContext["bus"],
		logger: HandlerContext["logger"],
	): Promise<HandlerResult> {
		const action = payload.action;
		const pr = payload.pull_request;
		const repo = payload.repository?.full_name ?? "unknown";

		// Map GitHub PR actions to specific sub-event types.
		let subType: string;
		if (action === "closed" && pr?.merged) {
			subType = "pr.merged";
		} else {
			subType = `pr.${action}`;
		}

		logger.info(`PR #${pr?.number} ${subType} on ${repo}`);

		await bus.emit({
			source: "github",
			type: subType,
			payload: {
				action,
				number: payload.number,
				pullRequest: pr,
				repository: payload.repository,
				sender: payload.sender,
			},
			metadata: {
				repo,
				prNumber: pr?.number,
				prTitle: pr?.title,
				action,
				merged: pr?.merged ?? false,
			},
		});

		return {
			success: true,
			data: { event: "pull_request", subType, repo, number: pr?.number },
		};
	}

	// -----------------------------------------------------------------------
	// Issues
	// -----------------------------------------------------------------------

	private async handleIssue(
		payload: GitHubIssuePayload,
		bus: HandlerContext["bus"],
		logger: HandlerContext["logger"],
	): Promise<HandlerResult> {
		const action = payload.action;
		const issue = payload.issue;
		const repo = payload.repository?.full_name ?? "unknown";
		const subType = `issue.${action}`;

		logger.info(`Issue #${issue?.number} ${action} on ${repo}`);

		await bus.emit({
			source: "github",
			type: subType,
			payload: {
				action,
				issue,
				repository: payload.repository,
				sender: payload.sender,
			},
			metadata: {
				repo,
				issueNumber: issue?.number,
				issueTitle: issue?.title,
				action,
			},
		});

		return {
			success: true,
			data: { event: "issues", subType, repo, number: issue?.number },
		};
	}

	// -----------------------------------------------------------------------
	// Check Run
	// -----------------------------------------------------------------------

	private async handleCheckRun(
		payload: GitHubCheckRunPayload,
		bus: HandlerContext["bus"],
		logger: HandlerContext["logger"],
	): Promise<HandlerResult> {
		const action = payload.action;
		const checkRun = payload.check_run;
		const repo = payload.repository?.full_name ?? "unknown";

		// Emit specific sub-events for completed check runs based on conclusion.
		let subType: string;
		if (action === "completed") {
			const conclusion = checkRun?.conclusion ?? "unknown";
			subType = conclusion === "success" ? "check.completed" : "check.failed";
		} else {
			subType = `check.${action}`;
		}

		logger.info(`Check run "${checkRun?.name}" ${subType} on ${repo}`);

		await bus.emit({
			source: "github",
			type: subType,
			payload: {
				action,
				checkRun,
				repository: payload.repository,
				sender: payload.sender,
			},
			metadata: {
				repo,
				checkName: checkRun?.name,
				conclusion: checkRun?.conclusion,
				status: checkRun?.status,
			},
		});

		return {
			success: true,
			data: { event: "check_run", subType, repo, name: checkRun?.name },
		};
	}

	// -----------------------------------------------------------------------
	// Workflow Run
	// -----------------------------------------------------------------------

	private async handleWorkflowRun(
		payload: GitHubWorkflowRunPayload,
		bus: HandlerContext["bus"],
		logger: HandlerContext["logger"],
	): Promise<HandlerResult> {
		const action = payload.action;
		const run = payload.workflow_run;
		const repo = payload.repository?.full_name ?? "unknown";

		let subType: string;
		if (action === "completed") {
			subType = "workflow.completed";
		} else {
			subType = `workflow.${action}`;
		}

		logger.info(`Workflow "${run?.name}" ${subType} on ${repo}`);

		await bus.emit({
			source: "github",
			type: subType,
			payload: {
				action,
				workflowRun: run,
				repository: payload.repository,
				sender: payload.sender,
			},
			metadata: {
				repo,
				workflowName: run?.name,
				conclusion: run?.conclusion,
				branch: run?.head_branch,
			},
		});

		return {
			success: true,
			data: { event: "workflow_run", subType, repo, name: run?.name },
		};
	}
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/**
 * Create a GitHub webhook event handler.
 *
 * @example
 * ```ts
 * import { createGitHubHandler } from "@agentbus/handler-github";
 *
 * const handler = createGitHubHandler({
 *   events: ["push", "pull_request"],
 * });
 *
 * bus.register(handler);
 * ```
 */
export function createGitHubHandler(config: GitHubHandlerConfig = {}): GitHubHandler {
	return new GitHubHandler(config);
}
