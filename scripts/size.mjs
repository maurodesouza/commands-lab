// Reports the minified + gzip size of the publishable parts of the Command Bus
// and fails when one is over its budget. Uses only tooling already installed.
import { existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { build } from "vite";

const targets = [
	{ name: "core", entry: "src/lib/command/v3/core/index.ts", budget: 3100 },
	{
		name: "react",
		entry: "src/lib/command/v3/react/index.ts",
		budget: 600,
		external: ["react", /\/core(\/|$)/],
	},
];

let failed = false;

for (const { name, entry, budget, external = [] } of targets) {
	if (!existsSync(entry)) continue;

	const result = await build({
		configFile: false,
		logLevel: "silent",
		build: {
			write: false,
			minify: true,
			lib: { entry, formats: ["es"], fileName: name },
			// Vite keeps whitespace in ES library builds; ask the bundler to drop it.
			rollupOptions: { external, output: { minify: true } },
		},
	});

	const [{ output }] = Array.isArray(result) ? result : [result];
	const code = output[0].code;
	const gzip = gzipSync(code).length;
	const ok = gzip <= budget;
	failed ||= !ok;

	console.log(
		`${name.padEnd(6)} ${String(code.length).padStart(6)} B min  ${String(gzip).padStart(5)} B gzip  (budget ${budget} B) ${ok ? "ok" : "OVER"}`,
	);
}

if (failed) process.exit(1);
