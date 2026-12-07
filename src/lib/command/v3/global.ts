import type { AsyncAction, ScopedAsyncAction, ScopedSyncAction } from "./core";

export interface ActionsV3 {
	counter: {
		increment: AsyncAction;
		decrement: AsyncAction;
		reset: AsyncAction;
	};

	content: {
		show: ScopedAsyncAction<string>;
	};

	/** Simulated request of the concurrency playground: one instance per policy. */
	request: {
		run: ScopedAsyncAction<number, string>;
	};

	color: {
		/** High-frequency: runs in the caller's stack while the picker is dragged. */
		preview: ScopedSyncAction<string>;
		/** Simulated persistence of the picked color. */
		commit: ScopedAsyncAction<string, string>;
	};
}
