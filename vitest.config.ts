import { defineConfig } from "vitest/config";

// Unit tests do not need the TanStack Start plugin that vite.config.ts loads.
export default defineConfig({
	resolve: { tsconfigPaths: true },
	test: {
		include: ["src/**/*.test.{ts,tsx}"],
		benchmark: { include: ["src/**/*.bench.ts"] },
	},
});
