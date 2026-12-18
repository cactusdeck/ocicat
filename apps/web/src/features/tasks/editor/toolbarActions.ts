import type { Editor } from "@tiptap/core";
import type { ButtonHTMLAttributes, Ref } from "react";
import type { MessageKey } from "../../../i18n";
import type { IconProps } from "../../../ui/icons";
import {
	BoldIcon,
	BulletListIcon,
	CodeBlockIcon,
	HeadingIcon,
	InlineCodeIcon,
	ItalicIcon,
	OrderedListIcon,
	QuoteIcon,
	TaskListIcon,
} from "./toolbarIcons";

export interface FormatAction {
	id: string;
	label: MessageKey;
	/** As the shortcut table writes them ("mod+b"), shown in the tooltip. */
	keys?: string;
	icon(props: IconProps): ReturnType<typeof BoldIcon>;
	isActive(editor: Editor): boolean;
	run(editor: Editor): void;
}

/** The level the «Título» button makes: descriptions use `##` for their sections. */
export const HEADING_LEVEL = 2;

const focused = (editor: Editor) => editor.chain().focus();

/** Text marks, then blocks: two groups split by a line in the toolbar (the link sits between). */
export const MARK_ACTIONS: FormatAction[] = [
	{
		id: "bold",
		label: "editor.bold",
		keys: "mod+b",
		icon: BoldIcon,
		isActive: (e) => e.isActive("bold"),
		run: (e) => focused(e).toggleBold().run(),
	},
	{
		id: "italic",
		label: "editor.italic",
		keys: "mod+i",
		icon: ItalicIcon,
		isActive: (e) => e.isActive("italic"),
		run: (e) => focused(e).toggleItalic().run(),
	},
	{
		id: "code",
		label: "editor.code",
		keys: "mod+e",
		icon: InlineCodeIcon,
		isActive: (e) => e.isActive("code"),
		run: (e) => focused(e).toggleCode().run(),
	},
];

export const BLOCK_ACTIONS: FormatAction[] = [
	{
		id: "heading",
		label: "editor.heading",
		icon: HeadingIcon,
		isActive: (e) => e.isActive("heading"),
		run: (e) => focused(e).toggleHeading({ level: HEADING_LEVEL }).run(),
	},
	{
		id: "bulletList",
		label: "editor.bulletList",
		icon: BulletListIcon,
		isActive: (e) => e.isActive("bulletList"),
		run: (e) => focused(e).toggleBulletList().run(),
	},
	{
		id: "orderedList",
		label: "editor.orderedList",
		icon: OrderedListIcon,
		isActive: (e) => e.isActive("orderedList"),
		run: (e) => focused(e).toggleOrderedList().run(),
	},
	{
		id: "taskList",
		label: "editor.taskList",
		icon: TaskListIcon,
		isActive: (e) => e.isActive("taskList"),
		run: (e) => focused(e).toggleTaskList().run(),
	},
	{
		id: "quote",
		label: "editor.quote",
		icon: QuoteIcon,
		isActive: (e) => e.isActive("blockquote"),
		run: (e) => focused(e).toggleBlockquote().run(),
	},
	{
		id: "codeBlock",
		label: "editor.codeBlock",
		icon: CodeBlockIcon,
		isActive: (e) => e.isActive("codeBlock"),
		run: (e) => focused(e).toggleCodeBlock().run(),
	},
];

/** Which buttons are pressed, as one string: the toolbar redraws only when it changes. */
export function activeKey(editor: Editor): string {
	const all = [...MARK_ACTIONS, ...BLOCK_ACTIONS];
	const on = all.filter((a) => a.isActive(editor)).map((a) => a.id);
	if (editor.isActive("link")) on.push("link");
	if (!editor.isEditable) on.push("readonly");
	return on.join(" ");
}

/** What was typed in the link field, as an address: `example.com` becomes `https://example.com`. */
export function toHref(typed: string): string {
	const text = typed.trim();
	if (text === "") return "";
	if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /^[/#?]/.test(text)) return text;
	if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(text)) return `mailto:${text}`;
	return `https://${text}`;
}

/** Sets, changes or (with an empty address) removes the link on the selection or the link under it. */
export function applyLink(editor: Editor, typed: string): void {
	const href = toHref(typed);
	const chain = editor.chain().focus().extendMarkRange("link");
	if (href === "") {
		chain.unsetLink().run();
		return;
	}
	if (editor.state.selection.empty && !editor.isActive("link")) {
		chain
			.insertContent({
				type: "text",
				text: typed.trim(),
				marks: [{ type: "link", attrs: { href } }],
			})
			.run();
		return;
	}
	chain.setLink({ href }).run();
}

/** The button that an arrow, Home or End moves to in a row of `count` (roving focus), if any. */
export function rovingTarget(
	key: string,
	index: number,
	count: number,
): number | undefined {
	const last = count - 1;
	if (key === "ArrowRight") return index === last ? 0 : index + 1;
	if (key === "ArrowLeft") return index === 0 ? last : index - 1;
	if (key === "Home") return 0;
	if (key === "End") return last;
	return undefined;
}

/** A toolbar button: its name, its keys for the tooltip, and whether it is the one Tab reaches. */
export type ToolButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
	ref?: Ref<HTMLButtonElement>;
	label: string;
	keys?: string | undefined;
	pressed?: boolean;
	tabbable: boolean;
};
