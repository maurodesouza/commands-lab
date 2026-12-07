import { describe, expect, it } from "vitest";
import { actionsV2 } from "#/lib/command/v2";
import { createCommand } from "./bus";
import { isAborted } from "./errors";
import type { AsyncAction, ScopedAsyncAction, SyncAction } from "./types";

// Keeps the README samples honest: they must compile and behave as documented.
type Node = { id: string; label: string };
type Todo = { id: string; title: string };

interface Actions {
	counter: { increment: AsyncAction };
	search: { run: AsyncAction<string, string[]> };
	pipeline: { nodes: { add: ScopedAsyncAction<Node> } };
	color: { preview: SyncAction<string> };
	todo: { save: AsyncAction<Todo> };
	form: { save: AsyncAction; reset: AsyncAction };
}

describe("README samples", () => {
	it("registers and dispatches as documented", async () => {
		const command = createCommand<Actions>();
		const { actions } = command;
		let color = "";

		const dispose = command.handle("counter.increment", async () => {});
		command.handle("pipeline.nodes.add", () => {}, {
			instanceId: "pipeline-1",
			meta: { label: "Main pipeline" },
		});
		command.handle(
			"search.run",
			async (term, { signal }) => (signal.aborted ? [] : [term]),
			{ concurrency: "latest" },
		);
		command.handle(
			"color.preview",
			(next) => {
				color = next;
			},
			{ sync: true },
		);

		await actions.counter.increment();
		await actions.pipeline.nodes.add(
			{ id: "n1", label: "Filter" },
			{ instanceId: "pipeline-1" },
		);

		const results = await actions.search.run("command bus");
		expect(results).toEqual(["command bus"]);

		actions.color.preview("#ff0000");
		expect(color).toBe("#ff0000");

		expect(await command.dispatch("search.run", "command bus")).toEqual([
			"command bus",
		]);

		dispose();
	});

	it("supports the documented lanes and cancellation calls", async () => {
		const command = createCommand<Actions>();
		const { actions } = command;
		const never = () => new Promise<never>(() => {});
		const controller = new AbortController();

		command.handle("todo.save", never, {
			concurrency: "latest",
			lane: (todo) => todo.id,
		});
		command.handle("form.save", never, { concurrency: "queue", lane: "form" });
		command.handle("form.reset", never, { concurrency: "queue", lane: "form" });
		command.handle("search.run", never);
		command.handle("pipeline.nodes.add", never, { instanceId: "p1" });

		actions.todo.save({ id: "1", title: "a" });
		actions.form.save();
		actions.form.reset();
		actions.pipeline.nodes.add({ id: "n", label: "n" }, { instanceId: "p1" });
		actions.search.run("a", { signal: controller.signal, timeout: 5000 });

		let rendered = false;

		const search = (async () => {
			try {
				await actions.search.run("b");
				rendered = true;
			} catch (error) {
				if (!isAborted(error)) throw error;
				return error.reason;
			}
		})();

		expect(command.cancel("search.run")).toBe(2);
		expect(command.cancel("pipeline.nodes.add", { instanceId: "p1" })).toBe(1);
		expect(command.cancel(undefined, { lane: "form" })).toBe(2);
		expect(command.cancel()).toBe(1);

		expect(await search).toBe("cancelled");
		expect(rendered).toBe(false);
	});

	it("V2 audit: awaiting a V2 proxy node never settles, a V3 one does", async () => {
		const pending = Symbol("pending");
		const race = (value: unknown) =>
			Promise.race([
				Promise.resolve(value),
				new Promise((resolve) => setTimeout(resolve, 20, pending)),
			]);

		expect(await race(actionsV2.counter.increment)).toBe(pending);

		const { actions } = createCommand<Actions>();
		expect(await race(actions.counter.increment)).toBe(
			actions.counter.increment,
		);
	});
});
