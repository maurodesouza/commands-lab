import { createFileRoute } from "@tanstack/react-router";
import { ColorPicker } from "#/components/v3/color-picker";
import { ConcurrencyPlayground } from "#/components/v3/concurrency-playground";
import { ContentV3 } from "#/components/v3/content";
import { CounterV3 } from "#/components/v3/counter";

export const Route = createFileRoute("/v3")({ component: V3 });

function Section(props: React.PropsWithChildren<{ title: string }>) {
	return (
		<section className="flex flex-col gap-4 items-start w-full">
			<h2 className="text-xl font-bold">{props.title}</h2>
			{props.children}
		</section>
	);
}

function V3() {
	return (
		<div className="p-8 flex flex-col gap-10 items-start">
			<Section title="Actions">
				<CounterV3.Container>
					<CounterV3.Controls>
						<CounterV3.Increment />
						<CounterV3.Reset />
						<CounterV3.Decrement />
					</CounterV3.Controls>
					<CounterV3.Preview />
				</CounterV3.Container>
			</Section>

			<Section title="Scoped actions">
				<ContentV3.Management />
				<ContentV3.Builder />
			</Section>

			<Section title="Concurrency policies">
				<ConcurrencyPlayground />
			</Section>

			<Section title="High-frequency updates">
				<div className="flex flex-wrap gap-4 items-start">
					<ColorPicker.V2 />
					<ColorPicker.V3 id="preview" />
					<ColorPicker.V3 id="preview-and-commit" persist />
				</div>
			</Section>
		</div>
	);
}
