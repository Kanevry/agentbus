import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const claudeFiles = {
	"CLAUDE.md": `# AgentBus project notes

## Project overview

AgentBus is a TypeScript event bus for receiving webhooks and routing events to handlers and agents.

## Architecture

- \`packages/core\` contains the event bus, routing, adapters, and webhook server.
- \`packages/handlers\` contains integrations.
- \`packages/cli\` contains the \`create-agentbus\` CLI.
- \`packages/pro\` contains commercial features.

## Quick commands

- Install dependencies: \`pnpm install\`
- Build packages: \`pnpm run build\`
- Run tests: \`pnpm run test\`
- Lint: \`pnpm run lint\`
- Type-check: \`pnpm run typecheck\`

## Project-specific context

Update this file with the agents, deployment environment, server details, scheduled jobs, and operational learnings for this project. Do not put credentials or secrets here.

## Project memory

@.claude/memory/critical-learnings.md
@.claude/memory/server-info.md
@.claude/memory/cron-jobs.md
`,
	".claude/commands/agentops-start.md": `Start the local AgentBus development environment.

1. Check the repository instructions and package scripts.
2. Run the documented development command (normally \`pnpm dev\`).
3. Report the command and any startup errors; do not hide failures.
`,
	".claude/commands/agentops-deploy.md": `Prepare an AgentBus deployment.

1. Inspect the repository's deployment configuration and current changes.
2. Summarize the target environment and exact deployment command.
3. Do not deploy, change infrastructure, or expose secrets without explicit user confirmation.
`,
	".claude/commands/agent-status.md": `Check the status of the configured AgentBus services.

Use the health endpoint and service definitions documented for this project. If the project has no configured health endpoint, report that rather than guessing a URL.
`,
	".claude/commands/agent-logs.md": `Inspect logs for the configured AgentBus services.

Use the commands and locations documented for this project. Redact secrets and report unavailable log sources rather than assuming a path.
`,
	".claude/memory/critical-learnings.md": `# Critical learnings

Add verified, project-specific operational and development learnings here. Never store credentials or personal data.
`,
	".claude/memory/server-info.md": `# Server information

Document non-secret server names, roles, and health-check locations. Do not add IP addresses or infrastructure details unless approved for this repository.
`,
	".claude/memory/cron-jobs.md": `# Scheduled jobs

Document each configured job, its owner, schedule, and purpose. Leave this file empty until the jobs are verified.
`,
} as const;

export function generateClaudeCodeFiles(cwd: string, force = false): string[] {
	const paths = Object.keys(claudeFiles).map((relativePath) => resolve(cwd, relativePath));
	const existing = paths.filter((path) => existsSync(path));

	if (existing.length > 0 && !force) {
		throw new Error(
			`Refusing to overwrite existing files:\n${existing.map((path) => `  ${path}`).join("\n")}\nUse --force to replace them.`,
		);
	}

	for (const [relativePath, contents] of Object.entries(claudeFiles)) {
		const path = resolve(cwd, relativePath);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, contents, force ? "utf8" : { encoding: "utf8", flag: "wx" });
	}

	return paths;
}

function printHelp(): void {
	console.log(`create-agentbus

Usage:
  create-agentbus --claude [--force]

Options:
  --claude  Generate CLAUDE.md, Claude Code commands, and memory templates
  --force   Replace generated files that already exist
  --help    Show this help
`);
}

function main(args: string[]): void {
	if (args.includes("--help") || args.length === 0) {
		printHelp();
		return;
	}

	if (!args.includes("--claude") || args.some((arg) => !["--claude", "--force"].includes(arg))) {
		throw new Error("Unsupported arguments. Run create-agentbus --help for usage.");
	}

	const paths = generateClaudeCodeFiles(process.cwd(), args.includes("--force"));
	console.log(`Generated ${paths.length} Claude Code files.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	try {
		main(process.argv.slice(2));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
