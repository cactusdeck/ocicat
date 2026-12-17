import { Icon, type IconProps } from "../../ui/icons";

// Icons of the task sheet's header and the full page's way back. They live here, with the screens
// that load later, so the app's startup JavaScript does not carry them.

/** A window with a panel on its right: the task opens as a side panel. */
export const PanelRightIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2" y="3" width="12" height="10" rx="1.5" />
		<path d="M9.5 3v10" />
	</Icon>
);
/** A smaller window in the middle of a larger one: the task opens as a centered window. */
export const WindowCenterIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2" y="3" width="12" height="10" rx="1.5" />
		<rect x="5" y="5.5" width="6" height="5" rx="0.75" />
	</Icon>
);
/** Two corners pulled apart: open the full page. */
export const ExpandIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M9.5 2.5h4v4M13.5 2.5L9 7M6.5 13.5h-4v-4M2.5 13.5L7 9" />
	</Icon>
);
export const ArrowLeftIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M13 8H3M7 4L3 8l4 4" />
	</Icon>
);
/** An arrow going up out of a tray: files to attach. */
export const UploadIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 10.5V2.5M4.75 5.75L8 2.5l3.25 3.25M2.5 10v2.25c0 .7.55 1.25 1.25 1.25h8.5c.7 0 1.25-.55 1.25-1.25V10" />
	</Icon>
);
