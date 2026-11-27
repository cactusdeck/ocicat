// The web chunk of the license e2e's sample module: an Administration tab
// that lists the notes of the module's route and adds one. Compiled by
// e2e/license.mjs with `react` and `react/jsx-runtime` as aliases of the two
// host files (docs/extensiones.md, "Los externos"): one ESM, no bare imports.
import { useEffect, useState } from "react";
import type {
	WebHost,
	WebParts,
} from "../../../../apps/web/src/extensions/registry";
import { bindJsx } from "./host-jsx";
import { bindReact } from "./host-react";
import { messages } from "./messages";

type Note = { id: string; body: string };
type Notes = { version: string; notes: Note[] };

function NotesPage({ host }: { host: WebHost }) {
	const t = host.useT();
	const { Button, Field, Input } = host.ui;
	const [data, setData] = useState<Notes | null>(null);
	const [draft, setDraft] = useState("");

	useEffect(() => {
		let live = true;
		host.api.get<Notes>("/ext/sample/notes").then((answer) => {
			if (live) setData(answer);
		});
		return () => {
			live = false;
		};
	}, [host]);

	async function add(event: { preventDefault(): void }) {
		event.preventDefault();
		const created = await host.api.send<Note>("POST", "/ext/sample/notes", {
			body: draft,
		});
		setDraft("");
		setData((d) => (d ? { ...d, notes: [...d.notes, created] } : d));
	}

	return (
		<section aria-labelledby="ext-sample-title">
			<h2 id="ext-sample-title">{t("ext.sample.title")}</h2>
			{data ? (
				<p>{t("ext.sample.version", { version: data.version })}</p>
			) : null}
			<form onSubmit={(event) => void add(event)}>
				<Field label={t("ext.sample.note")}>
					<Input value={draft} onChange={(e) => setDraft(e.target.value)} />
				</Field>
				<Button type="submit" variant="primary">
					{t("ext.sample.add")}
				</Button>
			</form>
			{data?.notes.length === 0 ? <p>{t("ext.sample.empty")}</p> : null}
			<ul aria-label={t("ext.sample.list")}>
				{data?.notes.map((note) => (
					<li key={note.id}>{note.body}</li>
				))}
			</ul>
		</section>
	);
}

export default async function register(host: WebHost): Promise<WebParts> {
	bindReact(host.lib);
	bindJsx(host.lib);
	return {
		adminTabs: [
			{
				path: "notes",
				label: () => host.t("ext.sample.tab"),
				element: <NotesPage host={host} />,
			},
		],
		messages,
	};
}
