// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import {
	type AsyncAction,
	createCommand,
	type ScopedAsyncAction,
} from "../core";
import { createCommandHooks } from ".";

type Actions = {
	counter: { add: AsyncAction<number, number> };
	job: { run: AsyncAction };
	panel: { open: ScopedAsyncAction };
};

function setup() {
	const command = createCommand<Actions>();
	return { command, ...createCommandHooks(command) };
}

afterEach(cleanup);

describe("useHandle", () => {
	it("registers once and always calls the latest closure", async () => {
		const { command, useHandle } = setup();
		const registrations: string[] = [];
		command.on((event) => registrations.push(event.type));

		function Counter() {
			const [total, setTotal] = useState(0);

			useHandle("counter.add", (amount) => {
				setTotal(total + amount);
				return total + amount;
			});

			return <output>{total}</output>;
		}

		render(<Counter />);

		await act(() => command.actions.counter.add(2));
		let result = 0;
		await act(async () => {
			result = await command.actions.counter.add(3);
		});

		expect(result).toBe(5);
		expect(screen.getByRole("status").textContent).toBe("5");
		expect(registrations).not.toContain("replaced");
	});

	it("leaves one handler under StrictMode and none after unmount", () => {
		const { command, useHandle } = setup();
		const events: string[] = [];
		command.on((event) => events.push(event.type));

		function Job() {
			useHandle("job.run", () => {});
			return null;
		}

		const view = render(
			<StrictMode>
				<Job />
			</StrictMode>,
		);

		expect(command.has("job.run")).toBe(true);
		expect(events).not.toContain("replaced");

		view.unmount();
		expect(command.has("job.run")).toBe(false);
	});

	it("is registered before the effects of the same commit run", async () => {
		const { command, useHandle } = setup();
		let outcome: unknown;

		function Child() {
			useEffect(() => {
				command.actions.counter.add(1).then(
					(value) => {
						outcome = value;
					},
					(error) => {
						outcome = error.reason;
					},
				);
			}, []);

			return null;
		}

		function Parent() {
			useHandle("counter.add", (amount) => amount);
			return <Child />;
		}

		render(<Parent />);
		await act(async () => {});

		expect(outcome).toBe(1);
	});

	it("follows the instanceId", () => {
		const { command, useHandle } = setup();

		function Panel({ id }: { id: string }) {
			useHandle("panel.open", () => {}, { instanceId: id });
			return null;
		}

		const view = render(<Panel id="a" />);
		expect(command.has("panel.open", { instanceId: "a" })).toBe(true);

		view.rerender(<Panel id="b" />);
		expect(command.has("panel.open", { instanceId: "a" })).toBe(false);
		expect(command.has("panel.open", { instanceId: "b" })).toBe(true);
	});
});

describe("useTransition", () => {
	it("re-renders only for its own key", async () => {
		const { command, useTransition } = setup();
		const renders = { a: 0, b: 0 };
		let finish = () => {};

		command.handle(
			"job.run",
			() => new Promise<void>((resolve) => (finish = resolve)),
		);

		function Watcher({ name }: { name: "a" | "b" }) {
			renders[name]++;
			return <span data-testid={name}>{String(useTransition([name]))}</span>;
		}

		render(
			<>
				<Watcher name="a" />
				<Watcher name="b" />
			</>,
		);

		let call = Promise.resolve();
		act(() => {
			call = command.actions.job.run(undefined, { transition: ["b"] });
		});

		expect(screen.getByTestId("b").textContent).toBe("true");
		expect(screen.getByTestId("a").textContent).toBe("false");

		await act(async () => {
			finish();
			await call;
		});

		expect(screen.getByTestId("b").textContent).toBe("false");
		expect(renders).toEqual({ a: 1, b: 3 });
	});
});

describe("useInstances", () => {
	it("lists the instances of a domain as they come and go", () => {
		const { command, useInstances } = setup();

		function List() {
			return (
				<output>
					{useInstances("panel")
						.map((item) => item.id)
						.join(",")}
				</output>
			);
		}

		render(<List />);
		expect(screen.getByRole("status").textContent).toBe("");

		let dispose = () => {};
		act(() => {
			dispose = command.handle("panel.open", () => {}, { instanceId: "left" });
			command.handle("panel.open", () => {}, { instanceId: "right" });
		});
		expect(screen.getByRole("status").textContent).toBe("left,right");

		act(() => dispose());
		expect(screen.getByRole("status").textContent).toBe("right");
	});
});
