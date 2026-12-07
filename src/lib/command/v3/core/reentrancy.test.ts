import { afterEach, describe, expect, it, vi } from "vitest";
import { createCommand } from "./bus";
import { deferred, flush, type TestActions } from "./test-actions";

// Regressions found by an adversarial review: user code (handlers, listeners,
// subscribers) that re-enters the bus while it is in the middle of something.

const never = () => new Promise<string[]>(() => {});
const create = () => createCommand<TestActions>();

afterEach(() => void vi.useRealTimers());

describe("listeners and subscribers that re-enter the bus", () => {
	it("a throwing transition subscriber does not block the lane", async () => {
		const bus = create();
		const reported = vi.fn();
		process.on("unhandledRejection", reported);

		bus.handle("search.run", (term) => [term], { concurrency: "queue" });
		const off = bus.transitions.subscribe(["search.run"], () => {
			throw new Error("boom");
		});

		expect(await bus.actions.search.run("a")).toEqual(["a"]);
		off();
		expect(await bus.actions.search.run("b")).toEqual(["b"]);

		await new Promise((resolve) => setTimeout(resolve, 5));
		process.off("unhandledRejection", reported);
		expect(reported).toHaveBeenCalled();
	});

	it("a call cancelled by a start listener never reaches its handler", async () => {
		const bus = create();
		const handler = vi.fn(async (term: string) => [term]);

		bus.handle("search.run", handler);
		bus.on((event) => {
			if (event.type === "start") bus.cancel("search.run");
		});

		await bus.actions.search.run("a").catch(() => {});
		expect(handler).not.toHaveBeenCalled();
	});

	it("latest: a call superseded while it supersedes does not run", async () => {
		const bus = create();
		const started: string[] = [];

		bus.handle(
			"search.run",
			(term, { signal }) => {
				started.push(term);
				if (term === "a")
					signal.addEventListener(
						"abort",
						() => void bus.actions.search.run("c"),
					);
				return never();
			},
			{ concurrency: "latest" },
		);

		bus.actions.search.run("a");
		const reason = bus.actions.search.run("b").catch((error) => error.reason);

		expect(await reason).toBe("superseded");
		expect(started).toEqual(["a", "c"]);
	});

	it("the lane is already free when the end of a call is notified", async () => {
		const bus = create();
		let again: Promise<unknown> | undefined;

		bus.handle("search.run", async (term) => [term], { concurrency: "drop" });
		bus.transitions.subscribe(["search.run"], () => {
			if (!bus.transitions.isExecuting(["search.run"]) && !again)
				again = bus.actions.search.run("b");
		});

		await bus.actions.search.run("a");
		await expect(again).resolves.toEqual(["b"]);
	});

	it("a subscriber that cancels on start leaves no signal listener behind", () => {
		const bus = create();
		const controller = new AbortController();
		const add = vi.spyOn(controller.signal, "addEventListener");
		const remove = vi.spyOn(controller.signal, "removeEventListener");

		bus.handle("search.run", never);
		bus.transitions.subscribe(["search.run"], () => {
			if (bus.transitions.isExecuting(["search.run"])) bus.cancel();
		});
		bus.actions.search.run("a", { signal: controller.signal });

		expect(add.mock.calls.length).toBe(remove.mock.calls.length);
	});

	it("registering again from a replaced listener keeps the registry consistent", () => {
		const bus = create();
		let inner: (() => void) | undefined;
		let registered = false;

		bus.on((event) => {
			if (event.type !== "replaced" || registered) return;
			registered = true;
			inner = bus.handle("ping", async () => "inner");
		});
		bus.handle("ping", async () => "first");
		const disposeSecond = bus.handle("ping", async () => "second");

		// The listener's handler is the newest registration: it owns the command.
		disposeSecond();
		expect(bus.has("ping")).toBe(true);

		inner?.();
		expect(bus.has("ping")).toBe(false);
	});
});

describe("handlers that fail with another call's abort", () => {
	it("is a handler error, not an abort of the outer call", async () => {
		const bus = create();
		const events: string[] = [];
		const reported = vi.fn();
		process.on("unhandledRejection", reported);

		bus.on((event) => {
			if (event.command === "form.save") events.push(event.type);
		});
		bus.handle("counter.reset", () => new Promise<void>(() => {}), {
			concurrency: "drop",
		});
		bus.handle("form.save", async () => {
			await bus.actions.counter.reset(); // dropped: one is already running
			return "saved";
		});

		bus.actions.counter.reset();
		bus.actions.form.save({ id: "1", value: "a" });
		await new Promise((resolve) => setTimeout(resolve, 10));
		process.off("unhandledRejection", reported);

		expect(events).toEqual(["start", "error"]);
		expect(reported).toHaveBeenCalledTimes(1);
	});
});

describe("shared lanes", () => {
	it("queue-latest replaces only its own waiting call", async () => {
		const bus = create();
		const saving = deferred<string>();
		let second: unknown = "pending";

		bus.handle("form.save", () => saving.promise, {
			concurrency: "queue",
			lane: "form",
		});
		bus.handle("form.reset", async () => {}, {
			concurrency: "queue-latest",
			lane: "form",
		});

		bus.actions.form.save({ id: "1", value: "a" });
		bus.actions.form.save({ id: "1", value: "b" }).then(
			() => {
				second = "ok";
			},
			(error) => {
				second = error.reason;
			},
		);
		bus.actions.form.reset();
		await flush();

		expect(second).toBe("pending");
	});

	it("share: a joiner keeps its own timeout", async () => {
		vi.useFakeTimers();
		const bus = create();

		bus.handle("search.run", never, { concurrency: "share" });
		bus.actions.search.run("a");
		const reason = bus.actions.search
			.run("a", { timeout: 10 })
			.catch((error) => error.reason);
		await vi.advanceTimersByTimeAsync(50);

		expect(await reason).toBe("timeout");
	});
});

describe("rate gates", () => {
	it("switching from debounce to throttle leaves no call behind", async () => {
		vi.useFakeTimers();
		const bus = create();
		const outcome: Record<string, unknown> = {};
		const go = (term: string, config: object) =>
			bus.actions.search.run(term, config).then(
				() => {
					outcome[term] = "ok";
				},
				(error) => {
					outcome[term] = error.reason;
				},
			);

		bus.handle("search.run", (term) => [term]);

		go("a", { debounce: 100 });
		go("b", { throttle: 200 });
		await vi.advanceTimersByTimeAsync(10);
		go("c", { throttle: 200 });
		await vi.advanceTimersByTimeAsync(5000);

		expect(outcome).toEqual({ a: "superseded", b: "ok", c: "ok" });
		expect(bus.transitions.isExecuting(["search.run"])).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("the rate options of a dispatch replace the handler's", () => {
		vi.useFakeTimers();
		const bus = create();
		const calls: string[] = [];

		bus.handle(
			"search.run",
			(term) => {
				calls.push(term);
				return [term];
			},
			{ debounce: 300 },
		);
		bus.actions.search.run("a", { throttle: 50 });

		expect(calls).toEqual(["a"]);
	});

	it("survives a listener that disposes while a call is superseded", () => {
		vi.useFakeTimers();
		const bus = create();

		const dispose = bus.handle("search.run", never, { debounce: 50 });
		bus.on((event) => {
			if (event.type === "abort" && event.reason === "superseded") dispose();
		});

		bus.actions.search.run("a");
		expect(() => bus.actions.search.run("b")).not.toThrow();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("survives a listener that dispatches while a call is superseded", async () => {
		vi.useFakeTimers();
		const bus = create();
		const calls: string[] = [];
		let once = false;

		bus.handle(
			"search.run",
			(term) => {
				calls.push(term);
				return [term];
			},
			{ debounce: 50 },
		);
		bus.on((event) => {
			if (event.type === "abort" && !once) {
				once = true;
				bus.actions.search.run("x");
			}
		});

		bus.actions.search.run("a");
		bus.actions.search.run("b");
		await vi.advanceTimersByTimeAsync(1000);

		expect(calls).toEqual(["x"]);
	});
});

describe("edges of the public surface", () => {
	it("a transition key that cannot be serialized leaves nothing behind", () => {
		const bus = create();
		bus.handle("search.run", async (term) => [term]);

		expect(() => bus.actions.search.run("a", { transition: 1n })).toThrow();
		expect(bus.cancel()).toBe(0);
	});

	it("actions work through call, apply and bind", async () => {
		const bus = create();
		bus.handle("search.run", async (term) => [term]);

		const { run } = bus.actions.search;

		expect(await run.call(undefined, "a")).toEqual(["a"]);
		expect(await run.apply(undefined, ["b"])).toEqual(["b"]);
		expect(await run.bind(undefined, "c")()).toEqual(["c"]);
	});
});
