import type {
	AsyncAction,
	ScopedAsyncAction,
	ScopedSyncAction,
	SyncAction,
} from "./types";

export type Node = { id: string; label: string };

/** Action surface shared by the core tests (README examples plus V3 types). */
export interface TestActions {
	counter: {
		increment: AsyncAction;
		decrement: AsyncAction;
		reset: AsyncAction;
	};

	pipeline: {
		nodes: {
			add: ScopedAsyncAction<Node>;
			count: ScopedAsyncAction<undefined, number>;
		};
	};

	search: {
		run: AsyncAction<string, string[]>;
	};

	form: {
		save: AsyncAction<{ id: string; value: string }, string>;
		reset: AsyncAction;
	};

	color: {
		change: SyncAction<string, string>;
		clear: SyncAction;
	};

	layer: {
		move: ScopedSyncAction<number, number>;
	};

	ping: AsyncAction<undefined, string>;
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
