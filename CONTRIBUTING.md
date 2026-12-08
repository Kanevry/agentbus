# Contributing to AgentBus

Thank you for your interest in contributing to AgentBus! This guide will help you get started.

## Development setup

1. Fork and clone the repository:
   ```bash
   git clone https://github.com/your-username/agentbus.git
   cd agentbus
   ```
2. Use Node.js 20 or newer and pnpm 10.28.0. The repository pins pnpm through `packageManager`.
3. Install dependencies:
   ```bash
   pnpm install
   ```
4. Build all packages:
   ```bash
   pnpm run build
   ```
5. Run tests:
   ```bash
   pnpm run test
   ```

## Development workflow

1. Create a branch from `main`:
   ```bash
   git checkout -b feature/my-feature
   ```
2. Make your changes and add focused tests. Keep runtime dependencies to a minimum; justify new dependencies in the PR.
3. Run the required checks:
   ```bash
   pnpm run lint
   pnpm run typecheck
   pnpm run test
   pnpm run build
   ```
4. Add a changeset for publishable package changes:
   ```bash
   pnpm changeset
   ```
   Choose the package that changed and use `patch`, `minor`, or `major` according to compatibility impact. Documentation-only changes do not need a changeset.
5. Commit using [Conventional Commits](https://www.conventionalcommits.org/):
   ```bash
   git commit -m "feat: add new queue adapter"
   ```
6. Push your branch and create a pull request.

## Project structure

```text
packages/
  core/     - Main agentbus package
  cli/      - create-agentbus CLI
  pro/      - Pro features (commercial)
  handlers/ - Webhook integrations
examples/   - Runnable example projects
docs/       - Guides and reference material
```

## Creating a handler package

1. Add a package under `packages/handlers/<name>` with `src`, tests, `package.json`, `tsconfig.json`, and `tsup.config.ts`.
2. Use a scoped package name such as `@agentbus/handler-<name>` and depend on `agentbus` as a peer dependency.
3. Export a factory that returns an `EventHandler`; keep provider-specific parsing and verification inside the package.
4. Test successful handling, malformed input, and provider verification failures.
5. Add a README with installation, configuration, event mapping, and security notes. Avoid runtime dependencies unless essential.

For a minimal runnable example, see [examples/custom-handler](examples/custom-handler).

```typescript
import type { EventHandler } from "agentbus";

export const myHandler: EventHandler = {
	name: "my-handler",
	pattern: "github:issues.*",
	handle: async (ctx) => {
		ctx.logger.info(`Processing ${ctx.event.type}`);
		return { success: true };
	},
};
```

## Code style and testing

We use [Biome](https://biomejs.dev/) for linting and formatting and TypeScript strict mode for type safety. Run `pnpm run lint` and `pnpm run typecheck` before submitting. Prefer Node.js built-ins and existing workspace utilities over adding runtime dependencies.

We use [Vitest](https://vitest.dev/) for tests. Add focused tests for new behavior.

## Pull requests

Use the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). A PR should describe the behavior change, link related issues, include focused tests, and note configuration or documentation updates. Keep unrelated work in separate PRs.

## Issues

Use the [bug report](.github/ISSUE_TEMPLATE/bug_report.yml), [feature request](.github/ISSUE_TEMPLATE/feature_request.yml), or [handler request](.github/ISSUE_TEMPLATE/handler_request.yml) template. Include reproduction steps and environment details for bugs; never include credentials or secrets.

## Releases

Releases are managed with Changesets. Maintainers review the generated version and changelog, then publish through the repository release workflow. Contributors should add changesets for publishable package changes; do not manually edit package versions.

## Questions?

Open a [Discussion](https://github.com/agentbus/agentbus/discussions) if you have questions.
