import { describe, expectTypeOf, it } from "vitest";
import { createCommand } from "./bus";
import type { Node, TestActions } from "./test-actions";
import type { ActionPath, HandlerContext } from "./types";

// Compile-time assertions: `pnpm typecheck` is what verifies this file.
describe("types", () => {
	const { handle, dispatch, actions } = createCommand<TestActions>();

	it("derives the paths of the action surface", () => {
		expectTypeOf<ActionPath<TestActions>>().toEqualTypeOf<
			| "counter.increment"
			| "counter.decrement"
			| "counter.reset"
			| "pipeline.nodes.add"
			| "pipeline.nodes.count"
			| "search.run"
			| "form.save"
			| "form.reset"
			| "color.change"
			| "color.clear"
			| "layer.move"
			| "ping"
		>();
	});

	it("types handlers from the action", () => {
		handle(
			"pipeline.nodes.add",
			async (node, context) => {
				expectTypeOf(node).toEqualTypeOf<Node>();
				expectTypeOf(context).toEqualTypeOf<HandlerContext>();
			},
			{ instanceId: "pipeline-1", meta: { label: "Main pipeline" } },
		);

		handle(
			"pipeline.nodes.add",
			// @ts-expect-error number is not assignable to Node
			async (_id: number) => {},
			{ instanceId: "pipeline-1" },
		);

		// @ts-expect-error instanceId is required for scoped commands
		handle("pipeline.nodes.add", async () => {});

		// @ts-expect-error unknown command
		handle("pipeline.nodes.remove", async () => {});

		// @ts-expect-error the handler must return the action result
		handle("search.run", async () => 1);

		handle("counter.increment", async () => {});
		handle("counter.increment", () => {}, {
			concurrency: "latest",
			debounce: 10,
		});
	});

	it("requires sync: true exactly on sync actions", () => {
		handle("color.change", (color) => color, { sync: true });
		handle("layer.move", (delta) => delta, { sync: true, instanceId: "a" });

		// @ts-expect-error sync actions must be registered with sync: true
		handle("color.change", (color) => color);

		// @ts-expect-error a sync handler cannot be async
		handle("color.change", async (color) => color, { sync: true });

		// @ts-expect-error async actions cannot be registered as sync
		handle("counter.increment", () => {}, { sync: true });

		// @ts-expect-error policies do not apply to sync actions
		handle("color.clear", () => {}, { sync: true, concurrency: "drop" });

		// @ts-expect-error rate options do not apply to sync actions
		handle("color.change", (color) => color, { sync: true, throttle: "frame" });

		// @ts-expect-error lanes do not apply to sync actions
		handle("color.change", (color) => color, { sync: true, lane: "x" });
	});

	it("types dispatch like the action itself", () => {
		expectTypeOf(actions.counter.increment()).toEqualTypeOf<Promise<void>>();
		expectTypeOf(dispatch("counter.increment")).toEqualTypeOf<Promise<void>>();
		expectTypeOf(dispatch("search.run", "a")).toEqualTypeOf<
			Promise<string[]>
		>();
		expectTypeOf(actions.color.change("#fff")).toEqualTypeOf<
			string | undefined
		>();
		expectTypeOf(dispatch("layer.move", 1, { instanceId: "a" })).toEqualTypeOf<
			number | undefined
		>();

		expectTypeOf(
			actions.pipeline.nodes.add(
				{ id: "n1", label: "Filter" },
				{ instanceId: "pipeline-1" },
			),
		).toEqualTypeOf<Promise<void>>();

		// @ts-expect-error instanceId is required for scoped commands
		actions.pipeline.nodes.add({ id: "n1", label: "Filter" });

		// @ts-expect-error instanceId is required for scoped commands
		dispatch("pipeline.nodes.add", { id: "n1", label: "Filter" });

		// @ts-expect-error the payload is required
		dispatch("search.run");

		// @ts-expect-error wrong payload type
		actions.search.run(1);

		// @ts-expect-error sync actions take no dispatch options
		actions.color.change("#fff", { concurrency: "latest" });

		actions.search.run("a", { concurrency: "latest", transition: ["search"] });
	});

	it("types lanes from the payload", () => {
		handle("form.save", async (form) => form.value, {
			lane: (form) => {
				expectTypeOf(form).toEqualTypeOf<{ id: string; value: string }>();
				return form.id;
			},
		});
	});
});
