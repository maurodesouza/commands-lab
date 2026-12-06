import { keyed } from "./keyed";
import type { Transitions } from "./types";

export const transitionKey = (key: unknown): string => JSON.stringify(key);

/**
 * Ref-counted "is executing" state per key. Listeners are notified only when
 * their own key goes from idle to executing or back, never per dispatch.
 */
export function createTransitions() {
	const counts = new Map<string, number>();
	const { on, emit } = keyed();

	const inc = (key: string) => {
		const count = counts.get(key);
		counts.set(key, (count ?? 0) + 1);
		if (!count) emit(key);
	};

	const dec = (key: string) => {
		const count = counts.get(key);
		if (!count) return;

		if (count > 1) counts.set(key, count - 1);
		else {
			counts.delete(key);
			emit(key);
		}
	};

	const api: Transitions = {
		key: transitionKey,
		has: (key) => counts.has(key),
		on,
		isExecuting: (key) => counts.has(transitionKey(key)),
		subscribe: (key, listener) => on(transitionKey(key), listener),
		start: (key) => inc(transitionKey(key)),
		done: (key) => dec(transitionKey(key)),
	};

	return { api, inc, dec };
}
