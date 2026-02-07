import { describe, expect, it } from "vitest";
import { Router } from "../src/router";
import type { Event } from "../src/types";

function makeEvent(source: string, type: string): Event {
	return {
		id: crypto.randomUUID(),
		source,
		type,
		payload: {},
		timestamp: new Date(),
	};
}

describe("Router", () => {
	it("should match exact patterns", () => {
		const router = new Router([{ pattern: "github:issues.opened", handler: "issue-handler" }]);

		const matches = router.match(makeEvent("github", "issues.opened"));
		expect(matches).toEqual(["issue-handler"]);
	});

	it("should match wildcard patterns", () => {
		const router = new Router([{ pattern: "github:*", handler: "github-handler" }]);

		const matches = router.match(makeEvent("github", "issues.opened"));
		expect(matches).toEqual(["github-handler"]);
	});

	it("should match double wildcard patterns", () => {
		const router = new Router([{ pattern: "**", handler: "catch-all" }]);

		const matches = router.match(makeEvent("github", "issues.opened"));
		expect(matches).toEqual(["catch-all"]);
	});

	it("should return multiple matching handlers", () => {
		const router = new Router([
			{ pattern: "github:*", handler: "github-handler" },
			{ pattern: "**", handler: "catch-all" },
		]);

		const matches = router.match(makeEvent("github", "push"));
		expect(matches).toHaveLength(2);
		expect(matches).toContain("github-handler");
		expect(matches).toContain("catch-all");
	});

	it("should return empty for non-matching events", () => {
		const router = new Router([{ pattern: "github:*", handler: "github-handler" }]);

		const matches = router.match(makeEvent("stripe", "payment.completed"));
		expect(matches).toEqual([]);
	});

	it("should add and remove routes", () => {
		const router = new Router();
		router.addRoute({ pattern: "test:*", handler: "test-handler" });
		expect(router.getRoutes()).toHaveLength(1);

		router.removeRoute("test:*");
		expect(router.getRoutes()).toHaveLength(0);
	});

	it("should respect priority ordering", () => {
		const router = new Router([
			{ pattern: "**", handler: "low", priority: 0 },
			{ pattern: "**", handler: "high", priority: 10 },
		]);

		const matches = router.match(makeEvent("test", "event"));
		expect(matches[0]).toBe("high");
		expect(matches[1]).toBe("low");
	});
});
