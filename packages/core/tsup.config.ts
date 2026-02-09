import { defineConfig } from "tsup";

export default defineConfig({
	entry: [
		"src/index.ts",
		"src/queue/bullmq.ts",
		"src/queue/memory.ts",
		"src/store/postgresql.ts",
		"src/store/sqlite.ts",
	],
	format: ["cjs", "esm"],
	dts: true,
	splitting: true,
	sourcemap: true,
	clean: true,
	treeshake: true,
});
