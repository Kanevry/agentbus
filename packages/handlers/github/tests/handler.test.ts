import type { Event, HandlerContext } from "agentbus";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createGitHubHandler, GitHubHandler } from "../src/handler";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeContext(overrides: Partial<Event> = {}): HandlerContext & {
	emitted: Array<Omit<Event, "id" | "timestamp">>;
} {
	const emitted: Array<Omit<Event, "id" | "timestamp">> = [];

	return {
		event: {
			id: "evt-001",
			source: "github",
			type: overrides.type ?? "push",
			payload: overrides.payload ?? {},
			timestamp: new Date(),
			metadata: overrides.metadata ?? {},
		},
		bus: {
			emit: vi.fn(async (event) => {
				emitted.push(event);
			}),
		},
		logger: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
		},
		emitted,
	};
}

// ---------------------------------------------------------------------------
// Push events
// ---------------------------------------------------------------------------

describe("GitHubHandler — push events", () => {
	it("should emit a github:push sub-event", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "push",
			payload: {
				ref: "refs/heads/main",
				before: "aaa",
				after: "bbb",
				created: false,
				deleted: false,
				forced: false,
				compare: "https://github.com/org/repo/compare/aaa...bbb",
				commits: [
					{
						id: "bbb",
						message: "feat: add feature",
						timestamp: "2026-02-09T12:00:00Z",
						url: "https://github.com/org/repo/commit/bbb",
						author: { name: "Dev", email: "dev@test.com", username: "dev" },
						added: ["new-file.ts"],
						removed: [],
						modified: ["existing.ts"],
					},
				],
				head_commit: {
					id: "bbb",
					message: "feat: add feature",
					timestamp: "2026-02-09T12:00:00Z",
					url: "https://github.com/org/repo/commit/bbb",
					author: { name: "Dev", email: "dev@test.com", username: "dev" },
					added: ["new-file.ts"],
					removed: [],
					modified: ["existing.ts"],
				},
				repository: {
					id: 1,
					name: "repo",
					full_name: "org/repo",
					owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
					html_url: "https://github.com/org/repo",
					default_branch: "main",
					private: false,
				},
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
				pusher: { name: "dev", email: "dev@test.com" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toEqual({
			event: "push",
			repo: "org/repo",
			branch: "main",
			commitCount: 1,
		});

		expect(ctx.emitted).toHaveLength(1);
		expect(ctx.emitted[0].source).toBe("github");
		expect(ctx.emitted[0].type).toBe("push");
		expect(ctx.emitted[0].payload).toHaveProperty("branch", "main");
		expect(ctx.emitted[0].payload).toHaveProperty("ref", "refs/heads/main");
		expect(ctx.emitted[0].metadata).toEqual({
			repo: "org/repo",
			branch: "main",
			commitCount: 1,
		});
	});
});

// ---------------------------------------------------------------------------
// Pull request events
// ---------------------------------------------------------------------------

describe("GitHubHandler — pull_request events", () => {
	const basePR = {
		id: 10,
		number: 42,
		title: "Add new feature",
		body: "Description",
		state: "open",
		html_url: "https://github.com/org/repo/pull/42",
		user: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
		head: {
			ref: "feature/branch",
			sha: "abc123",
			repo: {
				id: 1,
				name: "repo",
				full_name: "org/repo",
				owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
				html_url: "https://github.com/org/repo",
				default_branch: "main",
				private: false,
			},
		},
		base: {
			ref: "main",
			sha: "def456",
			repo: {
				id: 1,
				name: "repo",
				full_name: "org/repo",
				owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
				html_url: "https://github.com/org/repo",
				default_branch: "main",
				private: false,
			},
		},
		merged: false,
		merged_by: null,
		draft: false,
		labels: [],
	};

	const baseRepo = {
		id: 1,
		name: "repo",
		full_name: "org/repo",
		owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
		html_url: "https://github.com/org/repo",
		default_branch: "main",
		private: false,
	};

	it("should emit github:pr.opened for opened PRs", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "pull_request",
			payload: {
				action: "opened",
				number: 42,
				pull_request: basePR,
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ event: "pull_request", subType: "pr.opened" });
		expect(ctx.emitted[0].type).toBe("pr.opened");
	});

	it("should emit github:pr.closed for closed PRs (not merged)", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "pull_request",
			payload: {
				action: "closed",
				number: 42,
				pull_request: { ...basePR, state: "closed", merged: false },
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ subType: "pr.closed" });
		expect(ctx.emitted[0].type).toBe("pr.closed");
	});

	it("should emit github:pr.merged for merged PRs", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "pull_request",
			payload: {
				action: "closed",
				number: 42,
				pull_request: {
					...basePR,
					state: "closed",
					merged: true,
					merged_by: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
				},
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ subType: "pr.merged" });
		expect(ctx.emitted[0].type).toBe("pr.merged");
		expect(ctx.emitted[0].metadata).toMatchObject({ merged: true });
	});

	it("should emit github:pr.synchronize for synchronize action", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "pull_request",
			payload: {
				action: "synchronize",
				number: 42,
				pull_request: basePR,
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted[0].type).toBe("pr.synchronize");
	});
});

// ---------------------------------------------------------------------------
// Issue events
// ---------------------------------------------------------------------------

describe("GitHubHandler — issue events", () => {
	const baseIssue = {
		id: 100,
		number: 7,
		title: "Bug report",
		body: "Something is broken",
		state: "open",
		html_url: "https://github.com/org/repo/issues/7",
		user: { login: "reporter", id: 3, avatar_url: "", html_url: "", type: "User" },
		labels: [{ id: 1, name: "bug", color: "d73a4a" }],
		assignees: [],
	};

	const baseRepo = {
		id: 1,
		name: "repo",
		full_name: "org/repo",
		owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
		html_url: "https://github.com/org/repo",
		default_branch: "main",
		private: false,
	};

	it("should emit github:issue.opened for opened issues", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "issues",
			payload: {
				action: "opened",
				issue: baseIssue,
				repository: baseRepo,
				sender: { login: "reporter", id: 3, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ event: "issues", subType: "issue.opened" });
		expect(ctx.emitted[0].type).toBe("issue.opened");
		expect(ctx.emitted[0].metadata).toMatchObject({
			repo: "org/repo",
			issueNumber: 7,
			issueTitle: "Bug report",
			action: "opened",
		});
	});

	it("should emit github:issue.closed for closed issues", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "issues",
			payload: {
				action: "closed",
				issue: { ...baseIssue, state: "closed" },
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted[0].type).toBe("issue.closed");
	});

	it("should emit github:issue.labeled for labeled issues", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "issues",
			payload: {
				action: "labeled",
				issue: baseIssue,
				repository: baseRepo,
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted[0].type).toBe("issue.labeled");
	});
});

// ---------------------------------------------------------------------------
// Check run events
// ---------------------------------------------------------------------------

describe("GitHubHandler — check_run events", () => {
	const baseCheckRun = {
		id: 500,
		name: "CI / build",
		status: "completed",
		conclusion: "success",
		html_url: "https://github.com/org/repo/runs/500",
		head_sha: "abc123",
		started_at: "2026-02-09T12:00:00Z",
		completed_at: "2026-02-09T12:05:00Z",
	};

	const baseRepo = {
		id: 1,
		name: "repo",
		full_name: "org/repo",
		owner: { login: "org", id: 1, avatar_url: "", html_url: "", type: "Organization" },
		html_url: "https://github.com/org/repo",
		default_branch: "main",
		private: false,
	};

	it("should emit github:check.completed for successful check runs", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "check_run",
			payload: {
				action: "completed",
				check_run: baseCheckRun,
				repository: baseRepo,
				sender: { login: "github-actions", id: 99, avatar_url: "", html_url: "", type: "Bot" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ subType: "check.completed" });
		expect(ctx.emitted[0].type).toBe("check.completed");
	});

	it("should emit github:check.failed for failed check runs", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "check_run",
			payload: {
				action: "completed",
				check_run: { ...baseCheckRun, conclusion: "failure" },
				repository: baseRepo,
				sender: { login: "github-actions", id: 99, avatar_url: "", html_url: "", type: "Bot" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ subType: "check.failed" });
		expect(ctx.emitted[0].type).toBe("check.failed");
	});

	it("should emit github:check.created for created check runs", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "check_run",
			payload: {
				action: "created",
				check_run: { ...baseCheckRun, status: "queued", conclusion: null },
				repository: baseRepo,
				sender: { login: "github-actions", id: 99, avatar_url: "", html_url: "", type: "Bot" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted[0].type).toBe("check.created");
	});
});

// ---------------------------------------------------------------------------
// Workflow run events
// ---------------------------------------------------------------------------

describe("GitHubHandler — workflow_run events", () => {
	it("should emit github:workflow.completed", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "workflow_run",
			payload: {
				action: "completed",
				workflow_run: {
					id: 1000,
					name: "CI Pipeline",
					head_branch: "main",
					head_sha: "abc123",
					status: "completed",
					conclusion: "success",
					html_url: "https://github.com/org/repo/actions/runs/1000",
					workflow_id: 50,
					run_number: 42,
					run_attempt: 1,
					event: "push",
					created_at: "2026-02-09T12:00:00Z",
					updated_at: "2026-02-09T12:10:00Z",
				},
				repository: {
					id: 1,
					name: "repo",
					full_name: "org/repo",
					owner: {
						login: "org",
						id: 1,
						avatar_url: "",
						html_url: "",
						type: "Organization",
					},
					html_url: "https://github.com/org/repo",
					default_branch: "main",
					private: false,
				},
				sender: { login: "github-actions", id: 99, avatar_url: "", html_url: "", type: "Bot" },
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ event: "workflow_run", subType: "workflow.completed" });
		expect(ctx.emitted[0].type).toBe("workflow.completed");
		expect(ctx.emitted[0].metadata).toMatchObject({
			repo: "org/repo",
			workflowName: "CI Pipeline",
			branch: "main",
		});
	});
});

// ---------------------------------------------------------------------------
// Unknown / unhandled events
// ---------------------------------------------------------------------------

describe("GitHubHandler — unknown events", () => {
	it("should handle unknown event types gracefully", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "deployment_status",
			payload: { action: "created" },
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toEqual({ event: "deployment_status", action: "passthrough" });
		expect(ctx.emitted).toHaveLength(0);
		expect(ctx.logger.warn).toHaveBeenCalledWith("Unhandled GitHub event type: deployment_status");
	});
});

// ---------------------------------------------------------------------------
// Event filtering
// ---------------------------------------------------------------------------

describe("GitHubHandler — event filtering", () => {
	it("should skip events not in the configured events list", async () => {
		const handler = new GitHubHandler({ events: ["push", "pull_request"] });
		const ctx = makeContext({
			type: "issues",
			payload: { action: "opened" },
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toEqual({ skipped: true, event: "issues" });
		expect(ctx.emitted).toHaveLength(0);
	});

	it("should process events that are in the configured events list", async () => {
		const handler = new GitHubHandler({ events: ["push"] });
		const ctx = makeContext({
			type: "push",
			payload: {
				ref: "refs/heads/main",
				before: "aaa",
				after: "bbb",
				commits: [],
				head_commit: null,
				repository: {
					id: 1,
					name: "repo",
					full_name: "org/repo",
					owner: {
						login: "org",
						id: 1,
						avatar_url: "",
						html_url: "",
						type: "Organization",
					},
					html_url: "https://github.com/org/repo",
					default_branch: "main",
					private: false,
				},
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
				pusher: { name: "dev", email: "dev@test.com" },
				created: false,
				deleted: false,
				forced: false,
				compare: "",
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ event: "push" });
		expect(ctx.emitted).toHaveLength(1);
	});

	it("should handle all events when no filter is configured", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "push",
			payload: {
				ref: "refs/heads/main",
				before: "aaa",
				after: "bbb",
				commits: [],
				head_commit: null,
				repository: {
					id: 1,
					name: "repo",
					full_name: "org/repo",
					owner: {
						login: "org",
						id: 1,
						avatar_url: "",
						html_url: "",
						type: "Organization",
					},
					html_url: "https://github.com/org/repo",
					default_branch: "main",
					private: false,
				},
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
				pusher: { name: "dev", email: "dev@test.com" },
				created: false,
				deleted: false,
				forced: false,
				compare: "",
			},
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(ctx.emitted).toHaveLength(1);
	});
});

// ---------------------------------------------------------------------------
// Factory function
// ---------------------------------------------------------------------------

describe("createGitHubHandler", () => {
	it("should return a GitHubHandler instance", () => {
		const handler = createGitHubHandler();

		expect(handler).toBeInstanceOf(GitHubHandler);
		expect(handler.name).toBe("github");
		expect(handler.pattern).toBe("github:**");
	});

	it("should accept configuration", () => {
		const handler = createGitHubHandler({
			webhookSecret: "secret-123",
			events: ["push"],
		});

		expect(handler).toBeInstanceOf(GitHubHandler);
	});
});

// ---------------------------------------------------------------------------
// Metadata override for githubEvent
// ---------------------------------------------------------------------------

describe("GitHubHandler — metadata.githubEvent override", () => {
	it("should use metadata.githubEvent when present", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "webhook",
			payload: {
				ref: "refs/heads/develop",
				before: "aaa",
				after: "bbb",
				commits: [],
				head_commit: null,
				repository: {
					id: 1,
					name: "repo",
					full_name: "org/repo",
					owner: {
						login: "org",
						id: 1,
						avatar_url: "",
						html_url: "",
						type: "Organization",
					},
					html_url: "https://github.com/org/repo",
					default_branch: "main",
					private: false,
				},
				sender: { login: "dev", id: 2, avatar_url: "", html_url: "", type: "User" },
				pusher: { name: "dev", email: "dev@test.com" },
				created: false,
				deleted: false,
				forced: false,
				compare: "",
			},
			metadata: { githubEvent: "push" },
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ event: "push" });
	});
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

describe("GitHubHandler — error handling", () => {
	it("should catch errors and return retryable failure", async () => {
		const handler = new GitHubHandler();
		const ctx = makeContext({
			type: "push",
			payload: {
				ref: "refs/heads/main",
				commits: [],
				repository: { full_name: "org/repo" },
			},
		});

		// Force bus.emit to throw
		ctx.bus.emit = vi.fn(async () => {
			throw new Error("Bus connection lost");
		});

		const result = await handler.handle(ctx);

		expect(result.success).toBe(false);
		expect(result.error).toBe("Bus connection lost");
		expect(result.retryable).toBe(true);
	});
});
