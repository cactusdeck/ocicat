import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import {
	type FormEvent,
	type KeyboardEvent,
	type ReactNode,
	useRef,
	useState,
} from "react";
import { useT } from "../../../i18n";
import { Button, Field, Input, Popover } from "../../../ui";
import { formatKeys } from "../../../ui/shortcutKeys";
import styles from "./RichEditor.module.css";
import {
	activeKey,
	applyLink,
	BLOCK_ACTIONS,
	type FormatAction,
	MARK_ACTIONS,
	rovingTarget,
	type ToolButtonProps,
} from "./toolbarActions";
import { AttachIcon, LinkIcon } from "./toolbarIcons";

/** Index of the link button and the attach button in the row (roving focus). */
const LINK_AT = MARK_ACTIONS.length;
const ATTACH_AT = LINK_AT + 1 + BLOCK_ACTIONS.length;

/**
 * The formatting buttons over the description: marks, link, blocks, then «Imagen o archivo».
 * One button is in the Tab order; the arrows move between them. `end` sits at the far right.
 */
export function EditorToolbar({
	editor,
	onAttach,
	end,
}: {
	editor: Editor;
	onAttach(): void;
	end?: ReactNode;
}) {
	const t = useT();
	const active = useEditorState({
		editor,
		selector: ({ editor: current }) => activeKey(current),
	});
	const on = new Set(active.split(" "));
	const disabled = on.has("readonly");
	const row = useRef<HTMLDivElement>(null);
	const [current, setCurrent] = useState(0);

	function onKeyDown(event: KeyboardEvent) {
		const buttons = [
			...(row.current?.querySelectorAll("[data-tool]") ?? []),
		] as HTMLElement[];
		const index = buttons.indexOf(event.target as HTMLElement);
		if (index === -1) return;
		const next = rovingTarget(event.key, index, buttons.length);
		if (next === undefined) return;
		event.preventDefault();
		setCurrent(next);
		buttons[next]?.focus();
	}

	const tool = (action: FormatAction, index: number) => (
		<ToolButton
			key={action.id}
			label={t(action.label)}
			keys={action.keys}
			pressed={on.has(action.id)}
			tabbable={index === current}
			disabled={disabled}
			onFocus={() => setCurrent(index)}
			onClick={() => action.run(editor)}
		>
			<action.icon />
		</ToolButton>
	);

	return (
		<div className={styles.bar}>
			<div
				ref={row}
				role="toolbar"
				aria-label={t("editor.toolbar")}
				className={styles.tools}
				onKeyDown={onKeyDown}
			>
				{MARK_ACTIONS.map((action, i) => tool(action, i))}
				<LinkControl
					editor={editor}
					pressed={on.has("link")}
					tabbable={current === LINK_AT}
					disabled={disabled}
					onFocus={() => setCurrent(LINK_AT)}
				/>
				<span className={styles.divider} aria-hidden="true" />
				{BLOCK_ACTIONS.map((action, i) => tool(action, LINK_AT + 1 + i))}
				<span className={styles.divider} aria-hidden="true" />
				<ToolButton
					label={t("editor.attach")}
					tabbable={current === ATTACH_AT}
					disabled={disabled}
					onFocus={() => setCurrent(ATTACH_AT)}
					onClick={onAttach}
				>
					<AttachIcon />
				</ToolButton>
			</div>
			{end}
		</div>
	);
}

function ToolButton({
	label,
	keys,
	pressed,
	tabbable,
	...rest
}: ToolButtonProps) {
	const tip = keys ? `${label} · ${formatKeys(keys)}` : label;
	return (
		<button
			{...rest}
			type="button"
			data-tool=""
			className={styles.tool}
			aria-label={label}
			aria-pressed={pressed}
			title={tip}
			tabIndex={tabbable ? 0 : -1}
			// The editor keeps its selection: the button acts on it without taking the focus away.
			onMouseDown={(event) => event.preventDefault()}
		/>
	);
}

/** «Enlace»: a small panel with the address; empty and applied, it takes the link away. */
function LinkControl({
	editor,
	pressed,
	tabbable,
	disabled,
	onFocus,
}: {
	editor: Editor;
	pressed: boolean;
	tabbable: boolean;
	disabled: boolean;
	onFocus(): void;
}) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const [url, setUrl] = useState("");

	function onOpenChange(next: boolean) {
		if (next) setUrl(String(editor.getAttributes("link").href ?? ""));
		setOpen(next);
	}

	function apply(event: FormEvent) {
		event.preventDefault();
		applyLink(editor, url);
		setOpen(false);
	}

	return (
		<Popover
			aria-label={t("editor.link")}
			open={open}
			onOpenChange={onOpenChange}
			onCloseAutoFocus={(event) => {
				// Back to the text, where the link is.
				event.preventDefault();
				editor.commands.focus();
			}}
			trigger={
				<ToolButton
					label={t("editor.link")}
					pressed={pressed}
					tabbable={tabbable}
					disabled={disabled}
					onFocus={onFocus}
				>
					<LinkIcon />
				</ToolButton>
			}
		>
			<form className={styles.linkForm} onSubmit={apply}>
				<Field label={t("editor.link.url")}>
					<Input
						value={url}
						autoFocus
						inputMode="url"
						spellCheck={false}
						onChange={(event) => setUrl(event.target.value)}
					/>
				</Field>
				<div className={styles.linkActions}>
					{pressed ? (
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								applyLink(editor, "");
								setOpen(false);
							}}
						>
							{t("editor.link.remove")}
						</Button>
					) : null}
					<Button size="sm" variant="primary" type="submit">
						{t("editor.link.apply")}
					</Button>
				</div>
			</form>
		</Popover>
	);
}
