# create-agentbus

Generate Claude Code project context, command skills, and memory templates in the current directory:

```bash
npx create-agentbus --claude
```

The generator creates `CLAUDE.md`, four files under `.claude/commands/`, and three starter files under `.claude/memory/`. It refuses to overwrite existing files; use `--force` to replace the generated files. Review generated context and fill in project-specific details before using it. Never add credentials or secrets to these files.

Run `npx create-agentbus --help` for command options.
