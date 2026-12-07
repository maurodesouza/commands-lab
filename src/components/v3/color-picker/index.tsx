import { useEffect, useRef, useState } from "react";
import { twc } from "react-twc";
import { useTransitionV2 } from "#/hooks/v2/use-transition";
import type { Action } from "#/lib/command/v2";
import { actionsV2, commandV2 } from "#/lib/command/v2";
import {
	actionsV3,
	isAborted,
	useHandleV3,
	useTransitionV3,
} from "#/lib/command/v3";
import { sleep } from "#/utils/sleep";

// The V2 baseline needs an action of its own; V2 actions are extended through
// module augmentation, so the V2 source stays untouched.
declare module "#/lib/command/v2/global" {
	interface ActionsV2 {
		color: {
			change: Action<string>;
		};
	}
}

const Card = twc.div`flex flex-col gap-3 border-2 border-gray-200 p-4 rounded w-80`;

const Swatch = twc.div`h-16 w-full rounded border border-gray-300`;

const Stats = twc.dl`grid grid-cols-2 gap-x-4 text-sm font-mono`;

const INITIAL_COLOR = "#3b82f6";
const OBSERVERS = 300;
const COMMIT_DEBOUNCE_MS = 300;
const COMMIT_REQUEST_MS = 400;

type Meter = { dispatches: number; time: number };

/** Measures the time spent inside a dispatch call. */
function useMeter() {
	const meter = useRef<Meter>({ dispatches: 0, time: 0 });

	function measure(dispatch: () => void) {
		const start = performance.now();
		dispatch();
		meter.current.time += performance.now() - start;
		meter.current.dispatches++;
	}

	return [meter.current, measure] as const;
}

function Meter(props: { meter: Meter; children?: React.ReactNode }) {
	const { dispatches, time } = props.meter;
	const average = dispatches ? (time / dispatches) * 1000 : 0;

	return (
		<Stats>
			<dt>dispatches</dt>
			<dd>{dispatches}</dd>
			<dt>avg dispatch</dt>
			<dd>{average.toFixed(1)} µs</dd>
			{props.children}
		</Stats>
	);
}

function Inputs(props: { color: string; onChange: (color: string) => void }) {
	const { color, onChange } = props;
	const hue = hueOf(color);

	return (
		<>
			<input
				type="color"
				className="h-10 w-full cursor-pointer"
				value={color}
				onChange={(event) => onChange(event.target.value)}
			/>
			<input
				type="range"
				min={0}
				max={359}
				value={hue}
				onChange={(event) => onChange(fromHue(Number(event.target.value)))}
			/>
		</>
	);
}

/**
 * Stand-ins for the rest of an app: components watching unrelated transitions.
 * V2 notifies every one of them on every dispatch; V3 notifies none.
 */
function Observers(props: { useTransition: (key: unknown[]) => boolean }) {
	return Array.from({ length: OBSERVERS }, (_, index) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: static list
		<Observer key={index} index={index} useTransition={props.useTransition} />
	));
}

function Observer(props: {
	index: number;
	useTransition: (key: unknown[]) => boolean;
}) {
	props.useTransition(["observer", props.index]);
	return null;
}

function V2() {
	const [color, setColor] = useState(INITIAL_COLOR);
	const [isMounted, setIsMounted] = useState(false);
	const [meter, measure] = useMeter();

	useEffect(() => {
		// useTransitionV2 has no server snapshot and cannot render on the server,
		// so its subscribers only mount in the browser.
		setIsMounted(true);

		return commandV2.handle("color.change", async (next) => {
			setColor(next);
		});
	}, []);

	return (
		<Card>
			<strong>V2: async action</strong>
			<p className="text-sm text-gray-600">
				Every change is a promise, two notifications to all {OBSERVERS}{" "}
				transition subscribers and, in development, a console log.
			</p>
			<Swatch style={{ backgroundColor: color }} />
			<Inputs
				color={color}
				onChange={(next) => measure(() => actionsV2.color.change(next))}
			/>
			<Meter meter={meter} />
			{isMounted && <Observers useTransition={useTransitionV2} />}
		</Card>
	);
}

function V3(props: { id: string; persist?: boolean }) {
	const { id, persist } = props;
	const [color, setColor] = useState(INITIAL_COLOR);
	const [saved, setSaved] = useState<string>();
	const [aborted, setAborted] = useState(0);
	const [meter, measure] = useMeter();

	const isSaving = useTransitionV3(["color.commit", id]);

	useHandleV3("color.preview", (next) => setColor(next), {
		sync: true,
		instanceId: id,
	});

	useHandleV3(
		"color.commit",
		async (next, { signal }) => {
			await sleep(COMMIT_REQUEST_MS, signal);
			setSaved(next);
			return next;
		},
		{ instanceId: id, concurrency: "latest", debounce: COMMIT_DEBOUNCE_MS },
	);

	function onChange(next: string) {
		measure(() => actionsV3.color.preview(next, { instanceId: id }));

		if (persist)
			actionsV3.color.commit(next, { instanceId: id }).catch((error) => {
				if (isAborted(error)) setAborted((count) => count + 1);
			});
	}

	return (
		<Card>
			<strong>
				V3: sync action{persist ? " + debounced latest commit" : ""}
			</strong>
			<p className="text-sm text-gray-600">
				{persist
					? "The preview is instant; saving waits for a pause and only the last color is persisted."
					: "A map lookup and the handler call, in the same stack as the input event."}
			</p>
			<Swatch style={{ backgroundColor: color }} />
			<Inputs color={color} onChange={onChange} />
			<Meter meter={meter}>
				{persist && (
					<>
						<dt>saved</dt>
						<dd>{isSaving ? "saving..." : (saved ?? "-")}</dd>
						<dt>commits aborted</dt>
						<dd>{aborted}</dd>
					</>
				)}
			</Meter>
			<Observers useTransition={useTransitionV3} />
		</Card>
	);
}

function hueOf(hex: string) {
	const [r, g, b] = [1, 3, 5].map(
		(i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255,
	);
	const max = Math.max(r, g, b);
	const delta = max - Math.min(r, g, b);
	if (!delta) return 0;

	const hue =
		max === r
			? ((g - b) / delta) % 6
			: max === g
				? (b - r) / delta + 2
				: (r - g) / delta + 4;

	return Math.round((hue * 60 + 360) % 360);
}

function fromHue(hue: number) {
	const channel = (offset: number) => {
		const k = (offset + hue / 60) % 6;
		const value = 1 - Math.max(0, Math.min(k, 4 - k, 1));
		return Math.round(value * 255)
			.toString(16)
			.padStart(2, "0");
	};

	return `#${channel(5)}${channel(3)}${channel(1)}`;
}

export const ColorPicker = { V2, V3 };
