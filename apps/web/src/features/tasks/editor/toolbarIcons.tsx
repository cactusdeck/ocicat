import { Icon, type IconProps } from "../../../ui/icons";

// The marks of the description editor's toolbar (16×16, stroke in the text color).

export const BoldIcon = (p: IconProps) => (
	<Icon {...p} strokeWidth={1.75}>
		<path d="M4.75 3h4a2.5 2.5 0 0 1 0 5h-4zM4.75 8h5a2.5 2.5 0 0 1 0 5h-5z" />
	</Icon>
);
export const ItalicIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M7 3h5M4 13h5M10 3L6.5 13" />
	</Icon>
);
export const InlineCodeIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5" />
	</Icon>
);
export const LinkIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M6.75 9.25a2.5 2.5 0 0 0 3.54 0l2.12-2.12a2.5 2.5 0 0 0-3.54-3.54l-.7.7M9.25 6.75a2.5 2.5 0 0 0-3.54 0L3.6 8.87a2.5 2.5 0 0 0 3.54 3.54l.7-.7" />
	</Icon>
);
export const HeadingIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3.5 3v10M10.5 3v10M3.5 8h7" />
	</Icon>
);
export const BulletListIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M6.5 4.5H14M6.5 8H14M6.5 11.5H14" />
		<circle cx="3" cy="4.5" r="0.9" fill="currentColor" stroke="none" />
		<circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none" />
		<circle cx="3" cy="11.5" r="0.9" fill="currentColor" stroke="none" />
	</Icon>
);
export const OrderedListIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M7 4.5h7M7 8h7M7 11.5h7" />
		<path d="M2.5 3.25l1-.5v3.25" strokeWidth={1.25} />
		<path
			d="M2.25 9.6a1 1 0 0 1 1.9.4c0 .7-1.9 1.4-1.9 2.25h2"
			strokeWidth={1.25}
		/>
	</Icon>
);
export const TaskListIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2" y="2.75" width="3.5" height="3.5" rx="0.75" />
		<rect x="2" y="9.75" width="3.5" height="3.5" rx="0.75" />
		<path d="M2.9 11.5l.7.7 1.2-1.4M8 4.5h6M8 11.5h6" />
	</Icon>
);
export const QuoteIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3 3v10M6.5 5h7M6.5 8h7M6.5 11h5" />
	</Icon>
);
export const CodeBlockIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2" y="2.5" width="12" height="11" rx="1.75" />
		<path d="M6.5 6.25L4.75 8l1.75 1.75M9.5 6.25L11.25 8 9.5 9.75" />
	</Icon>
);
export const AttachIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M13 7.25l-5.1 5.1a3 3 0 0 1-4.25-4.25l5.3-5.3a2 2 0 0 1 2.83 2.83l-5.3 5.3a1 1 0 0 1-1.42-1.42l4.95-4.95" />
	</Icon>
);
export const MarkdownIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="1.5" y="3.25" width="13" height="9.5" rx="1.75" />
		<path d="M4 10.25v-4.5l2 2.25 2-2.25v4.5M11.25 5.75v4.5M9.75 8.75l1.5 1.5 1.5-1.5" />
	</Icon>
);
