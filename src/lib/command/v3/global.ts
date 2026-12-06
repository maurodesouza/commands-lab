import type { Action, ScopedAction, ScopedSyncAction } from "./core";

export interface ActionsV3 {
	counter: {
		increment: Action;
		decrement: Action;
		reset: Action;
	};

	content: {
		show: ScopedAction<string>;
	};

	/** Simulated request of the concurrency playground: one instance per policy. */
	request: {
		run: ScopedAction<number, string>;
	};

	color: {
		/** High-frequency: runs in the caller's stack while the picker is dragged. */
		preview: ScopedSyncAction<string>;
		/** Simulated persistence of the picked color. */
		commit: ScopedAction<string, string>;
	};
}
