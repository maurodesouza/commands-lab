---
trigger: always_on
description: Use this rule when implementing command-driven architecture in the application.
---

# Command Architecture Rule

## Overview

This project uses a **command-based pattern** to centralize all application actions behind a single `actions` object with nested domains and strong observability. The system is framework-agnostic and can be invoked from anywhere (React components, JS modules, stores, etc.).

## Rule Scope

This is the official and only allowed pattern for command-driven communication in the project.

### Key Components

1. **Command System** (`/src/lib/command/`)
2. **Action Types** (`/src/lib/command/types.ts`)
3. **Global Actions** (`/src/lib/command/global.ts`)
4. **Command Bus** (`/src/lib/command/command-bus.ts`)
5. **Transitions Store** (`/src/lib/command/transitions-store.ts`)
6. **Instance Registry** (`/src/lib/command/instance-registry.ts`)

---

## 1. Defining Actions

### Global Actions

Define global action types in `src/lib/command/global.ts`:

```typescript
// /src/lib/command/global.ts
import type { Action, ScopedAction } from "./types";

export interface Actions {
  counter: {
    increment: Action;
    decrement: Action;
    reset: Action;
  };

  content: {
    show: ScopedAction<string>;
  };
}
```

- **Action**: Global command, no instance required
- **ScopedAction**: Instance-scoped command, requires `instanceId` at registration and dispatch

### Feature-Specific Actions (Optional)

For better organization, you can define action types within feature folders using module augmentation:

```typescript
// /src/features/pipeline/types.ts
import type { ScopedAction } from "@/lib/command/types";

declare module "#/lib/command/global" {
  interface Actions {
    pipeline: {
      save: ScopedAction<PipelineData>;
      update: {
        name: ScopedAction<string>;
      };
    };
  }
}
```

This allows you to keep action types close to the feature implementation while maintaining type safety.

---

## 2. Instantiation

Create a single instance of the command system:

```typescript
// /src/lib/command/index.ts
import { Command } from './command';

export const command = new Command();
export const actions = command.getActionsProxy();
```

---

## 3. Handles

Handlers must be registered through dedicated React Handle components.

A Handle is responsible for connecting one or more commands to the application logic.

### Handle Location

Handles must be placed according to their scope.

#### Global Handles

For commands that are not tied to a specific feature, use:

```text
src/components/handles/<handle-name>/<handle-name>.tsx
```

Example:

```text
src/components/handles/canvas-handle/canvas-handle.tsx
```

#### Feature Handles

For commands that belong to a specific feature, use:

```text
src/features/<feature>/components/handles/<handle-name>/<handle-name>.tsx
```

Example:

```text
src/features/pipeline/components/handles/pipeline-handle/pipeline-handle.tsx
```

Do not place Handle components in arbitrary locations.

### Handle Structure

A Handle must be a React component.

The command handler functions must be defined inside the component body, but outside the `useEffect`.

The `useEffect` is responsible only for registering and disposing the handlers.

Example:

```typescript
'use client';

import { useEffect } from 'react';

import { actions, command } from '#/lib/command';
import { canvasStore } from '#/stores/canvas-store';

export function CanvasHandle() {
  function handleCanvasClear() {
    canvasStore.sections = [];

    actions.panel.right.show('recommended-resources');
  }

  function handleCanvasSectionRemove(sectionId: string) {
    const index = canvasStore.sections.findIndex(
      section => section.id === sectionId,
    );

    if (index === -1) return;

    canvasStore.sections.splice(index, 1);
  }

  useEffect(() => {
    const disposes = [
      command.handle(
        'canvas.sections.clear',
        handleCanvasClear,
      ),
      command.handle(
        'canvas.section.remove',
        handleCanvasSectionRemove,
      ),
    ];

    return () => {
      disposes.forEach(dispose => dispose());
    };
  }, []);

  return null;
}
```

### Registration Rules

Each Handle component must:

1. Define handler functions inside the component body.
2. Keep handler functions outside the `useEffect`.
3. Register handlers inside `useEffect`.
4. Store all dispose functions.
5. Dispose every registered handler when the component unmounts.
6. Return `null` unless the Handle explicitly needs to render UI.

### Multiple Handlers

A single Handle component may register multiple related commands.

Group handlers that belong to the same domain or responsibility.

Example:

```typescript
useEffect(() => {
  const disposes = [
    command.handle('canvas.section.add', handleCanvasSectionAdd),
    command.handle('canvas.section.edit', handleCanvasSectionEdit),
    command.handle('canvas.section.remove', handleCanvasSectionRemove),
    command.handle('canvas.section.activate', handleCanvasSectionActivate),
    command.handle('canvas.sections.clear', handleCanvasSectionsClear),
  ];

  return () => {
    disposes.forEach(dispose => dispose());
  };
}, []);
```

Do not create a separate React component for every individual command unless there is a clear architectural reason.

### Handle Responsibilities

Handles should contain the application logic executed by commands.

They may:

* Read or update stores.
* Call other actions.
* Perform validation.
* Coordinate application behavior.
* Call parsers or domain utilities.
* Perform asynchronous operations.
* Trigger other commands.

Keep UI rendering outside Handles.

Handles are command adapters, not UI components.

### Scoped Handles

For instance-scoped commands, register the handler with the required `instanceId`.

Example:

```typescript
export function PipelineHandle({
  pipelineId,
}: {
  pipelineId: string;
}) {
  function handleNodeAdd(node: Node) {
    // implementation
  }

  useEffect(() => {
	const config =  {
        instanceId: pipelineId,
        meta: {
          	label: `Pipeline ${pipelineId}`,
        },
    }

    const dispose = command.handle(
      'pipeline.nodes.add',
      handleNodeAdd,
      config,
    );

    return dispose;
  }, [pipelineId]);

  return null;
}
```

The `instanceId` must represent the actual instance handled by the component.

### Mounting Handles

Handle components must be mounted somewhere in the application tree where they remain active for the lifetime of the commands they handle.

Do not register global commands directly inside arbitrary components when the Handle architecture applies.

Do not call `command.handle()` directly from event handlers, render functions, or arbitrary utility modules.

### Important

The standard pattern is:

```text
React Handle Component
        ↓
handler functions
        ↓
useEffect
        ↓
command.handle()
        ↓
dispose on unmount
```

This is the official pattern for registering command handlers in the project.

---

## 4. Dispatching Commands

### Unscoped Dispatch

```typescript
await actions.counter.increment();
await actions.counter.decrement();
await actions.counter.reset();
```

### Scoped Dispatch

```typescript
await actions.pipeline.nodes.add(
  { id: "n1", label: "Filter" },
  { instanceId: "pipeline-1" },
);
```

### Direct Dispatch

```typescript
await command.dispatch("counter.increment");
await command.dispatch("pipeline.nodes.add", payload, {
  instanceId: "pipeline-1",
});
```

---

## 5. Transitions

Track execution state for loading indicators:

### Using the React Hook (Recommended)

```typescript
import { useTransition } from '@/hooks/use-transition';

function CounterButton() {
  const isExecuting = useTransition(["counter.increment"]);

  return (
    <button onClick={() => actions.counter.increment()} disabled={isExecuting}>
      Increment
    </button>
  );
}
```

### Using the Store Directly

```typescript
import { TransitionStore } from '@/lib/command/transitions-store';

const transitions = TransitionStore.getInstance();

// Check if command is executing
const isExecuting = transitions.isExecuting("counter.increment");

// Custom transition key
await actions.counter.increment(undefined, {
  transition: ["custom-key"],
});

const isCustomExecuting = transitions.isExecuting(["custom-key"]);
```

---

## 6. Instance Registry

Discover registered instances for UI integration:

```typescript
import { InstanceRegistry } from '@/lib/command/instance-registry';

const registry = InstanceRegistry.getInstance();

// Get all instances for a domain
const pipelineInstances = registry.getInstances("pipeline");
// Returns: [{ id: "pipeline-1", label: "Main pipeline" }]
```

---

## Complete Example

```typescript
// Component with scoped command
function PipelineEditor({ pipelineId }: { pipelineId: string }) {
  const [nodes, setNodes] = useState<Node[]>([]);

  const addNode = useCallback(async (node: Node) => {
    setNodes((prev) => [...prev, node]);
  }, []);

  useEffect(() => {
    const dispose = command.handle("pipeline.nodes.add", addNode, {
      instanceId: pipelineId,
      meta: { label: `Pipeline ${pipelineId}` },
    });

    return () => dispose();
  }, [pipelineId, addNode]);

  const handleAddNode = () => {
    actions.pipeline.nodes.add(
      { id: crypto.randomUUID(), label: "New Node" },
      { instanceId: pipelineId },
    );
  };

  return <button onClick={handleAddNode}>Add Node</button>;
}
```

---

## Checklist

* [ ] Define global action types in `src/lib/command/global.ts`
* [ ] Define feature-specific action types using module augmentation (if needed)
* [ ] Register handlers with proper cleanup
* [ ] Use `instanceId` for scoped commands
* [ ] Dispatch commands via `actions` proxy or `command.dispatch`
* [ ] Use `useTransition` hook for loading states in React components
* [ ] Use instance registry for discovery (if needed)

---

## Best Practices

1. **Always cleanup handlers** - call dispose function on unmount
2. **Strong typing** - define payloads and returns in action types
3. **Global actions** - define in `src/lib/command/global.ts` for shared actions
4. **Feature-specific actions** - use module augmentation in feature folders for better organization
5. **Scoped commands** - use for domain-specific instances (editors, modals, etc.)
6. **Unscoped commands** - use for global actions (navigation, auth, etc.)
7. **Transitions** - track execution state for loading indicators
8. **Instance registry** - leverage for UI pickers and instance discovery
9. **Consistent naming** - use dotted paths (e.g., `domain.subdomain.action`)
