import { useState } from "react";
import { twc } from "react-twc";
import { actionsV3, useHandleV3, useInstancesV3 } from "#/lib/command/v3";

const Container = twc.div`w-auto inline-flex flex-col gap-2 border-2 border-gray-200 p-4 rounded`;

const Row = twc.div`flex gap-2 items-center`;

const Input = twc.input`px-3 py-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500`;

const Select = twc.select`px-3 py-2 border border-gray-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-500`;

const Button = twc.button`px-4 py-2 bg-blue-500 text-white rounded hover:bg-blue-600 disabled:opacity-50 disabled:cursor-not-allowed`;

const RemoveButton = twc.button`px-2 py-1 bg-red-500 text-white text-sm rounded hover:bg-red-600`;

const Label = twc.span`font-medium text-gray-700`;

const CONTENT_OPTIONS = ["Hello", "Goodbye", "Thank you", "Congratulations!"];

type Item = { id: string; label: string };

/** One mounted instance of the `content` domain. */
function Content(props: Item & { onRemove: () => void }) {
	const { id, label, onRemove } = props;
	const [content, setContent] = useState("Empty");

	useHandleV3("content.show", (next) => setContent(next), {
		instanceId: id,
		meta: { label },
	});

	return (
		<Container>
			<Row className="justify-between w-full">
				<Label>{label}</Label>
				<RemoveButton type="button" onClick={onRemove}>
					Remove
				</RemoveButton>
			</Row>
			<Row>
				{CONTENT_OPTIONS.map((option) => (
					<Button
						key={option}
						type="button"
						onClick={() => actionsV3.content.show(option, { instanceId: id })}
					>
						{option}
					</Button>
				))}
			</Row>
			<span className="w-full grid place-items-center">{content}</span>
		</Container>
	);
}

/** Drives any mounted instance from outside, discovering them by domain. */
function Management() {
	const instances = useInstancesV3("content");
	const [instanceId, setInstanceId] = useState("");
	const [content, setContent] = useState(CONTENT_OPTIONS[0]);

	const selected = instances.find((instance) => instance.id === instanceId);

	return (
		<Container>
			<Row>
				<Select
					value={selected?.id ?? ""}
					onChange={(event) => setInstanceId(event.target.value)}
				>
					<option value="">Select instance...</option>
					{instances.map((instance) => (
						<option key={instance.id} value={instance.id}>
							{instance.label ?? instance.id}
						</option>
					))}
				</Select>

				<Select
					value={content}
					onChange={(event) => setContent(event.target.value)}
				>
					{CONTENT_OPTIONS.map((option) => (
						<option key={option} value={option}>
							{option}
						</option>
					))}
				</Select>

				<Button
					type="button"
					disabled={!selected}
					onClick={() =>
						selected &&
						actionsV3.content.show(content, { instanceId: selected.id })
					}
				>
					Show Outside
				</Button>
			</Row>
		</Container>
	);
}

function Builder() {
	const [items, setItems] = useState<Item[]>([]);
	const [label, setLabel] = useState("");

	function onSubmit(event: React.FormEvent) {
		event.preventDefault();
		if (!label.trim()) return;

		setItems((previous) => [
			...previous,
			{ id: crypto.randomUUID(), label: label.trim() },
		]);
		setLabel("");
	}

	return (
		<Container>
			<form className="flex gap-2 items-center" onSubmit={onSubmit}>
				<Input
					type="text"
					value={label}
					onChange={(event) => setLabel(event.target.value)}
					placeholder="Enter label..."
				/>
				<Button type="submit" disabled={!label.trim()}>
					Add Content
				</Button>
			</form>

			<div className="flex flex-col gap-4 items-start">
				{items.map((item) => (
					<Content
						key={item.id}
						{...item}
						onRemove={() =>
							setItems((previous) =>
								previous.filter((other) => other.id !== item.id),
							)
						}
					/>
				))}
			</div>
		</Container>
	);
}

export const ContentV3 = { Management, Builder };
