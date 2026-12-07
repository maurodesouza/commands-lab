import { CommandAborted } from "./errors";
import { createInstances } from "./instances";
import { notify } from "./keyed";
import { createTransitions, transitionKey } from "./transitions";
import type {
	AbortReason,
	CancelTarget,
	Command,
	CommandEvent,
	CommandListener,
	Concurrency,
	DispatchConfig,
	Dispose,
	HandleOptions,
	InstanceMeta,
} from "./types";

type AnyHandler = (payload: unknown, context: unknown) => unknown;

type AnyConfig = HandleOptions &
	DispatchConfig & { instanceId?: string; sync?: boolean; meta?: InstanceMeta };

/** Calls a concurrency policy arbitrates: `count` running, `queue` waiting. */
type Lane = { count: number; queue: Run[]; draining: boolean; key?: string };

/** Debounce / throttle state: the call waiting for the timer and how to stop it. */
type Gate = {
	key: string;
	waiting?: Run;
	stopTimer?: Dispose;
	throttling: boolean;
};

const noop = () => {};
const NO_CONFIG: AnyConfig = {};

let neverAborted: AbortSignal | undefined;

/**
 * A registered handler. Doubles as the context of sync handlers.
 * Optional fields are `declare`d so they cost nothing until used.
 */
class Entry {
	declare lane?: Lane;
	declare transition?: string;
	dead = false;

	/** One rate gate per lane name ("" when the lane is not a function). */
	declare gates?: Map<string, Gate>;

	constructor(
		readonly command: string,
		readonly instanceId: string | undefined,
		readonly handler: AnyHandler,
		readonly config: AnyConfig,
		readonly sync: boolean,
		readonly domain: string,
	) {}

	get signal() {
		if (!neverAborted) neverAborted = new AbortController().signal;
		return neverAborted;
	}
}

/** One accepted async dispatch. Doubles as the context of its handler. */
class Run {
	declare promise: Promise<unknown>;
	declare resolve: (value: unknown) => void;
	declare reject: (error: unknown) => void;

	declare policy?: Concurrency;
	declare timeout?: number;
	declare transition?: string;
	declare laneName?: string;
	declare lane?: Lane;
	declare gate?: Gate;

	started = false;
	done = false;

	declare timer?: ReturnType<typeof setTimeout>;
	declare unlisten?: Dispose;
	declare controller?: AbortController;
	declare aborted?: CommandAborted;

	declare readonly command: string;
	declare readonly instanceId: string | undefined;

	constructor(
		readonly entry: Entry,
		readonly payload: unknown,
	) {
		this.command = entry.command;
		this.instanceId = entry.instanceId;
	}

	/** Created on first read: handlers that never look at it pay nothing. */
	get signal() {
		if (!this.controller) this.controller = new AbortController();

		const { signal } = this.controller;
		if (this.aborted && !signal.aborted) this.controller.abort(this.aborted);

		return signal;
	}
}

const after = (delay: number | "frame", callback: () => void): Dispose => {
	if (delay === "frame" && typeof requestAnimationFrame === "function") {
		const frame = requestAnimationFrame(callback);
		return () => cancelAnimationFrame(frame);
	}

	const timer = setTimeout(callback, delay === "frame" ? 16 : delay);
	return () => clearTimeout(timer);
};

const rejected = (error: CommandAborted) => {
	const promise = Promise.reject(error);
	// Marked as handled: an aborted call that nobody awaits stays silent.
	promise.catch(noop);
	return promise;
};

export function createCommand<TActions>(): Command<TActions> {
	const unscoped = new Map<string, Entry>();
	const scoped = new Map<string, Map<string, Entry>>();
	// Paths that had a sync handler at some point. Types do not exist at
	// runtime, so this is how a dispatch with no handler knows what to return.
	const syncPaths = new Set<string>();

	const runs = new Set<Run>();
	const lanes = new Map<string, Lane>();
	const listeners = new Set<CommandListener>();

	const transitions = createTransitions();
	const instances = createInstances();

	// #region Events
	const emit = (
		type: CommandEvent["type"],
		target: { command: string; instanceId: string | undefined },
		payload?: unknown,
		extra?: Partial<CommandEvent>,
	) => {
		notify(listeners, {
			type,
			command: target.command,
			instanceId: target.instanceId,
			payload,
			...extra,
		});
	};
	// #endregion

	// #region Settling
	const laneOf = (run: Run, create: boolean) => {
		const { entry, laneName } = run;

		if (laneName === undefined) {
			if (!entry.lane && create)
				entry.lane = { count: 0, queue: [], draining: false };
			return entry.lane;
		}

		const key = `${entry.instanceId ?? ""}\u0000${laneName}`;
		let lane = lanes.get(key);
		if (!lane && create) {
			lane = { count: 0, queue: [], draining: false, key };
			lanes.set(key, lane);
		}

		return lane;
	};

	/** A gate exists only while a call waits in it or its window is open. */
	const closeGate = (entry: Entry, gate: Gate) => {
		if (!gate.waiting && !gate.stopTimer) entry.gates?.delete(gate.key);
	};

	/** Named lanes exist only while busy; the default one lives with its handler. */
	const release = (lane: Lane) => {
		if (lane.key !== undefined && !lane.count && !lane.queue.length)
			lanes.delete(lane.key);
	};

	/**
	 * The single place a run ends. `aborted` tells a run stopped by the bus from
	 * a handler that failed, even when it failed with another call's abort.
	 */
	const settle = (run: Run, ok: boolean, value: unknown, aborted = false) => {
		if (run.done) return;
		run.done = true;
		runs.delete(run);

		const { entry, lane, gate } = run;

		// The lane is freed before anyone is notified, so a listener that
		// dispatches again finds it in its real state.
		if (lane) {
			if (run.started) lane.count--;
			else {
				const index = lane.queue.indexOf(run);
				if (index >= 0) lane.queue.splice(index, 1);
			}
		}

		if (run.timer !== undefined) clearTimeout(run.timer);
		run.unlisten?.();

		if (gate?.waiting === run) {
			gate.waiting = undefined;

			if (!gate.throttling && gate.stopTimer) {
				gate.stopTimer();
				gate.stopTimer = undefined;
			}

			closeGate(entry, gate);
		}

		if (run.transition !== undefined) transitions.dec(run.transition);

		if (aborted) {
			run.aborted = value as CommandAborted;
			run.controller?.abort(value);
			run.promise.catch(noop);
		}

		if (ok) run.resolve(value);
		else run.reject(value);

		if (listeners.size)
			emit(
				ok ? "success" : aborted ? "abort" : "error",
				entry,
				run.payload,
				ok ? { result: value } : { error: value, reason: run.aborted?.reason },
			);

		if (!lane) return;

		// A loop instead of recursion: a long queue of handlers that return
		// synchronously must not grow the stack.
		if (lane.draining) return;
		lane.draining = true;

		try {
			while (!lane.count && lane.queue.length)
				execute(lane.queue.shift() as Run);
		} finally {
			lane.draining = false;
		}

		release(lane);
	};

	/**
	 * JavaScript cannot interrupt a running function. Aborting a run means: abort
	 * its signal, settle the caller's promise now, and ignore whatever the
	 * handler returns or throws later.
	 */
	const abort = (run: Run, reason: AbortReason) => {
		if (!run.done)
			settle(run, false, new CommandAborted(reason, run.entry.command), true);
	};

	const arm = (run: Run) => {
		if (run.timeout !== undefined)
			run.timer = setTimeout(() => abort(run, "timeout"), run.timeout);
	};

	/** Waiting calls first, so freeing a lane never starts a call about to abort. */
	const abortWhere = (match: (run: Run) => boolean, reason: AbortReason) => {
		const targets: Run[] = [];
		for (const run of runs) if (match(run)) targets.push(run);

		for (const run of targets) if (!run.started) abort(run, reason);
		for (const run of targets) abort(run, reason);

		return targets.length;
	};
	// #endregion

	// #region Running
	function execute(run: Run) {
		const { entry } = run;

		if (!run.started) {
			run.started = true;
			(run.lane as Lane).count++;
		}

		if (entry.dead) return abort(run, "disposed");

		arm(run);

		if (listeners.size) emit("start", entry, run.payload);

		// A listener may have cancelled the call it was told about.
		if (run.done) return;

		let result: unknown;

		try {
			result = entry.handler(run.payload, run);
		} catch (error) {
			return settle(run, false, error);
		}

		if (
			typeof (result as PromiseLike<unknown> | undefined)?.then === "function"
		)
			(result as PromiseLike<unknown>).then(
				(value) => settle(run, true, value),
				(error) => settle(run, false, error),
			);
		else settle(run, true, result);
	}

	const admit = (run: Run) => {
		if (run.done) return;

		const lane = laneOf(run, true) as Lane;
		const busy = lane.count > 0 || lane.queue.length > 0;
		run.lane = lane;

		switch (run.policy) {
			case "latest":
				// Reserved before the purge so the lane neither frees nor advances.
				run.started = true;
				lane.count++;
				abortWhere(
					(other) => other.lane === lane && other !== run,
					"superseded",
				);
				// Aborting runs user code, which may have superseded this very call.
				if (run.done) return;
				break;

			case "drop":
				if (busy) return abort(run, "dropped");
				break;

			case "queue":
				if (busy) return void lane.queue.push(run);
				break;

			case "queue-latest":
				if (busy) {
					// Only its own kind: calls queued by another policy keep their turn.
					for (const queued of [...lane.queue])
						if (queued.policy === run.policy) abort(queued, "superseded");
					return void lane.queue.push(run);
				}
				break;

			case "share":
				for (const other of runs)
					if (
						other.lane === lane &&
						other.started &&
						other.entry === run.entry
					) {
						// Follows the run in flight instead of occupying the lane.
						run.lane = undefined;
						arm(run);
						other.promise.then(
							(value) => settle(run, true, value),
							(error) => settle(run, false, error, error === other.aborted),
						);
						return;
					}
		}

		execute(run);
	};

	const openWindow = (entry: Entry, gate: Gate, delay: number | "frame") => {
		gate.throttling = true;
		gate.stopTimer = after(delay, () => {
			const { waiting } = gate;
			gate.waiting = gate.stopTimer = undefined;
			gate.throttling = false;

			if (waiting) {
				openWindow(entry, gate, delay);
				admit(waiting);
			} else closeGate(entry, gate);
		});
	};

	const fail = (entry: Entry, payload: unknown, reason: AbortReason) => {
		const error = new CommandAborted(reason, entry.command);

		if (listeners.size) emit("abort", entry, payload, { reason, error });

		return rejected(error);
	};

	const start = (entry: Entry, payload: unknown, config?: AnyConfig) => {
		const { command, instanceId, config: defaults } = entry;

		const signal = config?.signal;
		if (signal?.aborted) return fail(entry, payload, "signal");

		const run = new Run(entry, payload);
		run.policy = config?.concurrency ?? defaults.concurrency;
		run.timeout = config?.timeout ?? defaults.timeout;

		const { lane } = defaults;
		if (lane !== undefined)
			run.laneName = typeof lane === "function" ? lane(payload, entry) : lane;

		// The rate options of a dispatch replace the handler's as a pair.
		const rate =
			config?.debounce !== undefined || config?.throttle !== undefined
				? config
				: defaults;
		const { debounce, throttle } = rate;

		// Rejected before any bookkeeping: a dropped call never shows as executing.
		if (
			run.policy === "drop" &&
			debounce === undefined &&
			throttle === undefined
		) {
			const current = laneOf(run, false);
			if (current && (current.count || current.queue.length))
				return fail(entry, payload, "dropped");
		}

		const transition = config?.transition;

		// Serialized before any bookkeeping: a key that cannot be serialized throws
		// here and leaves nothing behind.
		if (transition === undefined) {
			if (entry.transition === undefined)
				entry.transition = transitionKey(
					instanceId === undefined ? [command] : [command, instanceId],
				);
			run.transition = entry.transition;
		} else if (transition !== false) run.transition = transitionKey(transition);

		run.promise = new Promise((resolve, reject) => {
			run.resolve = resolve;
			run.reject = reject;
		});
		runs.add(run);

		if (run.transition !== undefined) transitions.inc(run.transition);

		// A transition subscriber may already have cancelled it.
		if (run.done) return run.promise;

		if (signal) {
			const onAbort = () => abort(run, "signal");
			signal.addEventListener("abort", onAbort);
			run.unlisten = () => signal.removeEventListener("abort", onAbort);
		}

		if (debounce === undefined && throttle === undefined) admit(run);
		else {
			// A lane function splits the gate too: debounce per entity, not per command.
			const key = typeof lane === "function" ? (run.laneName as string) : "";
			if (!entry.gates) entry.gates = new Map();

			let gate = entry.gates.get(key);
			if (!gate) {
				gate = { key, throttling: false };
				entry.gates.set(key, gate);
			}

			// The gate is fully updated before the previous waiting call is aborted:
			// aborting runs user code, which may dispatch or dispose re-entrantly.
			const current = gate;
			const previous = gate.waiting;
			const waits = debounce !== undefined || gate.throttling;

			gate.waiting = waits ? run : undefined;
			if (waits) run.gate = gate;

			if (debounce !== undefined || !gate.throttling) {
				gate.stopTimer?.();
				gate.throttling = false;

				if (debounce !== undefined)
					gate.stopTimer = after(debounce, () => {
						current.waiting = current.stopTimer = undefined;
						closeGate(entry, current);
						admit(run);
					});
				else openWindow(entry, gate, throttle as number | "frame");
			}

			if (previous) abort(previous, "superseded");
			if (!waits) admit(run);
		}

		return run.promise;
	};
	// #endregion

	// #region Registry
	const find = (command: string, instanceId?: string) =>
		instanceId === undefined
			? unscoped.get(command)
			: scoped.get(command)?.get(instanceId);

	const kill = (entry: Entry) => {
		if (entry.dead) return;
		entry.dead = true;

		const { command, instanceId } = entry;

		if (instanceId === undefined) unscoped.delete(command);
		else {
			const byInstance = scoped.get(command);
			byInstance?.delete(instanceId);
			if (byInstance && !byInstance.size) scoped.delete(command);

			instances.remove(entry.domain, instanceId);
		}

		if (entry.gates) {
			for (const gate of entry.gates.values()) gate.stopTimer?.();
			entry.gates = undefined;
		}

		abortWhere((run) => run.entry === entry, "disposed");
	};

	const handle = (command: string, handler: AnyHandler, config?: AnyConfig) => {
		const instanceId = config?.instanceId;
		const sync = config?.sync === true;

		const dot = command.indexOf(".");
		const domain = dot < 0 ? command : command.slice(0, dot);

		// Added before the previous handler leaves, so a replacement never makes
		// the instance blink out of the registry.
		if (instanceId !== undefined)
			instances.add(domain, instanceId, config?.meta);

		const previous = find(command, instanceId);
		if (previous) kill(previous);

		const entry = new Entry(
			command,
			instanceId,
			handler,
			config ?? NO_CONFIG,
			sync,
			domain,
		);

		if (sync) syncPaths.add(command);

		if (instanceId === undefined) unscoped.set(command, entry);
		else {
			let byInstance = scoped.get(command);
			if (!byInstance) {
				byInstance = new Map();
				scoped.set(command, byInstance);
			}
			byInstance.set(instanceId, entry);
		}

		// Emitted with the new handler in place, so a listener sees the final state.
		if (previous && listeners.size) emit("replaced", entry);

		return () => kill(entry);
	};
	// #endregion

	// #region Dispatch
	const dispatch = (command: string, payload?: unknown, config?: AnyConfig) => {
		const instanceId = config?.instanceId;

		const entry = find(command, instanceId);

		if (!entry) {
			if (listeners.size) emit("unhandled", { command, instanceId }, payload);

			// Nothing ran, so there is no value: `undefined` for a sync action, a
			// promise of it for the others (safe to await and to chain).
			return syncPaths.has(command) ? undefined : Promise.resolve();
		}

		if (!entry.sync) return start(entry, payload, config);

		// Hot path: a map lookup and the handler call, nothing else.
		if (!listeners.size) return entry.handler(payload, entry);

		emit("start", entry, payload);

		try {
			const result = entry.handler(payload, entry);
			emit("success", entry, payload, { result });
			return result;
		} catch (error) {
			emit("error", entry, payload, { error });
			throw error;
		}
	};

	/** One proxy per path, created on first access and reused afterwards. */
	const node = (path: string): unknown => {
		const children = new Map<string, unknown>();

		return new Proxy(noop, {
			get(_target, key) {
				// `then` must stay undefined or awaiting a node would call it.
				if (typeof key !== "string" || key === "then") return undefined;

				// Wrappers such as debounce helpers invoke functions through these.
				if (key === "call" || key === "apply" || key === "bind")
					return noop[key];

				let child = children.get(key);
				if (!child) {
					child = node(path ? `${path}.${key}` : key);
					children.set(key, child);
				}

				return child;
			},

			apply(_target, _this, args: [unknown?, AnyConfig?]) {
				return dispatch(path, args[0], args[1]);
			},
		});
	};
	// #endregion

	const cancel = (command?: string, target?: CancelTarget) =>
		abortWhere(
			(run) =>
				(command === undefined || run.entry.command === command) &&
				(target?.instanceId === undefined ||
					run.entry.instanceId === target.instanceId) &&
				(target?.lane === undefined || run.laneName === target.lane),
			"cancelled",
		);

	const command = {
		actions: node(""),
		transitions: transitions.api,
		instances: instances.api,
		handle,
		dispatch,
		cancel,

		has: (path: string, target?: { instanceId?: string }) =>
			!!find(path, target?.instanceId),

		on(listener: CommandListener) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
	};

	return command as unknown as Command<TActions>;
}
