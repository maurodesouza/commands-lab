import { useRef, useState } from "react";
import { twc } from "react-twc";
import {
	actionsV3,
	type Concurrency,
	commandV3,
	isAborted,
	useHandleV3,
	useTransitionV3,
} from "#/lib/command/v3";
import { sleep } from "#/utils/sleep";

const Grid = twc.div`grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 w-full`;

const Card = twc.div`flex flex-col gap-2 border-2 border-gray-200 p-4 rounded`;

const Row = twc.div`flex gap-2 items-center`;

const Button = twc.button`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600`;

const CancelButton = twc.button`px-4 py-2 bg-red-500 text-white rounded hover:bg-red-600 disabled:opacity-50 disabled:cursor-not-allowed`;

const Log = twc.ol`h-40 overflow-y-auto text-sm font-mono bg-gray-50 border border-gray-200 rounded p-2`;

const REQUEST_MS = 2000;

const POLICIES: { policy: Concurrency; description: string }[] = [
	{ policy: "parallel", description: "Every call runs alongside the others." },
	{ policy: "latest", description: "A new call aborts the one in flight." },
	{ policy: "drop", description: "New calls are rejected while one runs." },
	{ policy: "queue", description: "One at a time, in arrival order." },
	{
		policy: "queue-latest",
		description: "One running, one waiting: the newest call.",
	},
	{ policy: "share", description: "New calls join the run in flight." },
];

function Policy(props: { policy: Concurrency; description: string }) {
	const { policy, description } = props;
	const [log, setLog] = useState<string[]>([]);
	const calls = useRef(0);

	const isExecuting = useTransitionV3(["request.run", policy]);
	const write = (line: string) => setLog((previous) => [...previous, line]);

	// One instance of the same command per card, each with its own policy.
	useHandleV3(
		"request.run",
		async (call, { signal }) => {
			write(`#${call} started`);
			await sleep(REQUEST_MS, signal);
			return `#${call} resolved`;
		},
		{ instanceId: policy, concurrency: policy, meta: { label: policy } },
	);

	function run() {
		const call = ++calls.current;

		actionsV3.request.run(call, { instanceId: policy }).then(write, (error) => {
			write(
				isAborted(error)
					? `#${call} aborted (${error.reason})`
					: `#${call} failed`,
			);
		});
	}

	return (
		<Card>
			<Row className="justify-between">
				<strong className="font-mono">{policy}</strong>
				<span className={isExecuting ? "text-amber-600" : "text-gray-400"}>
					{isExecuting ? "executing" : "idle"}
				</span>
			</Row>
			<p className="text-sm text-gray-600">{description}</p>
			<Row>
				<Button type="button" onClick={run}>
					Run ({REQUEST_MS / 1000}s)
				</Button>
				<CancelButton
					type="button"
					disabled={!isExecuting}
					onClick={() =>
						commandV3.cancel("request.run", { instanceId: policy })
					}
				>
					Cancel
				</CancelButton>
				<button
					type="button"
					className="text-sm text-gray-500 underline"
					onClick={() => setLog([])}
				>
					Clear
				</button>
			</Row>
			<Log>
				{log.map((line, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: append-only log
					<li key={index}>{line}</li>
				))}
			</Log>
		</Card>
	);
}

export function ConcurrencyPlayground() {
	return (
		<Grid>
			{POLICIES.map((item) => (
				<Policy key={item.policy} {...item} />
			))}
		</Grid>
	);
}
