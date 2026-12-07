import { describe, expect, it, vi } from "vitest";
import { createCommand } from "./bus";
import { CommandAborted, isAborted } from "./errors";
import { deferred, flush, type TestActions } from "./test-actions";
import type { CommandEvent } from "./types";

const create = () => createCommand<TestActions>();

describe("factory", () => {
	it("shares nothing between two buses", async () => {
		const a = create();
		const b = create();
		const listener = vi.fn();

		a.handle("ping", () => "a");
		a.handle("pipeline.nodes.add", () => {}, { instanceId: "p1" });
		b.on(listener);

		expect(b.has("ping")).toBe(false);
		expect(b.instances.get("pipeline")).toEqual([]);

		const pending = deferred();
		a.handle("counter.increment", () => pending.promise);
		a.dispatch("counter.increment");

		expect(a.transitions.isExecuting(["counter.increment"])).toBe(true);
		expect(b.transitions.isExecuting(["counter.increment"])).toBe(false);
		expect(listener).not.toHaveBeenCalled();

		pending.resolve();
		await flush();
	});
});

describe("V2 parity", () => {
	it("dispatches unscoped commands through actions and dispatch", async () => {
		const { handle, actions, dispatch } = create();
		let counter = 0;

		handle("counter.increment", async () => {
			counter++;
		});

		await actions.counter.increment();
		await dispatch("counter.increment");

		expect(counter).toBe(2);
	});

	it("routes scoped commands by instanceId", async () => {
		const { handle, actions } = create();
		const added: string[] = [];

		handle(
			"pipeline.nodes.add",
			async (node) => void added.push(`1:${node.id}`),
			{
				instanceId: "pipeline-1",
				meta: { label: "Main pipeline" },
			},
		);
		handle(
			"pipeline.nodes.add",
			async (node) => void added.push(`2:${node.id}`),
			{
				instanceId: "pipeline-2",
			},
		);

		await actions.pipeline.nodes.add(
			{ id: "n1", label: "Filter" },
			{ instanceId: "pipeline-2" },
		);

		expect(added).toEqual(["2:n1"]);
	});

	it("returns the handler result, sync or async", async () => {
		const { handle, actions } = create();

		handle("ping", () => "pong");
		expect(await actions.ping()).toBe("pong");

		handle("search.run", async (term) => [term]);
		expect(await actions.search.run("a")).toEqual(["a"]);
	});

	it("gives handlers their context", async () => {
		const { handle, actions } = create();
		const seen: unknown[] = [];

		handle(
			"pipeline.nodes.count",
			(_payload, context) => {
				seen.push(context.command, context.instanceId, context.signal.aborted);
				return 1;
			},
			{ instanceId: "p1" },
		);

		await actions.pipeline.nodes.count(undefined, { instanceId: "p1" });

		expect(seen).toEqual(["pipeline.nodes.count", "p1", false]);
	});

	it("rejects with the handler error", async () => {
		const { handle, actions } = create();
		const error = new Error("boom");

		handle("ping", () => {
			throw error;
		});
		await expect(actions.ping()).rejects.toBe(error);

		handle("ping", async () => {
			throw error;
		});
		await expect(actions.ping()).rejects.toBe(error);
	});

	it("runs the handler in the caller's stack up to its first await", () => {
		const { handle, actions } = create();
		let ran = false;

		handle("counter.reset", async () => {
			ran = true;
		});
		actions.counter.reset();

		expect(ran).toBe(true);
	});
});

describe("sync actions", () => {
	it("returns the value synchronously without touching transitions", () => {
		const { handle, actions, transitions } = create();
		const listener = vi.fn();

		transitions.subscribe(["color.change"], listener);
		handle("color.change", (color) => color.toUpperCase(), { sync: true });

		expect(actions.color.change("#fff")).toBe("#FFF");
		expect(listener).not.toHaveBeenCalled();
		expect(transitions.isExecuting(["color.change"])).toBe(false);
	});

	it("propagates a throwing handler synchronously", () => {
		const { handle, actions } = create();

		handle(
			"color.clear",
			() => {
				throw new Error("boom");
			},
			{ sync: true },
		);

		expect(() => actions.color.clear()).toThrow("boom");
	});

	it("supports scoped sync actions", () => {
		const { handle, actions } = create();

		handle("layer.move", (delta) => delta + 1, { sync: true, instanceId: "a" });
		handle("layer.move", (delta) => delta + 10, {
			sync: true,
			instanceId: "b",
		});

		expect(actions.layer.move(1, { instanceId: "b" })).toBe(11);
	});

	it("returns undefined when no handler is registered", () => {
		const dispose = create().handle("color.clear", () => {}, { sync: true });
		dispose();

		const declared = createCommand<TestActions>({ sync: ["color.change"] });
		expect(declared.actions.color.change("#fff")).toBeUndefined();

		const learned = create();
		learned.handle("color.change", (color) => color, { sync: true })();
		expect(learned.actions.color.change("#fff")).toBeUndefined();
	});
});

describe("actions proxy", () => {
	it("creates each node once", () => {
		const { actions, handle } = create();

		handle("pipeline.nodes.count", () => 1, { instanceId: "p" });
		const before = actions.pipeline.nodes.count;
		actions.pipeline.nodes.count(undefined, { instanceId: "p" });

		expect(actions.pipeline.nodes.count).toBe(before);
		expect(actions.pipeline.nodes).toBe(actions.pipeline.nodes);
	});

	it("is not a thenable", async () => {
		const { actions } = create();

		expect(
			(actions.counter as unknown as { then: unknown }).then,
		).toBeUndefined();
		await expect(Promise.resolve(actions.counter)).resolves.toBe(
			actions.counter,
		);
	});
});

describe("registration", () => {
	it("replaces the previous handler and keeps its dispose harmless", async () => {
		const { handle, actions, on } = create();
		const events: string[] = [];
		on((event) => events.push(event.type));

		const disposeFirst = handle("ping", () => "first");
		handle("ping", () => "second");
		disposeFirst();

		expect(events).toContain("replaced");
		expect(await actions.ping()).toBe("second");
	});

	it("answers has() per instance", () => {
		const { handle, has } = create();

		const dispose = handle("pipeline.nodes.add", () => {}, {
			instanceId: "p1",
		});

		expect(has("pipeline.nodes.add", { instanceId: "p1" })).toBe(true);
		expect(has("pipeline.nodes.add", { instanceId: "p2" })).toBe(false);
		expect(has("pipeline.nodes.add")).toBe(false);

		dispose();
		expect(has("pipeline.nodes.add", { instanceId: "p1" })).toBe(false);
	});
});

describe("no handler", () => {
	it("rejects async dispatches with a handled CommandAborted", async () => {
		const { actions } = create();
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);

		actions.ping();
		await new Promise((resolve) => setTimeout(resolve, 10));
		process.off("unhandledRejection", unhandled);

		expect(unhandled).not.toHaveBeenCalled();

		const error = await actions.ping().catch((e: unknown) => e);
		expect(isAborted(error)).toBe(true);
		expect(error).toBeInstanceOf(CommandAborted);
		expect((error as CommandAborted).reason).toBe("unhandled");
		expect((error as CommandAborted).command).toBe("ping");
	});

	it("starts no transition", () => {
		const { actions, transitions } = create();

		actions.ping();

		expect(transitions.isExecuting(["ping"])).toBe(false);
	});
});

describe("events", () => {
	it("reports the lifecycle of async and sync commands", async () => {
		const { handle, actions, on } = create();
		const events: CommandEvent[] = [];

		handle("ping", () => "pong");
		handle("color.change", (color) => color, { sync: true });

		// Nothing is attached yet: these calls leave no trace.
		await actions.ping();
		actions.color.change("#000");

		const off = on((event) => events.push(event));

		await actions.ping();
		actions.color.change("#fff");
		actions.counter.reset();

		expect(events.map((event) => `${event.type}:${event.command}`)).toEqual([
			"start:ping",
			"success:ping",
			"start:color.change",
			"success:color.change",
			"unhandled:counter.reset",
		]);
		expect(events[1].result).toBe("pong");
		expect(events[3]).toMatchObject({ payload: "#fff", result: "#fff" });

		off();
		await actions.ping();
		expect(events).toHaveLength(5);
	});

	it("reports handler errors", async () => {
		const { handle, actions, on } = create();
		const events: CommandEvent[] = [];
		const error = new Error("boom");
		on((event) => events.push(event));

		handle("ping", async () => {
			throw error;
		});
		await actions.ping().catch(() => {});

		expect(events.at(-1)).toMatchObject({ type: "error", error });
	});
});

describe("transitions", () => {
	it("tracks the default key, scoped by instance", async () => {
		const { handle, actions, transitions } = create();
		const pending = deferred<number>();

		handle("pipeline.nodes.count", () => pending.promise, { instanceId: "p1" });
		const call = actions.pipeline.nodes.count(undefined, { instanceId: "p1" });

		expect(transitions.isExecuting(["pipeline.nodes.count", "p1"])).toBe(true);
		expect(transitions.isExecuting(["pipeline.nodes.count", "p2"])).toBe(false);

		pending.resolve(1);
		await call;

		expect(transitions.isExecuting(["pipeline.nodes.count", "p1"])).toBe(false);
	});

	it("notifies only the listeners of the key, on the edges", async () => {
		const { handle, actions, transitions } = create();
		const onA = vi.fn();
		const onB = vi.fn();
		const pending = [deferred(), deferred(), deferred()];
		let index = 0;

		transitions.subscribe(["a"], onA);
		transitions.subscribe(["b"], onB);
		handle("counter.increment", () => pending[index++].promise);

		const calls = pending.map(() =>
			actions.counter.increment(undefined, { transition: ["a"] }),
		);
		expect(onA).toHaveBeenCalledTimes(1);

		for (const item of pending) item.resolve();
		await Promise.all(calls);

		expect(onA).toHaveBeenCalledTimes(2);
		expect(onB).not.toHaveBeenCalled();
		expect(transitions.isExecuting(["a"])).toBe(false);
	});

	it("ends the transition when the handler fails", async () => {
		const { handle, actions, transitions } = create();

		handle("ping", async () => {
			throw new Error("boom");
		});
		await actions.ping().catch(() => {});

		expect(transitions.isExecuting(["ping"])).toBe(false);
	});

	it("skips tracking with transition: false", () => {
		const { handle, actions, transitions } = create();
		const listener = vi.fn();

		transitions.subscribe(["ping"], listener);
		handle("ping", () => new Promise<string>(() => {}));
		actions.ping(undefined, { transition: false });

		expect(listener).not.toHaveBeenCalled();
	});

	it("supports manual transitions", () => {
		const { transitions } = create();
		const listener = vi.fn();
		const unsubscribe = transitions.subscribe(["upload", 1], listener);

		transitions.start(["upload", 1]);
		expect(transitions.isExecuting(["upload", 1])).toBe(true);

		transitions.done(["upload", 1]);
		transitions.done(["upload", 1]);
		expect(transitions.isExecuting(["upload", 1])).toBe(false);
		expect(listener).toHaveBeenCalledTimes(2);

		unsubscribe();
		transitions.start(["upload", 1]);
		expect(listener).toHaveBeenCalledTimes(2);
	});
});

describe("instances", () => {
	it("keeps an instance until its last handler is disposed", () => {
		const { handle, instances } = create();
		const listener = vi.fn();
		instances.subscribe("pipeline", listener);

		const disposers = [
			handle("pipeline.nodes.add", () => {}, {
				instanceId: "p1",
				meta: { label: "Main" },
			}),
			handle("pipeline.nodes.count", () => 0, { instanceId: "p1" }),
		];

		const list = instances.get("pipeline");
		expect(list).toEqual([
			{ id: "p1", label: "Main", meta: { label: "Main" } },
		]);
		expect(instances.get("pipeline")).toBe(list);
		expect(listener).toHaveBeenCalledTimes(1);

		disposers[0]();
		expect(instances.get("pipeline")).toBe(list);

		disposers[1]();
		expect(instances.get("pipeline")).toEqual([]);
		expect(instances.get("pipeline")).toBe(instances.get("unknown"));
		expect(listener).toHaveBeenCalledTimes(2);
	});

	it("does not blink when a handler is replaced", () => {
		const { handle, instances } = create();
		const listener = vi.fn();

		handle("pipeline.nodes.count", () => 0, { instanceId: "p1" });
		instances.subscribe("pipeline", listener);
		handle("pipeline.nodes.count", () => 1, { instanceId: "p1" });

		expect(listener).not.toHaveBeenCalled();
		expect(instances.get("pipeline")).toHaveLength(1);
	});

	it("scopes single-segment commands", async () => {
		type Flat = { refresh: import("./types").ScopedAction<undefined, string> };
		const { handle, actions, instances } = createCommand<Flat>();

		handle("refresh", () => "a", { instanceId: "a" });
		handle("refresh", () => "b", { instanceId: "b" });

		expect(await actions.refresh(undefined, { instanceId: "a" })).toBe("a");
		expect(instances.get("refresh").map((instance) => instance.id)).toEqual([
			"a",
			"b",
		]);
	});
});
