import { dev } from "#/utils/dev";
import { createCommand } from "./core";
import type { ActionsV3 } from "./global";
import { createCommandHooks } from "./react";

export * from "./core";
export type { ActionsV3 } from "./global";

export const commandV3 = createCommand<ActionsV3>({ sync: ["color.preview"] });

export const actionsV3 = commandV3.actions;

export const {
	useHandle: useHandleV3,
	useTransition: useTransitionV3,
	useInstances: useInstancesV3,
} = createCommandHooks(commandV3);

// The core never logs. In development, surface what usually signals a bug.
dev.run(() =>
	commandV3.on((event) => {
		if (event.type === "unhandled" || event.type === "replaced")
			console.warn(`[command ${event.type}]: ${event.command}`, event);
		else if (event.type === "error")
			console.error(`[command error]: ${event.command}`, event.error);
	}),
);
