import type { Event, HandlerContext } from "agentbus";
import { describe, expect, it, vi } from "vitest";
import { createVercelHandler } from "../src/handler";

function createMockContext(
	overrides: Partial<Event> = {},
): HandlerContext & {
	emitted: Array<{ source: string; type: string; payload: Record<string, unknown> }>;
} {
	const emitted: Array<{ source: string; type: string; payload: Record<string, unknown> }> = [];

	return {
		event: {
			id: "evt-1",
			source: "vercel-webhook",
			type: "vercel:deployment.succeeded",
			payload: {},
			timestamp: new Date(),
			...overrides,
		},
		bus: {
			emit: vi.fn(async (event) => {
				emitted.push(event as { source: string; type: string; payload: Record<string, unknown> });
			}),
		},
		logger: {
			info: vi.fn(),
			error: vi.fn(),
			warn: vi.fn(),
		},
		emitted,
	};
}

function makeDeploymentPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "dpl_abc123",
		name: "my-app",
		url: "my-app-abc123.vercel.app",
		state: "READY",
		target: "production",
		meta: {
			githubCommitRef: "main",
			githubCommitMessage: "feat: add login page",
			githubCommitOrg: "acme",
			githubCommitRepo: "my-app",
		},
		...overrides,
	};
}

describe("VercelHandler", () => {
	describe("deployment.succeeded", () => {
		it("should emit vercel:deploy.succeeded with deployment data", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload(),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(result.data).toMatchObject({
				emitted: "vercel:deploy.succeeded",
				project: "my-app",
				deploymentId: "dpl_abc123",
				url: "my-app-abc123.vercel.app",
			});

			expect(ctx.emitted).toHaveLength(1);
			expect(ctx.emitted[0].type).toBe("vercel:deploy.succeeded");
			expect(ctx.emitted[0].source).toBe("vercel-handler");
			expect(ctx.emitted[0].payload).toMatchObject({
				deploymentId: "dpl_abc123",
				project: "my-app",
				url: "my-app-abc123.vercel.app",
				target: "production",
				gitRef: "main",
				gitCommitMessage: "feat: add login page",
				gitOrg: "acme",
				gitRepo: "my-app",
			});
		});

		it("should handle deployment.ready as succeeded", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.ready",
				payload: makeDeploymentPayload(),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].type).toBe("vercel:deploy.succeeded");
		});
	});

	describe("deployment.error", () => {
		it("should emit vercel:deploy.failed with error details", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.error",
				payload: makeDeploymentPayload({
					state: "ERROR",
					error: { code: "BUILD_FAILED", message: "Build command failed" },
				}),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(result.data).toMatchObject({
				emitted: "vercel:deploy.failed",
				project: "my-app",
			});

			expect(ctx.emitted).toHaveLength(1);
			expect(ctx.emitted[0].type).toBe("vercel:deploy.failed");
			expect(ctx.emitted[0].payload).toMatchObject({
				state: "ERROR",
				error: { code: "BUILD_FAILED", message: "Build command failed" },
			});
		});
	});

	describe("deployment.created", () => {
		it("should emit vercel:deploy.started", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.created",
				payload: makeDeploymentPayload({ state: "BUILDING" }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].type).toBe("vercel:deploy.started");
		});
	});

	describe("deployment.canceled", () => {
		it("should emit vercel:deploy.canceled", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.canceled",
				payload: makeDeploymentPayload({ state: "CANCELED" }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].type).toBe("vercel:deploy.canceled");
		});
	});

	describe("project filtering", () => {
		it("should skip events for projects not in the filter", async () => {
			const handler = createVercelHandler({
				projectFilter: ["allowed-app"],
			});
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({ name: "other-app" }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(result.data).toMatchObject({
				skipped: true,
				reason: "project_filtered",
				project: "other-app",
			});
			expect(ctx.emitted).toHaveLength(0);
		});

		it("should process events for projects in the filter", async () => {
			const handler = createVercelHandler({
				projectFilter: ["my-app", "other-app"],
			});
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({ name: "my-app" }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted).toHaveLength(1);
		});

		it("should process all projects when no filter is set", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({ name: "any-project" }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted).toHaveLength(1);
		});
	});

	describe("git commit info extraction", () => {
		it("should extract all git metadata from deployment", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({
					meta: {
						githubCommitRef: "feature/auth",
						githubCommitMessage: "fix: resolve login redirect loop",
						githubCommitOrg: "my-org",
						githubCommitRepo: "my-app",
					},
				}),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].payload).toMatchObject({
				gitRef: "feature/auth",
				gitCommitMessage: "fix: resolve login redirect loop",
				gitOrg: "my-org",
				gitRepo: "my-app",
			});
			expect(ctx.emitted[0].metadata).toMatchObject({
				gitRef: "feature/auth",
			});
		});

		it("should handle missing git metadata gracefully", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({ meta: {} }),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].payload).toMatchObject({
				gitRef: undefined,
				gitCommitMessage: undefined,
			});
		});

		it("should fall back to githubOrg/githubRepo when commit-level fields are missing", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: makeDeploymentPayload({
					meta: {
						githubOrg: "fallback-org",
						githubRepo: "fallback-repo",
						githubCommitRef: "main",
					},
				}),
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted[0].payload).toMatchObject({
				gitOrg: "fallback-org",
				gitRepo: "fallback-repo",
			});
		});
	});

	describe("nested payload (Vercel wraps in .payload)", () => {
		it("should handle Vercel nested payload structure", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: {
					payload: makeDeploymentPayload(),
				},
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(result.data).toMatchObject({
				emitted: "vercel:deploy.succeeded",
				project: "my-app",
			});
		});
	});

	describe("domain events", () => {
		it("should emit vercel:domain.created", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:domain.created",
				payload: {
					domain: "example.com",
					verified: true,
					projectId: "prj_123",
				},
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(ctx.emitted).toHaveLength(1);
			expect(ctx.emitted[0].type).toBe("vercel:domain.created");
			expect(ctx.emitted[0].payload).toMatchObject({
				domain: "example.com",
				verified: true,
			});
		});
	});

	describe("unknown events", () => {
		it("should skip unknown event types gracefully", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:project.deleted",
				payload: {},
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(true);
			expect(result.data).toMatchObject({
				skipped: true,
				reason: "unknown_event_type",
			});
			expect(ctx.emitted).toHaveLength(0);
		});
	});

	describe("invalid payloads", () => {
		it("should fail when deployment payload is missing required fields", async () => {
			const handler = createVercelHandler();
			const ctx = createMockContext({
				type: "vercel:deployment.succeeded",
				payload: { url: "something.vercel.app" }, // missing id and name
			});

			const result = await handler.handle(ctx);

			expect(result.success).toBe(false);
			expect(result.error).toContain("Invalid deployment payload");
			expect(result.retryable).toBe(false);
		});
	});

	describe("handler metadata", () => {
		it("should have correct name and pattern", () => {
			const handler = createVercelHandler();

			expect(handler.name).toBe("vercel-handler");
			expect(handler.pattern).toBe("vercel:**");
		});
	});
});
