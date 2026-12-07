import { useState } from "react";
import { twc } from "react-twc";
import { actionsV3, useHandleV3 } from "#/lib/command/v3";

const Container = twc.div`w-auto inline-flex flex-col gap-2 border-2 border-gray-200 p-4 rounded`;

const Controls = twc.div`flex gap-2 items-center`;

const Button = twc.button`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600`;

function Increment() {
	return (
		<Button type="button" onClick={() => actionsV3.counter.increment()}>
			Increment
		</Button>
	);
}

function Decrement() {
	return (
		<Button type="button" onClick={() => actionsV3.counter.decrement()}>
			Decrement
		</Button>
	);
}

function Reset() {
	return (
		<Button type="button" onClick={() => actionsV3.counter.reset()}>
			Reset
		</Button>
	);
}

function Preview() {
	const [counter, setCounter] = useState(0);

	// No useCallback and no manual dispose: useHandle keeps one registration
	// that always calls the latest closure.
	useHandleV3("counter.increment", () => setCounter((count) => count + 1));
	useHandleV3("counter.decrement", () => setCounter((count) => count - 1));
	useHandleV3("counter.reset", () => setCounter(0));

	return <span className="w-full grid place-items-center">{counter}</span>;
}

export const CounterV3 = {
	Container,
	Controls,
	Increment,
	Decrement,
	Reset,
	Preview,
};
