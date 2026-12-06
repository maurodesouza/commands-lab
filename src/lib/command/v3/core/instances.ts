import { keyed } from "./keyed";
import type { Instance, InstanceMeta, Instances } from "./types";

const EMPTY: readonly Instance[] = Object.freeze([]);

type Slot = { count: number; instance: Instance };

/**
 * Instances currently alive per domain. An instance is ref-counted by the
 * handlers registered for it and disappears with the last one.
 */
export function createInstances() {
	const domains = new Map<string, Map<string, Slot>>();
	const cache = new Map<string, readonly Instance[]>();
	const { on, emit } = keyed();

	const changed = (domain: string) => {
		cache.delete(domain);
		emit(domain);
	};

	const add = (domain: string, id: string, meta?: InstanceMeta) => {
		let slots = domains.get(domain);
		if (!slots) {
			slots = new Map();
			domains.set(domain, slots);
		}

		const slot = slots.get(id);

		if (!slot) {
			slots.set(id, { count: 1, instance: { id, label: meta?.label, meta } });
			changed(domain);
			return;
		}

		slot.count++;

		if (meta && meta !== slot.instance.meta) {
			slot.instance = { id, label: meta.label, meta };
			changed(domain);
		}
	};

	const remove = (domain: string, id: string) => {
		const slots = domains.get(domain);
		const slot = slots?.get(id);
		if (!slots || !slot || --slot.count) return;

		slots.delete(id);
		if (!slots.size) domains.delete(domain);
		changed(domain);
	};

	const api: Instances = {
		get(domain) {
			const slots = domains.get(domain);
			if (!slots) return EMPTY;

			let list = cache.get(domain);
			if (!list) {
				list = Array.from(slots.values(), (slot) => slot.instance);
				cache.set(domain, list);
			}

			return list;
		},
		subscribe: on,
	};

	return { api, add, remove };
}
