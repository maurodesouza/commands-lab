# Commands Lab (experimental)

Centralized actions API lab exploring how to model all application actions behind a single `actions` object with nested domains and strong observability.

## Overview

This repository is a personal laboratory to experiment with a unified, framework-agnostic actions API that can be invoked from anywhere (React components, JS modules, stores, etc.). The goals are:

- **Single entrypoint**: call actions as `actions.domain.action()` or `actions.domain.subdomain.action()`.
- **Traceability**: know when an action starts/finishes and whether it’s running (transitions/executing state).
- **Result retrieval**: actions can return any value from the handler.
- **Fast dispatch path**: support `actions.dispatch(command, payload, config?)` to plug into SSE/realtime easily.
- **Context support**: isolate multiple concurrent “contexts” (e.g., two pipeline editors) so actions for context A don’t affect B, while still allowing global calls from anywhere.

This is not a package or product. It’s a playground to evaluate API designs, ergonomics, and pitfalls.

## Versions

- **V1**: Proxy-based, scoped actions with a command bus and transition tracking. Solves centralized calls and basic traceability, but has clarity and scoping pitfalls.
- **V2**: Explicit per-instance scoping, instance discovery and strong typing. No cancellation, and slow under high-frequency updates.
- **V3**: The V2 API on a factory-based, dependency-free core: concurrency policies, cancellation, rate control, and a synchronous path for high-frequency updates.

<details>
  <summary>V1</summary>

#### Overview

The V1 prototype is under `src/lib/command/v1` and demonstrated by `src/components/v1` on the `/v1` route.

- **Core building blocks**
  - `CommandV1`, `CommandBusV1`: register handlers and dispatch commands.
  - `ActionsV1`: a Proxy that maps nested member access/calls to command names (e.g., `actionsV1.counter.increment()` → "counter.increment").
  - `TransitionStoreV1`: tracks in-flight executions so the UI can reflect loading states via `useTransitionV1`.
- **Examples**
  - Counter (`counter.increment`, `counter.decrement`, `counter.reset`).
  - Content (`content.show`).
  - Async demo with transitions and disabled UI while executing.

#### Issues

- **Hidden contexts**
  - Context IDs are internal to `CommandV1.scope()` and not discoverable or enumerable; you can’t tell which contexts exist.
- **Implicit scope in dispatch**
  - The Proxy composes command keys with the current scope. Calls that look global (e.g., `actions.content.show()`) may be scoped implicitly. In `src/components/v1/show-content`, TypeScript can suggest `actions.async.execute()`, but it won’t work from that context because the emitted command name is scope-prefixed.
- **Type/runtime mismatch**
  - The Proxy makes any nested property callable; TypeScript can suggest methods without a registered handler, leading to misleading affordances and runtime no-ops.
- **Unclear context ergonomics**
  - The API doesn’t make it obvious when you’re using a scoped vs global proxy, nor how to safely target multiple contexts from anywhere.
</details>

<details>
  <summary>V2</summary>

  #### Overview

  V2 introduces explicit per-instance scoping and stronger typing across the command system.

  - Explicit context via `instanceId` passed on registration (`handle`) and dispatch (for scoped commands)
  - Discoverable instances by domain through an `InstanceRegistry` (useful for UI pickers/lists)
  - Predictable transitions via a simple ref-count store (no abort/cancel semantics)
  - Same ergonomic, nested API through a Proxy-backed `actions` object

  Mental model: commands are named by dotted paths (e.g., `counter.increment`, `pipeline.nodes.add`). If a command is instance-scoped, you must register it with an `instanceId` and also dispatch with the same `instanceId` — the internal key becomes `${instanceId}:domain.path`.

  #### Examples

  Define the action surface (for docs’ examples):

  ```ts
  // Types are provided by the V2 module: Action and ScopedAction
  type Node = { id: string; label: string };

  export interface Actions {
    counter: {
      increment: Action;
      decrement: Action;
      reset: Action;
    };

    pipeline: {
      nodes: {
        add: ScopedAction<Node>;
      };
    };
  }
  ```

  Register handlers:

  ```ts
  // Unscoped command
  const disposeInc = command.handle("counter.increment", async () => {
    // business logic
  });

  // Scoped command — requires instanceId at registration
  const disposeAdd = command.handle(
    "pipeline.nodes.add",
    async (node) => {
      // `node` is strongly typed as Node
    },
    { instanceId: "pipeline-1", meta: { label: "Main pipeline" } },
  );

  // Type errors showcase
  command.handle(
    "pipeline.nodes.add",
    async (id: number) => {}, // TS Error: number is not assignable to Node
    { instanceId: "pipeline-1" },
  );

  command.handle("pipeline.nodes.add", async (node) => {});
  //                        ^ TS Error: instanceId is required for scoped commands
  ```

  Dispatching:

  ```ts
  // Unscoped
  await actions.counter.increment();

  // Scoped — requires instanceId at call site
  await actions.pipeline.nodes.add({ id: "n1", label: "Filter" }, {
    instanceId: "pipeline-1",
  });

  await actions.pipeline.nodes.add({ id: "n1", label: "Filter" });
  //                                 ^ TS Error: instanceId is required for scoped commands
  ```

  Notes:
  - This section omits instantiation for brevity; examples assume ready-to-use `command` and `actions`.
  - Strong typing for command paths and payloads is powered by utility types in `src/types/helpers.ts` and V2’s `types.ts`.

  #### V1 → V2: What changed

  - Scoping model
    - V1: implicit/hidden scope via `CommandV1.scope()` and proxy-composed keys
    - V2: explicit `instanceId` provided at registration and dispatch for scoped commands
  - Instance discovery
    - V1: no authoritative registry — contexts weren’t enumerable
    - V2: `InstanceRegistry` tracks instances per domain for UI integration
  - Transitions
    - V1: no cancellation (AbortController existed but unused); started transitions before handler lookup, risking leaked counts on unknown commands
    - V2: ref-counted keys for predictable “is executing” state, balanced start/done
  - Typing and DX
    - V1: Proxy could suggest callable paths without handlers; weaker guarantees
    - V2: strongly typed action paths/payloads; compiler enforces `instanceId` on scoped commands and payload types in `handle`/dispatch
  - Dispatch path
    - V2 ensures transition start only after a handler is found, preventing leaked counts for unknown commands

  #### Known issues / limitations

  - No async cancellation: you cannot cancel previous in-flight calls or enforce “keep latest” out of the box
  - Runtime contract: for scoped commands, the `instanceId` in `dispatch` must match the one in `handle` registration; otherwise it won’t resolve (key mismatch)
  - Potential future work: cancellation tokens, coalescing/dedup per transition key, policy layers (e.g., keep-latest) — delivered in V3
</details>

<details>
  <summary>V3</summary>

  #### Overview

  V3 keeps the V2 API (`command.handle`, `command.dispatch`, the `actions` proxy, `Action` / `ScopedAction`, `instanceId`, `meta`, `transition`) and removes its limits: overlapping calls follow a declared policy, any call can be cancelled, and high-frequency updates have a synchronous path.

  - `src/lib/command/v3/core/`: the bus. Framework-agnostic, zero dependencies, no imports outside the folder.
  - `src/lib/command/v3/react/`: React bindings (`useHandle`, `useTransition`, `useInstances`). Imports only `react` and the core.
  - `src/lib/command/v3/index.ts` + `global.ts`: the lab's own bus (`commandV3`, `actionsV3`) and its `ActionsV3` interface.
  - Demo on the `/v3` route (`src/components/v3`): counter, scoped content, a playground with one card per concurrency policy, and a color picker compared against V2.

  Mental model: a bus is created by a factory (`createCommand<Actions>()`), not a singleton. An action is either **async** (`Action`, `ScopedAction`: returns a promise, tracked by transitions, subject to policies) or **sync** (`SyncAction`, `ScopedSyncAction`: the handler runs in the caller's stack and its value is returned directly).

  #### Examples

  Define the action surface and create the bus:

  ```ts
  import { createCommand, type Action, type ScopedAction, type SyncAction } from "#/lib/command/v3/core";
  import { createCommandHooks } from "#/lib/command/v3/react";

  type Node = { id: string; label: string };

  export interface Actions {
    counter: { increment: Action };
    search: { run: Action<string, string[]> };          // payload, result
    pipeline: { nodes: { add: ScopedAction<Node> } };
    color: { preview: SyncAction<string> };
  }

  export const command = createCommand<Actions>({ sync: ["color.preview"] });
  export const actions = command.actions;
  export const { useHandle, useTransition, useInstances } = createCommandHooks(command);
  ```

  Register handlers. Outside React, `command.handle` returns a dispose; in React, `useHandle` registers once, always calls the latest closure and disposes on unmount:

  ```tsx
  // Anywhere
  const dispose = command.handle("counter.increment", async () => {
    // business logic
  });

  // In a component: no useCallback, no cleanup code
  useHandle("pipeline.nodes.add", (node) => setNodes([...nodes, node]), {
    instanceId: "pipeline-1",
    meta: { label: "Main pipeline" },
  });

  // Handlers receive a context; the signal aborts when the call is cancelled
  useHandle(
    "search.run",
    async (term, { signal }) => {
      const response = await fetch(`/api/search?q=${term}`, { signal });
      return response.json();
    },
    { concurrency: "latest", debounce: 300 },
  );

  // Sync actions are registered with sync: true (enforced by the types)
  useHandle("color.preview", (color) => setColor(color), { sync: true });
  ```

  Dispatch:

  ```ts
  await actions.counter.increment();
  await actions.pipeline.nodes.add({ id: "n1", label: "Filter" }, { instanceId: "pipeline-1" });

  const results = await actions.search.run("command bus"); // string[]

  actions.color.preview("#ff0000"); // runs now, returns the handler's value

  command.dispatch("search.run", "command bus"); // same signature as the action
  ```

  The compile errors of V2 are kept (`instanceId` required for scoped commands, payload types checked in `handle` and dispatch) and extended: `sync: true` is required for sync actions and rejected for async ones, and policy options are rejected on sync actions.

  #### Concurrency

  What happens when a command is called while a previous call is still running is declared with `concurrency`, on `handle` (default for the command) or on a dispatch (override for that call):

  | Policy | A call arrives while the lane is busy | Also known as |
  | --- | --- | --- |
  | `parallel` (default) | Runs alongside the others (V2 behavior) | mergeMap |
  | `latest` | Aborts everything running and waiting, then runs | switchMap, takeLatest |
  | `drop` | Is rejected; the running call continues | exhaustMap, takeLeading |
  | `queue` | Waits its turn; one at a time, in order | concatMap |
  | `queue-latest` | One running plus one waiting; a newer call replaces the waiting one | keepLatest |
  | `share` | Does not run again; receives the result of the run in flight | dedupe |

  **Lanes.** A policy arbitrates the calls of one lane. By default a lane is one command (per `instanceId`). `lane` on `handle` changes that:

  ```ts
  // latest per entity: saving todo 1 never cancels the save of todo 2
  command.handle("todo.save", save, { concurrency: "latest", lane: (todo) => todo.id });

  // one lane for two commands: save and reset of a form never overlap
  command.handle("form.save", save, { concurrency: "queue", lane: "form" });
  command.handle("form.reset", reset, { concurrency: "queue", lane: "form" });
  ```

  **Cancellation.** A call that the bus stops rejects with `CommandAborted`, whose `reason` says why:

  | Reason | Cause |
  | --- | --- |
  | `superseded` | Replaced by a newer call (`latest`, `queue-latest`, `debounce`, `throttle`) |
  | `dropped` | Rejected by `drop` |
  | `cancelled` | `command.cancel(...)` |
  | `disposed` | Its handler was disposed or replaced |
  | `timeout` | The handler took longer than `timeout` |
  | `signal` | The caller's `signal` aborted |
  | `unhandled` | No handler is registered |

  ```ts
  command.cancel("search.run");                               // one command
  command.cancel("pipeline.nodes.add", { instanceId: "p1" }); // one instance
  command.cancel(undefined, { lane: "form" });                // one lane
  command.cancel();                                           // everything

  actions.search.run("a", { signal: controller.signal, timeout: 5000 });

  try {
    const results = await actions.search.run(term);
    render(results); // never runs for a superseded call
  } catch (error) {
    if (!isAborted(error)) throw error;
  }
  ```

  These rejections are marked as handled by the bus: a fire-and-forget call (`onClick={() => actions.search.run(term)}`) that gets aborted is silent. Errors thrown by handlers are not: they reject normally, including a handler that fails because a command it awaited was aborted.

  The caller's promise settles at cancellation time. The handler is told through `signal`; whatever it returns or throws afterwards is ignored.

  **Rate control.** `debounce: ms` runs only the last call after a pause. `throttle: ms | "frame"` runs the first call at once and the last one when the window (or animation frame) ends. Calls discarded on the way reject with `superseded`. With a `lane` function, each lane has its own timer. Rate options given on a dispatch replace the handler's. The gate runs before the policy, so `{ debounce: 300, concurrency: "latest" }` is the usual pair for search-as-you-type and autosave.

  **Transitions.** `useTransition(key)` is true from the moment a call is accepted (time spent debounced or queued included) until its promise settles, and turns false at cancellation time. The default key is `[command]`, or `[command, instanceId]` for scoped commands; `transition: [...]` overrides it and `transition: false` skips tracking.

  #### High-frequency updates

  Why a color picker lagged on V2, measured on the V2 source:

  - every dispatch allocated a `Proxy` per path segment, split and joined the command string, and logged to the console in development;
  - every dispatch notified **all** transition subscribers twice, and each of them ran `JSON.stringify` on its key on every snapshot read;
  - every handler had to be `async`, so every update was a promise.

  V3 answers with two tools:

  - **Sync actions** for the update that must be instant. The dispatch is a map lookup plus the handler call: no promise, no transition, no bookkeeping.
  - **Rate control and `latest`** for the expensive part that can wait.

  The color picker recipe (see `src/components/v3/color-picker`):

  ```tsx
  useHandle("color.preview", (color) => setColor(color), { sync: true });

  useHandle("color.commit", (color, { signal }) => api.saveColor(color, { signal }), {
    concurrency: "latest",
    debounce: 300,
  });

  function onChange(color: string) {
    actions.color.preview(color); // same frame as the input event
    actions.color.commit(color);  // once, after the drag pauses
  }
  ```

  When the handler itself is too heavy to run on every event, make the action async with `throttle: "frame"`: at most one run per frame, always with the last payload.

  #### Numbers

  Intel Core i7-10700F, Node 26, `pnpm bench` (`vitest bench`, no transition subscribers, no logging):

  | Dispatch | ops/s | vs. direct call |
  | --- | ---: | ---: |
  | Direct function call | 23,900,000 | 1x |
  | V3 sync action through `actions` | 7,000,000 | 3.4x slower |
  | V3 async action through `actions` | 2,600,000 | 9.2x slower |
  | V2 action through `actionsV2` | 1,090,000 | 22x slower |

  `/v3` color picker, production build, headless Chrome, 120 changes with 300 unrelated transition subscribers mounted: **120 to 160 µs** per dispatch on V2 against **under 20 µs** on V3 sync, across runs. The V2 cost grows with the number of subscribers; the V3 cost does not.

  Size, minified + gzip (`pnpm size`): core **3.02 kB**, React bindings **0.37 kB**, no dependencies.

  #### V2 → V3: What changed

  - Creation
    - V2: module singletons (`commandV2`, `TransitionStoreV2.getInstance()`), types tied to a global interface
    - V3: `createCommand<Actions>()`; every bus owns its handlers, transitions, instances and listeners
  - Overlapping calls
    - V2: always parallel, nothing can be cancelled
    - V3: six policies, lanes, `command.cancel`, caller `signal`, `timeout`, `debounce`, `throttle`
  - Handlers
    - V2: `(payload) => Promise<T>`, registered in `useEffect` with manual dispose
    - V3: `(payload, { signal, command, instanceId }) => T | Promise<T>`; `useHandle` in React
  - High frequency
    - V3: `SyncAction` / `ScopedSyncAction`
  - Observability
    - V2: `console.info` inside the bus
    - V3: `command.on(listener)` with `start`, `success`, `error`, `abort`, `unhandled` and `replaced` events; free while nothing listens. A listener or subscriber that throws is reported as an unhandled rejection and never breaks a command

  Behavior changes to know when moving from V2:

  - Dispatching a command with no handler rejects with a handled `CommandAborted` (`reason: "unhandled"`) instead of resolving `undefined`. Fire-and-forget calls stay silent; `await`ing callers no longer continue with a value that does not exist. Sync actions return `undefined`.
  - Registering a handler for a command that already has one replaces it (V2 kept the first one). The dispose of the replaced registration does nothing.
  - The default transition key of a scoped command is `[command, instanceId]` (V2 exposed its internal `"instanceId:command"` string).
  - Disposing a handler aborts its calls in flight.

  #### V2 audit findings

  What a review of V2 found beyond its listed limitations, and where V3 stands:

  | V2 | V3 |
  | --- | --- |
  | `actions` creates a new `Proxy` on every property access | One proxy per path, cached |
  | Command key built with `split` / `join` on every dispatch | Map lookups by command and `instanceId`; no string is built |
  | `console.info` on every dispatch in development, inside the bus | The core never logs; `command.on` |
  | Two notifications to every transition subscriber per dispatch; `JSON.stringify` on every snapshot read | Subscriptions per key, notified only when that key starts or stops executing; the key is serialized once |
  | Handlers and dispatch are always async | Handlers may be sync; sync actions return their value directly |
  | Singletons: no isolated tests, state shared between server requests | Factory |
  | Types tied to the global `ActionsV2` interface | Generic over any action surface |
  | `command.dispatch` types its result as the payload type and does not require `instanceId` | `dispatch` has the exact signature of the action |
  | A second `handle` for the same command keeps the old handler and returns a no-op dispose | Replaces, emits `replaced` |
  | Any dispose removes whichever handler is registered | Disposes are tied to their own registration |
  | The instance registry drops an instance when the first of its handlers is disposed, and overwrites its label | Ref-counted per instance; metadata kept |
  | A single-segment command silently ignores `instanceId` | Scoped like any other |
  | The default transition key leaks the internal key format | `[command]` / `[command, instanceId]` |
  | Handlers get no context | `signal`, `command`, `instanceId` |
  | A dispatch with no handler resolves `undefined` against its declared type | Rejects with a handled `CommandAborted`; `command.has()` |
  | `await actions.domain.action` (missing parentheses) never settles: the proxy answers `then` | Proxy nodes are not thenables |
  | Hooks have no server snapshot: a component using `useTransitionV2` fails server rendering and falls back to the client | `getServerSnapshot` provided |
  | The bus depends on Vite (`import.meta.env`) | No environment access |
  | No tests | 87 tests: behavior, types, re-entrancy, hooks and the samples of this README |
  | Demo handlers need `useCallback`; `AsyncV2.Handler` never disposes | `useHandle` |

  #### Loose ends

  Nothing from the V2 limitations or from the audit is left open. What remains are properties of the platform, each with its way out:

  - **A running handler cannot be interrupted.** JavaScript has no way to stop a function. Cancelling means: the `signal` aborts, the caller's promise rejects immediately, and the handler's late result is ignored. A handler that ignores `signal` keeps doing its work to the end.
  - **Awaiting an aborted call throws.** The bus silences the promise it returns, not promises derived from it. `onClick={async () => { await actions.save(); toast(); }}` under `drop` reports an unhandled rejection for the outer function when the call is dropped. The continuation correctly does not run; catch with `isAborted` when awaiting, or do not await.
  - **A rate-limited action cannot be sync.** Debounce and throttle defer the call, so there is no value to return in the caller's stack. Use a sync action for the instant part and an async one for the deferred part.
  - **Sync paths should be declared in `createCommand({ sync })`.** The bus has no runtime schema: a sync action dispatched before any handler was ever registered for its path can only be recognized as sync if it was declared. Undeclared, that first call returns a handled rejected promise instead of `undefined`.
  - **`useHandle` reads its options when it registers** (mount, or a change of command or `instanceId`). Changing `concurrency`, `debounce` or `meta` between renders has no effect; the handler function itself is always the latest.
  - **One handler per command and instance.** Registering again replaces the previous handler, and the replaced one does not come back when the newer is disposed. Two components mounted at once for the same command and `instanceId` are a bug in the application; the `replaced` event points at it.
  - **Size.** The core is 3.02 kB gzip: 22 bytes over the 3 kB that was budgeted and above the 2 kB that was aimed for. The last bytes went into surviving listeners and handlers that re-enter the bus. Going lower means dropping policies or giving up readable internals.

  #### npm readiness

  `core/` and `react/` are liftable as they are: no dependency, no import outside their folders, no environment access, ES2022. What packaging still needs: a package manifest with `exports` for the core and the React entry (`react` as an optional peer dependency), a declaration build, and moving the tests along.
</details>
