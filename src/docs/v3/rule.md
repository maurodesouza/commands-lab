---
trigger: always_on
description: Use this rule when implementing command-driven architecture in the application (Command Bus V3).
---

# Command Architecture

## Overview

The command system is located in `/src/lib/command/`.

This is the standard pattern for application commands and actions.

### Rules

* `domain-handle` and `domain-actions` belong together in the same domain/subdomain folder.
* Global `Actions` must remain empty. **Do not add application-specific actions directly to the global interface. Extend it through module augmentation from the feature/domain that owns the action.**
* `command`, `actions` and the hooks (`useHandle`, `useTransition`, `useInstances`) are already created. **Never create another bus.**
* Use `ScopedAsyncAction` when an action belongs to a specific instance/context.
* Use `AsyncAction` when an action is global.
* Use `SyncAction` / `ScopedSyncAction` only for high-frequency updates that must apply in the same frame (dragging, sliders, color pickers, pointer tracking).
* Register handlers through Handle components, with `useHandle`.
* **Prefer dispatching through the `actions` proxy.**
* **Direct `command.dispatch()` should only be used when the event arrives from an external/realtime/AI trigger and there is no `actions` proxy context available.**
* Declare how overlapping calls behave (`concurrency`) on the handler of every command that calls an API.
* Pass `signal` to every `fetch` (or other cancellable work) inside a handler.

## Good to Know

### Dispatching Commands

Commands are normally dispatched through the `actions` proxy:

```typescript
actions.domain.action(payload);
```

For scoped actions, provide the instance/context required by the action.

```typescript
actions.domain.action(payload, { instanceId: "instance-1" });
```

Async actions return a promise with the handler's result. Sync actions return the handler's value directly.

### Direct Dispatch

`command.dispatch()` is an exception to the normal dispatching pattern.

Use it only when a command is triggered by an external event where there is no natural `actions` proxy call, such as:

* realtime events
* WebSocket events
* server events
* AI/tool triggers
* other external event sources

Example:

```typescript
command.dispatch("chat.messages.receive", payload); // Global
command.dispatch("chat.messages.receive", payload, { instanceId: "instance-1" }); // Scoped
```

Do **not** use direct dispatch simply because it is shorter or more convenient. Application code should normally dispatch through the `actions` proxy.

### Concurrency

Choose the policy by answering: *what should happen when this command is called again before the previous call finished?*

| Answer | Policy |
| --- | --- |
| Both should run | `parallel` (default) |
| Only the newest matters (search, filters, autosave) | `latest` |
| Ignore the new call (submit buttons, payments) | `drop` |
| Run them one after the other (ordered mutations) | `queue` |
| Run one more time with the newest data when the current finishes | `queue-latest` |
| It is the same request; reuse the one in flight (loading a resource) | `share` |

```typescript
useHandle("search.run", handleSearch, { concurrency: "latest", debounce: 300 });
```

Use `lane` when the policy must apply per entity, or across commands:

```typescript
useHandle("todo.save", handleSave, { concurrency: "latest", lane: (todo) => todo.id });
```

### Cancellation

A call stopped by the bus rejects with `CommandAborted`. Fire-and-forget calls need nothing. When awaiting a command that can be aborted, guard with `isAborted`:

```typescript
try {
  const result = await actions.domain.action(payload);
} catch (error) {
  if (!isAborted(error)) throw error;
}
```

Cancel from outside with `command.cancel("domain.action")`, optionally narrowed with `{ instanceId }` or `{ lane }`.

### High-Frequency Updates

Split the interaction in two actions: a sync one for what the user must see immediately and an async one, debounced, for what can wait.

```typescript
actions.color.preview(color); // SyncAction: applied in the same frame
actions.color.commit(color);  // AsyncAction with { concurrency: "latest", debounce: 300 }
```

Never `await`, call an API or start a transition from a sync handler.

### Transitions Store

Use `useTransition` to track asynchronous command execution:

```typescript
const isLoading = useTransition(["my", "key"]);
actions.domain.action(payload, { transition: ["my", "key"] });
```

Without a `transition`, the key is `["domain.action"]`, or `["domain.action", instanceId]` for scoped actions. Time spent queued or debounced counts as executing.

### Instance Registry

Use `useInstances` when the application needs to discover existing instances of a domain.

For example, if multiple pipelines can be mounted at the same time:

```typescript
const pipelines = useInstances("pipeline");
```

Example result:

```typescript
[
  { id: "pipeline-1", label: "Main Pipeline", meta: { label: "Main Pipeline" } },
  { id: "pipeline-2", label: "Secondary Pipeline", meta: { label: "Secondary Pipeline" } },
]
```

Outside React, read `command.instances.get("pipeline")`.

**Do not use the Instance Registry for normal command dispatching.** It is for instance discovery/integration, not for replacing the `actions` proxy.

## Implementation Checklist

* [ ] Define the context.
* [ ] Create the domain/subdomain folder containing `domain-actions.ts` and `domain-handle.tsx`.
* [ ] Define the action types (`AsyncAction`, `ScopedAsyncAction`, `SyncAction`, `ScopedSyncAction`).
* [ ] Register handlers in the Handle with `useHandle`.
* [ ] Declare `concurrency` (and `debounce` / `throttle` / `timeout` when needed) for commands that call an API.
* [ ] Dispatch commands through the `actions` proxy.
* [ ] Use direct `command.dispatch()` only for external/realtime/AI triggers.
* [ ] Use `useTransition` for asynchronous state when needed.
* [ ] Use `useInstances` for instance discovery when needed.

## 1. Defining the Context

The context determines **where the command belongs** and **which instances it controls**.

Ask: *Who owns or uses this context?*

### Shared application context

If the context is generic and can be used anywhere, place it under:

```text
src/components/handles/<domain>/
```

Example:

```text
src/components/handles/modal/
```

A modal is a shared application concept.

### Feature context

If the context belongs to an application feature, place it under:

```text
src/features/<feature>/components/handles/<domain>/
```

Example:

```text
src/features/chatbot/components/handles/messages/
```

The chatbot is globally accessible, but it is still a feature of the application.

### Instance-specific context

If multiple independent instances can exist simultaneously, the context belongs to the feature/domain that owns those instances.

Example:

```text
src/features/dashboard/components/handles/filters/
```

Multiple dashboards can exist on the screen, so their commands may require a scoped instance.

## 2. Defining Actions

### Scoped Action

Use `ScopedAsyncAction` when the command operates on a specific instance/context.

```typescript
// /src/features/pipeline/types.ts

import type { ScopedAsyncAction } from "#/lib/command";

export type AddPipelinePayload = {};

declare module "#/lib/command/global" {
  interface Actions {
    pipeline: {
      add: ScopedAsyncAction<AddPipelinePayload>;
    };
  }
}
```

### Global Action

Use `AsyncAction` when the command does not belong to a specific instance. The second type argument is the result.

```typescript
// /src/features/modal/types.ts

import type { AsyncAction } from "#/lib/command";

export type OpenModalPayload = {};

declare module "#/lib/command/global" {
  interface Actions {
    modal: {
      open: AsyncAction<OpenModalPayload>;
      close: AsyncAction;
      confirm: AsyncAction<ConfirmPayload, boolean>;
    };
  }
}
```

### Sync Action

Use `SyncAction` (or `ScopedSyncAction`) for high-frequency updates. Register its handler with `{ sync: true }`; the bus itself is never changed.

```typescript
// /src/features/theme/types.ts

import type { SyncAction } from "#/lib/command";

declare module "#/lib/command/global" {
  interface Actions {
    theme: {
      preview: SyncAction<string>;
    };
  }
}
```

**Do not modify the global action interface directly. Extend it through module augmentation.**

## 3. Defining a Handle

A Handle is responsible for registering commands and executing their application logic.

Handler functions are defined inside the component and registered with `useHandle`. There is no `useEffect`, no `useCallback` and no dispose to write: the hook registers once, always calls the latest function and disposes on unmount.

```typescript
export function ModalHandle() {
  const [Content, setContent] = useState()

  function handleOpenModal(payload: OpenModalPayload) {
    // implementation
  }

  useHandle("modal.open", handleOpenModal);

  return (
    <Modal>
      {Content}
    </Modal>
  );
}
```

Scoped example, calling an API:

```typescript
export function PipelineHandle() {
  const { instanceId } = useContext()

  async function handleAddPipeline(payload: AddPipelinePayload, { signal }: HandlerContext) {
    await api.pipelines.add(payload, { signal });
  }

  useHandle("pipeline.add", handleAddPipeline, { instanceId, concurrency: "queue" });

  return null;
}
```

Sync example:

```typescript
useHandle("theme.preview", (color) => setColor(color), { sync: true });
```

Rules:

* Handler functions stay inside the `component`.
* Register with `useHandle`; use `command.handle()` only outside React, and dispose what it returns.
* One command has one handler per instance: registering again replaces the previous one.
* A Handle may register multiple related commands.
* The options of `useHandle` (`concurrency`, `debounce`, ...) are read when it registers; do not compute them from state.

## Final Check

Before implementing a command:

* Is the context correctly scoped?
* Should the action be `AsyncAction`, `ScopedAsyncAction` or a sync one?
* Does the action belong to a domain/feature rather than global code?
* Is there already an existing `command` and `actions` instance?
* What happens when it is called twice? Is `concurrency` declared?
* Does the handler pass `signal` to its cancellable work?
* Should this use the `actions` proxy?
* Is direct dispatch justified by an external/realtime/AI trigger?
* Does the UI need a transition state?
* Does the application actually need instance discovery?
