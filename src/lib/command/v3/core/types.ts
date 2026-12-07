// #region Shared
export type Dispose = () => void;

/** Phantom brand that tells sync actions apart from async ones at type level. */
declare const SYNC: unique symbol;
type SyncBrand<TResult> = { readonly [SYNC]: [TResult] };
// #endregion

// #region Options
export type Concurrency =
	/** Every call runs alongside the others (default). */
	| "parallel"
	/** A new call aborts everything running or waiting in the lane. */
	| "latest"
	/** A new call is rejected while the lane is busy. */
	| "drop"
	/** One call at a time, in arrival order. */
	| "queue"
	/** One running plus at most one waiting; a newer call replaces the waiting one. */
	| "queue-latest"
	/** A new call receives the result of the run already in flight. */
	| "share";

export type AbortReason =
	| "superseded"
	| "dropped"
	| "cancelled"
	| "disposed"
	| "timeout"
	| "signal"
	| "unhandled";

export type RunOptions = {
	concurrency?: Concurrency;
	/** Wait this long (ms) after the last call before running it. */
	debounce?: number;
	/** Run at most once per window (ms or animation frame), first and last call. */
	throttle?: number | "frame";
	/** Abort the run when the handler takes longer than this (ms). */
	timeout?: number;
};

export type DispatchConfig = RunOptions & {
	/** Key tracked by the transition store; `false` skips tracking. */
	transition?: unknown;
	signal?: AbortSignal;
};

export type InstanceConfig = { instanceId: string };

export type ScopedConfig = DispatchConfig & InstanceConfig;

export type LaneContext = { command: string; instanceId: string | undefined };

export type HandleOptions<TPayload = unknown> = RunOptions & {
	/**
	 * Calls in the same lane are the ones a concurrency policy arbitrates.
	 * Default: one lane per command. A function splits the command (e.g. per
	 * entity id); the same name on several commands makes them share a lane.
	 * Lanes never cross instances.
	 */
	lane?: string | ((payload: TPayload, context: LaneContext) => string);
};

export type InstanceMeta = { label?: string; [key: string]: unknown };

export type Instance = { id: string; label?: string; meta?: InstanceMeta };
// #endregion

// #region Actions
export type Action<TPayload = undefined, TResult = void> = [TPayload] extends [
	undefined,
]
	? (payload?: TPayload, config?: DispatchConfig) => Promise<TResult>
	: (payload: TPayload, config?: DispatchConfig) => Promise<TResult>;

export type ScopedAction<TPayload = undefined, TResult = void> = (
	payload: TPayload,
	config: ScopedConfig,
) => Promise<TResult>;

/**
 * Runs the handler in the caller's stack and returns its value: no promise,
 * no transition, no policy. Returns `undefined` when no handler is registered.
 */
export type SyncAction<TPayload = undefined, TResult = void> = ([
	TPayload,
] extends [undefined]
	? (payload?: TPayload) => TResult | undefined
	: (payload: TPayload) => TResult | undefined) &
	SyncBrand<TResult>;

export type ScopedSyncAction<TPayload = undefined, TResult = void> = ((
	payload: TPayload,
	config: InstanceConfig,
) => TResult | undefined) &
	SyncBrand<TResult>;
// #endregion

// #region Paths
type Fn = (...args: never[]) => unknown;

export type ActionPath<T> = T extends Fn
	? never
	: {
			[K in keyof T & string]: T[K] extends Fn ? K : `${K}.${ActionPath<T[K]>}`;
		}[keyof T & string];

export type ActionAt<
	T,
	TPath extends string,
> = TPath extends `${infer K}.${infer Rest}`
	? K extends keyof T
		? ActionAt<T[K], Rest>
		: never
	: TPath extends keyof T
		? T[TPath]
		: never;

export type ActionArgs<TAction> = TAction extends (...args: infer A) => unknown
	? A
	: never;

export type ActionOutput<TAction> = TAction extends (
	...args: never[]
) => infer R
	? R
	: never;

export type ActionPayload<TAction> = TAction extends (
	payload: infer P,
	...args: never[]
) => unknown
	? P
	: never;

export type ActionResult<TAction> =
	TAction extends SyncBrand<infer R>
		? R
		: TAction extends (...args: never[]) => Promise<infer R>
			? R
			: never;

export type IsSync<TAction> = TAction extends SyncBrand<unknown> ? true : false;

export type IsScoped<TAction> = TAction extends (
	payload: never,
	config: infer C,
) => unknown
	? [C] extends [InstanceConfig]
		? true
		: false
	: false;

export type SyncPath<T> = {
	[K in ActionPath<T>]: IsSync<ActionAt<T, K>> extends true ? K : never;
}[ActionPath<T>];
// #endregion

// #region Handlers
export type HandlerContext = {
	readonly command: string;
	readonly instanceId: string | undefined;
	/** Aborted when the run is superseded, cancelled, timed out or disposed. */
	readonly signal: AbortSignal;
};

export type Handler<TPayload = unknown, TResult = void> = (
	payload: TPayload,
	context: HandlerContext,
) => TResult | Promise<TResult>;

export type SyncHandler<TPayload = unknown, TResult = void> = (
	payload: TPayload,
	context: HandlerContext,
) => TResult;

export type HandlerOf<TAction> =
	IsSync<TAction> extends true
		? SyncHandler<ActionPayload<TAction>, ActionResult<TAction>>
		: Handler<ActionPayload<TAction>, ActionResult<TAction>>;

export type HandleConfig<TAction> = (IsSync<TAction> extends true
	? { sync: true }
	: HandleOptions<ActionPayload<TAction>> & { sync?: false }) &
	(IsScoped<TAction> extends true
		? { instanceId: string; meta?: InstanceMeta }
		: { instanceId?: undefined; meta?: InstanceMeta });

export type HandleArgs<TAction> =
	IsSync<TAction> extends true
		? [config: HandleConfig<TAction>]
		: IsScoped<TAction> extends true
			? [config: HandleConfig<TAction>]
			: [config?: HandleConfig<TAction>];
// #endregion

// #region Events
export type CommandEvent = {
	type: "start" | "success" | "error" | "abort" | "unhandled" | "replaced";
	command: string;
	instanceId: string | undefined;
	payload?: unknown;
	result?: unknown;
	error?: unknown;
	reason?: AbortReason;
};

export type CommandListener = (event: CommandEvent) => void;
// #endregion

// #region Stores
export interface Transitions {
	/** Serializes a transition key; pair it with `has` / `on` on hot paths. */
	key(key: unknown): string;
	has(serializedKey: string): boolean;
	on(serializedKey: string, listener: () => void): Dispose;
	isExecuting(key: unknown): boolean;
	subscribe(key: unknown, listener: () => void): Dispose;
	/** Manual transitions, for work that does not go through a command. */
	start(key: unknown): void;
	done(key: unknown): void;
}

export interface Instances {
	/** Referentially stable until the domain changes. */
	get(domain: string): readonly Instance[];
	subscribe(domain: string, listener: () => void): Dispose;
}
// #endregion

// #region Command
export type CancelTarget = { instanceId?: string; lane?: string };

export type CommandOptions<TActions> = {
	/**
	 * Sync paths known up front. Without it, a sync action dispatched before any
	 * handler was ever registered for its path cannot be told apart from an
	 * async one and gets the async "unhandled" result (a rejected promise).
	 */
	sync?: readonly SyncPath<TActions>[];
};

export interface Command<TActions> {
	/** `actions.domain.action(payload, config)` is `dispatch("domain.action", ...)`. */
	readonly actions: TActions;
	readonly transitions: Transitions;
	readonly instances: Instances;

	/** Registers the handler of a command, replacing any previous one. */
	handle<TPath extends ActionPath<TActions>>(
		command: TPath,
		handler: HandlerOf<ActionAt<TActions, TPath>>,
		...config: HandleArgs<ActionAt<TActions, TPath>>
	): Dispose;

	dispatch<TPath extends ActionPath<TActions>>(
		command: TPath,
		...args: ActionArgs<ActionAt<TActions, TPath>>
	): ActionOutput<ActionAt<TActions, TPath>>;

	has(command: ActionPath<TActions>, target?: { instanceId?: string }): boolean;

	/**
	 * Aborts running and waiting work: of a command, narrowed by instance and/or
	 * lane, or of the whole bus when called without arguments. Returns how many
	 * calls were aborted.
	 */
	cancel(command?: ActionPath<TActions>, target?: CancelTarget): number;

	/** Observes every command. Costs nothing while no listener is attached. */
	on(listener: CommandListener): Dispose;
}
// #endregion
