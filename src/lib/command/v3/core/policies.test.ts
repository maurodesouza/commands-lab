import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCommand } from "./bus";
import { CommandAborted } from "./errors";
import { deferred, flush, type TestActions } from "./test-actions";
import type { Concurrency } from "./types";

type Deferred = ReturnType<typeof deferred<string[]>>;

/** A bus whose `search.run` handler stays in flight until settled by hand. */
function setup(concurrency?: Concurrency) {
	const command = createCommand<TestActions>();
	const started: string[] = [];
	const pending = new Map<string, Deferred>();
	const signals = new Map<string, AbortSignal>();

	command.handle(
		"search.run",
		(term, context) => {
			const item = deferred<string[]>();
			started.push(term);
			pending.set(term, item);
			signals.set(term, context.signal);
			return item.promise;
		},
		{ concurrency },
	);

	/** Dispatches and records how the call ended. */
	const run = (
		term: string,
		config?: Parameters<typeof command.actions.search.run>[1],
	) => {
		const outcome = { value: undefined as unknown };

		command.actions.search.run(term, config).then(
			(result) => {
				outcome.value = result;
			},
			(error) => {
				outcome.value =
					error instanceof CommandAborted ? `aborted:${error.reason}` : error;
			},
		);

		return outcome;
	};

	const finish = async (term: string) => {
		pending.get(term)?.resolve([term]);
		await flush();
	};

	return { command, started, pending, signals, run, finish };
}

const idle = (command: ReturnType<typeof setup>["command"]) =>
	command.cancel() === 0 && !command.transitions.isExecuting(["search.run"]);

describe("concurrency policies", () => {
	it("parallel: every call runs", async () => {
		const { run, started, finish, command } = setup();

		const a = run("a");
		const b = run("b");
		expect(started).toEqual(["a", "b"]);

		await finish("b");
		await finish("a");

		expect([a.value, b.value]).toEqual([["a"], ["b"]]);
		expect(idle(command)).toBe(true);
	});

	it("latest: a new call aborts the one in flight", async () => {
		const { run, started, signals, finish, command } = setup("latest");

		const a = run("a");
		const b = run("b");
		await flush();

		expect(started).toEqual(["a", "b"]);
		expect(signals.get("a")?.aborted).toBe(true);
		expect(signals.get("a")?.reason).toBeInstanceOf(CommandAborted);
		expect(signals.get("b")?.aborted).toBe(false);
		expect(a.value).toBe("aborted:superseded");
		expect(command.transitions.isExecuting(["search.run"])).toBe(true);

		// The late result of the superseded handler is discarded.
		await finish("a");
		expect(a.value).toBe("aborted:superseded");

		await finish("b");
		expect(b.value).toEqual(["b"]);
		expect(idle(command)).toBe(true);
	});

	it("latest: swallows the late rejection of a superseded handler", async () => {
		const { run, pending } = setup("latest");
		const unhandled = vi.fn();
		process.on("unhandledRejection", unhandled);

		run("a");
		run("b");
		pending.get("a")?.reject(new Error("late"));
		await new Promise((resolve) => setTimeout(resolve, 10));
		process.off("unhandledRejection", unhandled);

		expect(unhandled).not.toHaveBeenCalled();
	});

	it("drop: a new call is rejected while one runs", async () => {
		const { run, started, finish, command } = setup("drop");
		const listener = vi.fn();
		command.transitions.subscribe(["search.run"], listener);

		const a = run("a");
		const b = run("b");
		await flush();

		expect(started).toEqual(["a"]);
		expect(b.value).toBe("aborted:dropped");
		expect(listener).toHaveBeenCalledTimes(1);

		await finish("a");
		expect(a.value).toEqual(["a"]);

		run("c");
		expect(started).toEqual(["a", "c"]);
		await finish("c");
		expect(idle(command)).toBe(true);
	});

	it("queue: one at a time, in order", async () => {
		const { run, started, finish, command } = setup("queue");

		const calls = [run("a"), run("b"), run("c")];
		expect(started).toEqual(["a"]);
		expect(command.transitions.isExecuting(["search.run"])).toBe(true);

		await finish("a");
		expect(started).toEqual(["a", "b"]);

		await finish("b");
		await finish("c");

		expect(calls.map((call) => call.value)).toEqual([["a"], ["b"], ["c"]]);
		expect(idle(command)).toBe(true);
	});

	it("queue: keeps going after a failure", async () => {
		const { run, started, pending, finish } = setup("queue");

		const a = run("a");
		const b = run("b");
		pending.get("a")?.reject(new Error("boom"));
		await flush();

		expect((a.value as Error).message).toBe("boom");
		expect(started).toEqual(["a", "b"]);

		await finish("b");
		expect(b.value).toEqual(["b"]);
	});

	it("queue: drains handlers that return synchronously without recursion", async () => {
		const command = createCommand<TestActions>();
		const gate = deferred();
		let first = true;
		let count = 0;

		command.handle(
			"counter.increment",
			() => {
				count++;
				if (!first) return;
				first = false;
				return gate.promise;
			},
			{ concurrency: "queue" },
		);

		for (let i = 0; i < 20_000; i++) command.actions.counter.increment();
		gate.resolve();
		await flush();

		expect(count).toBe(20_000);
	});

	it("queue-latest: keeps one waiting call, the newest", async () => {
		const { run, started, finish, command } = setup("queue-latest");

		const a = run("a");
		const b = run("b");
		const c = run("c");
		await flush();

		expect(started).toEqual(["a"]);
		expect(b.value).toBe("aborted:superseded");

		await finish("a");
		expect(started).toEqual(["a", "c"]);

		await finish("c");
		expect([a.value, c.value]).toEqual([["a"], ["c"]]);
		expect(idle(command)).toBe(true);
	});

	it("share: joins the run in flight", async () => {
		const { run, started, finish, command } = setup("share");

		const a = run("a");
		const b = run("b");
		expect(started).toEqual(["a"]);

		await finish("a");
		expect([a.value, b.value]).toEqual([["a"], ["a"]]);

		run("c");
		expect(started).toEqual(["a", "c"]);
		await finish("c");
		expect(idle(command)).toBe(true);
	});

	it("share: joiners follow the abort of the shared run", async () => {
		const { run, command } = setup("share");

		const a = run("a");
		const b = run("b");
		command.cancel("search.run");
		await flush();

		expect([a.value, b.value]).toEqual([
			"aborted:cancelled",
			"aborted:cancelled",
		]);
		expect(idle(command)).toBe(true);
	});

	it("lets a dispatch override the policy of the handler", async () => {
		const { run, started } = setup("drop");

		run("a");
		const b = run("b", { concurrency: "parallel" });
		await flush();

		expect(started).toEqual(["a", "b"]);
		expect(b.value).toBeUndefined();
	});
});

describe("lanes", () => {
	it("a function lane isolates entities", async () => {
		const command = createCommand<TestActions>();
		const started: string[] = [];
		const signals: AbortSignal[] = [];

		command.handle(
			"form.save",
			(form, context) => {
				started.push(`${form.id}:${form.value}`);
				signals.push(context.signal);
				return new Promise<string>(() => {});
			},
			{ concurrency: "latest", lane: (form) => form.id },
		);

		command.actions.form.save({ id: "1", value: "a" });
		command.actions.form.save({ id: "2", value: "a" });
		command.actions.form.save({ id: "1", value: "b" });

		expect(started).toEqual(["1:a", "2:a", "1:b"]);
		expect(signals.map((signal) => signal.aborted)).toEqual([
			true,
			false,
			false,
		]);

		expect(command.cancel(undefined, { lane: "2" })).toBe(1);
		expect(signals.map((signal) => signal.aborted)).toEqual([
			true,
			true,
			false,
		]);
	});

	it("a shared lane makes different commands exclude each other", async () => {
		const command = createCommand<TestActions>();
		const save = deferred<string>();
		const order: string[] = [];

		command.handle(
			"form.save",
			() => {
				order.push("save");
				return save.promise;
			},
			{ concurrency: "queue", lane: "form" },
		);
		command.handle("form.reset", () => void order.push("reset"), {
			concurrency: "queue",
			lane: "form",
		});

		command.actions.form.save({ id: "1", value: "a" });
		command.actions.form.reset();
		expect(order).toEqual(["save"]);

		save.resolve("ok");
		await flush();
		expect(order).toEqual(["save", "reset"]);
	});

	it("never crosses instances", () => {
		const command = createCommand<TestActions>();
		const started: string[] = [];

		for (const instanceId of ["p1", "p2"])
			command.handle(
				"pipeline.nodes.count",
				() => {
					started.push(instanceId);
					return new Promise<number>(() => {});
				},
				{ instanceId, concurrency: "drop", lane: "nodes" },
			);

		command.actions.pipeline.nodes.count(undefined, { instanceId: "p1" });
		command.actions.pipeline.nodes.count(undefined, { instanceId: "p2" });
		command.actions.pipeline.nodes.count(undefined, { instanceId: "p1" });

		expect(started).toEqual(["p1", "p2"]);
	});
});

describe("cancellation", () => {
	it("cancels by command, instance and whole bus, queued work included", async () => {
		const command = createCommand<TestActions>();
		const never = () => new Promise<never>(() => {});
		const outcomes: string[] = [];
		const track = (name: string, call: Promise<unknown>) =>
			call.catch((error: CommandAborted) =>
				outcomes.push(`${name}:${error.reason}`),
			);

		command.handle("search.run", never, { concurrency: "queue" });
		command.handle("ping", never);
		command.handle("pipeline.nodes.count", never, { instanceId: "p1" });
		command.handle("pipeline.nodes.count", never, { instanceId: "p2" });

		track("search-1", command.actions.search.run("a"));
		track("search-2", command.actions.search.run("b"));
		track("ping", command.actions.ping());
		track(
			"p1",
			command.actions.pipeline.nodes.count(undefined, { instanceId: "p1" }),
		);
		track(
			"p2",
			command.actions.pipeline.nodes.count(undefined, { instanceId: "p2" }),
		);

		expect(command.cancel("search.run")).toBe(2);
		expect(command.cancel("pipeline.nodes.count", { instanceId: "p2" })).toBe(
			1,
		);
		await flush();
		expect(outcomes.sort()).toEqual([
			"p2:cancelled",
			"search-1:cancelled",
			"search-2:cancelled",
		]);

		expect(command.cancel()).toBe(2);
		expect(command.cancel()).toBe(0);
	});

	it("does not start queued work that is being cancelled", () => {
		const { run, started, command } = setup("queue");

		run("a");
		run("b");
		command.cancel();

		expect(started).toEqual(["a"]);
	});

	it("aborts on the caller's signal", async () => {
		const { run, signals, command } = setup();
		const controller = new AbortController();

		const a = run("a", { signal: controller.signal });
		controller.abort();
		await flush();

		expect(a.value).toBe("aborted:signal");
		expect(signals.get("a")?.aborted).toBe(true);
		expect(idle(command)).toBe(true);
	});

	it("rejects at once when the caller's signal is already aborted", async () => {
		const { run, started } = setup();

		const a = run("a", { signal: AbortSignal.abort() });
		await flush();

		expect(a.value).toBe("aborted:signal");
		expect(started).toEqual([]);
	});

	it("aborts the work of a disposed or replaced handler", async () => {
		const command = createCommand<TestActions>();
		const outcomes: string[] = [];
		const never = () => new Promise<string>(() => {});

		const dispose = command.handle("ping", never, { concurrency: "queue" });
		for (let i = 0; i < 2; i++)
			command.actions.ping().catch((error) => outcomes.push(error.reason));
		dispose();
		await flush();
		expect(outcomes).toEqual(["disposed", "disposed"]);

		command.handle("ping", never);
		command.actions.ping().catch((error) => outcomes.push(error.reason));
		command.handle("ping", async () => "new");
		await flush();

		expect(outcomes).toHaveLength(3);
		expect(await command.actions.ping()).toBe("new");
	});

	it("reports aborts to listeners with the reason", async () => {
		const { run, command } = setup("drop");
		const reasons: unknown[] = [];
		command.on((event) => event.type === "abort" && reasons.push(event.reason));

		run("a");
		run("b");
		command.cancel();

		expect(reasons).toEqual(["dropped", "cancelled"]);
	});
});

describe("timers", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("timeout: aborts a handler that takes too long", async () => {
		const { run, signals, command } = setup();

		const a = run("a", { timeout: 100 });
		await vi.advanceTimersByTimeAsync(100);

		expect(a.value).toBe("aborted:timeout");
		expect(signals.get("a")?.aborted).toBe(true);
		expect(idle(command)).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("timeout: is cleared when the handler finishes in time", async () => {
		const { run, finish } = setup();

		const a = run("a", { timeout: 100 });
		await finish("a");

		expect(a.value).toEqual(["a"]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("debounce: runs only the last call, after the pause", async () => {
		const { run, started, finish, command } = setup();

		const a = run("a", { debounce: 300 });
		await vi.advanceTimersByTimeAsync(200);
		const b = run("b", { debounce: 300 });
		await vi.advanceTimersByTimeAsync(299);

		expect(started).toEqual([]);
		expect(a.value).toBe("aborted:superseded");
		// Waiting counts as executing.
		expect(command.transitions.isExecuting(["search.run"])).toBe(true);

		await vi.advanceTimersByTimeAsync(1);
		expect(started).toEqual(["b"]);

		await finish("b");
		expect(b.value).toEqual(["b"]);
		expect(idle(command)).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("debounce: cancelling the waiting call clears the timer", async () => {
		const { run, started, command } = setup();

		const a = run("a", { debounce: 300 });
		command.cancel();
		await vi.advanceTimersByTimeAsync(300);

		expect(a.value).toBe("aborted:cancelled");
		expect(started).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("throttle: first call at once, last call when the window ends", async () => {
		const { run, started, command } = setup();
		const config = { throttle: 100 } as const;

		run("a", config);
		const b = run("b", config);
		run("c", config);
		expect(started).toEqual(["a"]);

		await vi.advanceTimersByTimeAsync(100);
		expect(started).toEqual(["a", "c"]);
		expect(b.value).toBe("aborted:superseded");

		// The trailing call opened a new window.
		run("d", config);
		expect(started).toEqual(["a", "c"]);

		await vi.advanceTimersByTimeAsync(100);
		expect(started).toEqual(["a", "c", "d"]);

		await vi.advanceTimersByTimeAsync(100);
		run("e", config);
		expect(started).toEqual(["a", "c", "d", "e"]);

		command.cancel();
		await vi.advanceTimersByTimeAsync(100);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("throttle: 'frame' falls back to a timer without requestAnimationFrame", async () => {
		const { run, started } = setup();
		vi.stubGlobal("requestAnimationFrame", undefined);

		run("a", { throttle: "frame" });
		run("b", { throttle: "frame" });
		await vi.advanceTimersByTimeAsync(16);

		expect(started).toEqual(["a", "b"]);
		vi.unstubAllGlobals();
	});

	it("throttle: 'frame' uses requestAnimationFrame when it exists", () => {
		const { run, started } = setup();
		const frames: FrameRequestCallback[] = [];
		vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
			frames.push(callback),
		);
		vi.stubGlobal("cancelAnimationFrame", () => {});

		run("a", { throttle: "frame" });
		run("b", { throttle: "frame" });
		expect(frames).toHaveLength(1);

		frames[0](0);
		expect(started).toEqual(["a", "b"]);
		vi.unstubAllGlobals();
	});

	it("combines a rate gate with a policy", async () => {
		const { run, started, signals } = setup("latest");

		run("a");
		run("b", { debounce: 50 });
		expect(signals.get("a")?.aborted).toBe(false);

		await vi.advanceTimersByTimeAsync(50);
		expect(started).toEqual(["a", "b"]);
		expect(signals.get("a")?.aborted).toBe(true);
	});

	it("debounce: a lane function debounces each entity on its own", async () => {
		const command = createCommand<TestActions>();
		const saved: string[] = [];

		command.handle(
			"form.save",
			(form) => {
				saved.push(`${form.id}:${form.value}`);
				return form.value;
			},
			{ debounce: 100, lane: (form) => form.id },
		);

		const first = command.actions.form
			.save({ id: "1", value: "a" })
			.catch((error) => error.reason);
		command.actions.form.save({ id: "2", value: "a" });
		command.actions.form.save({ id: "1", value: "b" });
		await vi.advanceTimersByTimeAsync(100);

		expect(await first).toBe("superseded");
		expect(saved).toEqual(["2:a", "1:b"]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("a throwing listener does not break the command", async () => {
		const command = createCommand<TestActions>();
		const reported = vi.fn();
		process.on("unhandledRejection", reported);

		command.on(() => {
			throw new Error("broken observer");
		});
		command.handle("ping", () => "pong");

		expect(await command.actions.ping()).toBe("pong");

		await vi.advanceTimersByTimeAsync(10);
		process.off("unhandledRejection", reported);
	});

	it("disposing a handler stops its rate gate", async () => {
		const command = createCommand<TestActions>();
		const handler = vi.fn(async () => "pong");

		const dispose = command.handle("ping", handler, { debounce: 100 });
		const call = command.actions.ping().catch((error) => error.reason);
		dispose();
		await vi.advanceTimersByTimeAsync(100);

		expect(await call).toBe("disposed");
		expect(handler).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});
