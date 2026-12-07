import { bench, describe } from "vitest";
import { actionsV2, commandV2 } from "#/lib/command/v2";
import { createCommand } from "./bus";
import type { AsyncAction, SyncAction } from "./types";

type BenchActions = {
	color: { change: SyncAction<string>; save: AsyncAction<string> };
};

let sink = "";
void sink;
const handler = (color: string) => {
	sink = color;
};

const { actions, handle } = createCommand<BenchActions>();
handle("color.change", handler, { sync: true });
handle("color.save", handler);

// V2 logs every dispatch in development; benchmarks run outside that mode.
commandV2.handle("counter.increment", async () => {
	sink = "v2";
});

describe("dispatch", () => {
	bench("direct function call", () => {
		handler("#fff");
	});

	bench("V3 sync action through actions", () => {
		actions.color.change("#fff");
	});

	bench("V3 async action through actions", () => {
		actions.color.save("#fff");
	});

	bench("V2 action through actionsV2", () => {
		actionsV2.counter.increment();
	});
});
