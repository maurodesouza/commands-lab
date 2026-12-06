import type { AbortReason } from "./types";

/**
 * Rejection (or `signal.reason`) of a dispatch that did not run to completion
 * because the bus stopped it. It is never used for errors thrown by handlers.
 */
export class CommandAborted extends Error {
	override name = "CommandAborted";

	constructor(
		readonly reason: AbortReason,
		readonly command: string,
	) {
		super(`[command] ${command} aborted: ${reason}`);
	}
}

export const isAborted = (error: unknown): error is CommandAborted =>
	error instanceof CommandAborted;
