import type {
	Action,
	ScopedAction,
	ScopedSyncAction,
	SyncAction,
} from "./types";

export type Node = { id: string; label: string };

/** Action surface shared by the core tests (README examples plus V3 types). */
export interface TestActions {
	counter: {
		increment: Action;
		decrement: Action;
		reset: Action;
	};

	pipeline: {
		nodes: {
			add: ScopedAction<Node>;
			count: ScopedAction<undefined, number>;
		};
	};

	search: {
		run: Action<string, string[]>;
	};

	form: {
		save: Action<{ id: string; value: string }, string>;
		reset: Action;
	};

	color: {
		change: SyncAction<string, string>;
		clear: SyncAction;
	};

	layer: {
		move: ScopedSyncAction<number, number>;
	};

	ping: Action<undefined, string>;
}

export const flush = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** A promise settled by hand, to hold a handler "in flight". */
export function deferred<T = void>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;

	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}
