import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateClaudeCodeFiles } from "../src/index";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
	const directory = mkdtempSync(join(tmpdir(), "agentbus-cli-"));
	temporaryDirectories.push(directory);
	return directory;
}

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

describe("generateClaudeCodeFiles", () => {
	it("creates the project guide, command skills, and memory templates", () => {
		const directory = createTemporaryDirectory();
		const paths = generateClaudeCodeFiles(directory);

		expect(paths).toHaveLength(8);
		const guidePath = join(directory, "CLAUDE.md");
		expect(existsSync(guidePath)).toBe(true);
		expect(readFileSync(guidePath, "utf8")).toContain("@.claude/memory/critical-learnings.md");
		expect(existsSync(join(directory, ".claude/commands/agentops-start.md"))).toBe(true);
		expect(existsSync(join(directory, ".claude/memory/server-info.md"))).toBe(true);
	});

	it("refuses to overwrite existing files unless force is enabled", () => {
		const directory = createTemporaryDirectory();
		generateClaudeCodeFiles(directory);
		const guidePath = join(directory, "CLAUDE.md");
		writeFileSync(guidePath, "keep my project notes");

		expect(() => generateClaudeCodeFiles(directory)).toThrow(/Use --force/);
		expect(readFileSync(guidePath, "utf8")).toBe("keep my project notes");

		generateClaudeCodeFiles(directory, true);
		expect(readFileSync(guidePath, "utf8")).toContain("# AgentBus project notes");
	});
});
