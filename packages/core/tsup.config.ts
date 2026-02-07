import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/index.ts", "src/queue/memory.ts", "src/store/sqlite.ts"],
	format: ["cjs", "esm"],
	dts: true,
	splitting: true,
	sourcemap: true,
	clean: true,
	treeshake: true,
});
