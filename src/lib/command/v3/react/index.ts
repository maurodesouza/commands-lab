import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useSyncExternalStore,
} from "react";
import type {
	ActionAt,
	ActionPath,
	Command,
	Dispose,
	HandleArgs,
	HandlerOf,
	Instance,
} from "../core";

type AnyHandler = (payload: unknown, context: unknown) => unknown;

type AnyHandle = (
	command: string,
	handler: AnyHandler,
	config?: { instanceId?: string },
) => Dispose;

const notExecuting = () => false;

/**
 * Handlers register in the layout phase, before any passive effect runs: a
 * component may dispatch from its own `useEffect` to a handler mounted in the
 * same commit, wherever that handler sits in the tree.
 */
const useRegistrationEffect =
	typeof window === "undefined" ? useEffect : useLayoutEffect;

/** React bindings of one bus. Create them once, next to the bus. */
export function createCommandHooks<TActions>(command: Command<TActions>) {
	const { transitions, instances } = command;
	const handle = command.handle as unknown as AnyHandle;

	/**
	 * Registers the handler of a command while the component is mounted.
	 *
	 * The handler always sees the latest committed render (no `useCallback`
	 * needed) and is registered once: it is only registered again when the
	 * command or the `instanceId` changes. The other options, `meta` included,
	 * are read at that moment.
	 */
	function useHandle<TPath extends ActionPath<TActions>>(
		path: TPath,
		handler: HandlerOf<ActionAt<TActions, TPath>>,
		...config: HandleArgs<ActionAt<TActions, TPath>>
	): void {
		const latest = useRef({
			handler: handler as AnyHandler,
			config: config[0],
		});
		const instanceId = config[0]?.instanceId;

		useRegistrationEffect(() => {
			latest.current.handler = handler as AnyHandler;
			latest.current.config = config[0];
		});

		// instanceId is the part of the config that identifies the registration.
		useRegistrationEffect(
			() =>
				handle(
					path,
					(payload, context) => latest.current.handler(payload, context),
					latest.current.config,
				),
			[path, instanceId],
		);
	}

	/** Whether work tracked under this transition key is executing. */
	function useTransition(key: unknown): boolean {
		const serialized = transitions.key(key);

		return useSyncExternalStore(
			useCallback(
				(listener: () => void) => transitions.on(serialized, listener),
				[serialized],
			),
			() => transitions.has(serialized),
			notExecuting,
		);
	}

	/** The instances of a domain that currently have handlers registered. */
	function useInstances(domain: string): readonly Instance[] {
		const get = () => instances.get(domain);

		return useSyncExternalStore(
			useCallback(
				(listener: () => void) => instances.subscribe(domain, listener),
				[domain],
			),
			get,
			get,
		);
	}

	return { useHandle, useTransition, useInstances };
}
