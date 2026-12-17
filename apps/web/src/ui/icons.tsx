import type { PriorityIconName, ProjectIcon } from "@ocicat/shared";
import type { ReactElement, SVGProps } from "react";

export type IconProps = SVGProps<SVGSVGElement> & { size?: number };

/** The frame every icon shares (16×16, stroke in the text color); for icons kept with their screen. */
export function Icon({ size = 16, children, ...rest }: IconProps) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.5}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
			{...rest}
		>
			{children}
		</svg>
	);
}

/** Nothing drawn: keeps a row without an icon lined up with the rows that have one. */
export const BlankIcon = (p: IconProps) => <Icon {...p} />;

export const CheckIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3.5 8.5l3 3 6-7" />
	</Icon>
);
export const PencilIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M10.5 3.5l2 2M3 13l.5-2.75L11 2.75a1.41 1.41 0 0 1 2 2L5.75 12.5 3 13z" />
	</Icon>
);

export const CloseIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M4 4l8 8M12 4l-8 8" />
	</Icon>
);
export const ChevronDownIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M4 6l4 4 4-4" />
	</Icon>
);
export const ChevronLeftIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M10 4L6 8l4 4" />
	</Icon>
);
export const ChevronRightIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M6 4l4 4-4 4" />
	</Icon>
);
/** Bars staggered in time: the timeline view. */
export const TimelineIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 4h6M5.5 8h7M3.5 12h5" />
	</Icon>
);
/** Rows and columns: the table view. */
export const TableIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2.5" y="3" width="11" height="10" rx="1.5" />
		<path d="M2.5 6.5h11M2.5 9.75h11M6.5 6.5V13" />
	</Icon>
);
export const MoveIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 8h9M8.5 4.5L12 8l-3.5 3.5M13.5 3v10" />
	</Icon>
);
export const AlertIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="6" />
		<path d="M8 5v3.5M8 10.75v.01" />
	</Icon>
);
export const CheckCircleIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="6" />
		<path d="M5.5 8.25l1.75 1.75 3.25-3.75" />
	</Icon>
);
export const InfoIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="6" />
		<path d="M8 7.25v3.5M8 5.25v.01" />
	</Icon>
);
export const InboxIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 9.5l1.6-5.2A1 1 0 015 3.5h6a1 1 0 01.9.8l1.6 5.2" />
		<path d="M2.5 9.5v3a1 1 0 001 1h9a1 1 0 001-1v-3h-3a2 2 0 01-4 0z" />
	</Icon>
);
export const HomeIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 7.25L8 2.5l5.5 4.75M3.75 6.5v6.25a.75.75 0 00.75.75h7a.75.75 0 00.75-.75V6.5M6.5 13.5V9.75h3v3.75" />
	</Icon>
);
export const SettingsIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 4.5h6M12 4.5h1.5M2.5 11.5H4M7.5 11.5h6" />
		<circle cx="10.25" cy="4.5" r="1.75" />
		<circle cx="5.75" cy="11.5" r="1.75" />
	</Icon>
);
export const MenuIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
	</Icon>
);
export const SelectorIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M5 6.25L8 3.5l3 2.75M5 9.75l3 2.75 3-2.75" />
	</Icon>
);
export const MoreIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3.5 8h.01M8 8h.01M12.5 8h.01" strokeWidth={2.5} />
	</Icon>
);
export const PlusIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 3.25v9.5M3.25 8h9.5" />
	</Icon>
);
export const GoogleIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M13.25 6.75A5.5 5.5 0 108 13.5c2.9 0 5-1.9 5.35-4.5H8.25" />
	</Icon>
);
export const GitHubIcon = (p: IconProps) => (
	<Icon {...p} fill="currentColor" stroke="none">
		<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
	</Icon>
);

// ---- linked pull requests and commits (Desarrollo): one shape per state, always with words beside ----
export const PullRequestIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="4.5" cy="3.5" r="1.5" />
		<circle cx="4.5" cy="12.5" r="1.5" />
		<circle cx="11.5" cy="12.5" r="1.5" />
		<path d="M4.5 5v6M11.5 11V6.5a2 2 0 0 0-2-2H7.5M9 3L7.5 4.5 9 6" />
	</Icon>
);
export const PullRequestMergedIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="4.5" cy="3.5" r="1.5" />
		<circle cx="4.5" cy="12.5" r="1.5" />
		<circle cx="11.5" cy="8.5" r="1.5" />
		<path d="M4.5 5v6M4.5 5c0 2.5 2 3.5 5.5 3.5" />
	</Icon>
);
export const PullRequestClosedIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="4.5" cy="3.5" r="1.5" />
		<circle cx="4.5" cy="12.5" r="1.5" />
		<circle cx="11.5" cy="12.5" r="1.5" />
		<path d="M4.5 5v6M10 3.5l3 3M13 3.5l-3 3M11.5 9v2" />
	</Icon>
);
export const CommitIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="2.5" />
		<path d="M1.5 8h4M10.5 8h4" />
	</Icon>
);

// ---- project icons: one per name in the shared PROJECT_ICONS list ----
export const BotIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3 6h10v7H3zM8 6V3.5M6 9v1M10 9v1" />
		<circle cx="8" cy="3" r="0.8" />
	</Icon>
);
export const BoxIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 2l5 2.5v7L8 14l-5-2.5v-7zM3 4.5l5 2.5 5-2.5M8 7v7" />
	</Icon>
);
export const RocketIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 1.8c2.2 1.6 3 4 2.6 6.7l-1.1 1.8h-3L5.4 8.5C5 5.8 5.8 3.4 8 1.8zM6.5 10.3l-1.8 1.7M9.5 10.3l1.8 1.7M7 12.2l1 2 1-2M8 5.8v.01" />
	</Icon>
);
export const CodeIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5M9 3l-2 10" />
	</Icon>
);
export const BugIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 4.5c-1.7 0-2.75 1.2-2.75 2.8v2.2a2.75 2.75 0 005.5 0V7.3C10.75 5.7 9.7 4.5 8 4.5zM5.25 8h-3M10.75 8h3M5.5 11L3.5 12.5M10.5 11l2 1.5M6 4.75L4.5 3M10 4.75L11.5 3" />
	</Icon>
);
export const BoltIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M9 1.8L3.5 9H8l-1 5.2L12.5 7H8z" />
	</Icon>
);
export const BookmarkIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M4 2.5h8v11L8 10.5 4 13.5z" />
	</Icon>
);
export const SquareIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="3" y="3" width="10" height="10" rx="2" />
	</Icon>
);
export const BookIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 3.5c1.8-.6 3.7-.4 5.5.8v8.7c-1.8-1.2-3.7-1.4-5.5-.8zM13.5 3.5c-1.8-.6-3.7-.4-5.5.8v8.7c1.8-1.2 3.7-1.4 5.5-.8z" />
	</Icon>
);
export const PaletteIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 2.5a5.5 5.5 0 100 11c.9 0 1.3-.6 1-1.3-.4-.9.1-1.7 1-1.7h1.2A2.8 2.8 0 0013.5 7.7 5.5 5.5 0 008 2.5zM5.2 7.3v.01M7.2 5v.01M10 5.3v.01" />
	</Icon>
);
export const MegaphoneIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 6.5v3h2l5 2.5V4l-5 2.5zM12 6.2a2.4 2.4 0 010 3.6M4.5 9.5l.8 3H7l-.6-2.6" />
	</Icon>
);
export const ChartIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 13.5h11M4.5 13.5v-5M8 13.5v-10M11.5 13.5v-7" />
	</Icon>
);
export const UsersIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M6 7.5a2.25 2.25 0 100-4.5 2.25 2.25 0 000 4.5zM2 13c0-2.2 1.8-3.8 4-3.8s4 1.6 4 3.8M10.5 3.4a2.25 2.25 0 010 4.2M12 9.4c1.2.5 2 1.6 2 3.1" />
	</Icon>
);
export const CalendarIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3 4.5a1 1 0 011-1h8a1 1 0 011 1v8a1 1 0 01-1 1H4a1 1 0 01-1-1zM3 7h10M5.5 2v3M10.5 2v3" />
	</Icon>
);
export const HeartIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 13.5S2.5 10.2 2.5 6.4A2.9 2.9 0 018 5a2.9 2.9 0 015.5 1.4c0 3.8-5.5 7.1-5.5 7.1z" />
	</Icon>
);
export const StarIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 2l1.8 3.7 4 .6-2.9 2.8.7 4L8 11.2l-3.6 1.9.7-4L2.2 6.3l4-.6z" />
	</Icon>
);
export const FlagIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M4 14V2.5M4 3h7.5L10 5.75l1.5 2.75H4" />
	</Icon>
);
export const GlobeIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="5.75" />
		<path d="M2.25 8h11.5M8 2.25c1.7 1.7 2.5 3.6 2.5 5.75S9.7 12.05 8 13.75C6.3 12.05 5.5 10.15 5.5 8S6.3 3.95 8 2.25z" />
	</Icon>
);
export const PhoneIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M5 1.75h6a1 1 0 011 1v10.5a1 1 0 01-1 1H5a1 1 0 01-1-1V2.75a1 1 0 011-1zM7 12.25h2" />
	</Icon>
);
export const BriefcaseIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M2.5 5.5h11a.5.5 0 01.5.5v6.5a.5.5 0 01-.5.5h-11a.5.5 0 01-.5-.5V6a.5.5 0 01.5-.5zM6 5.5V4a1 1 0 011-1h2a1 1 0 011 1v1.5M2 9h12" />
	</Icon>
);

/** The icon component for each project icon name. */
export const PROJECT_ICON_COMPONENTS: Record<
	ProjectIcon,
	(p: IconProps) => ReactElement
> = {
	box: BoxIcon,
	rocket: RocketIcon,
	code: CodeIcon,
	bug: BugIcon,
	book: BookIcon,
	palette: PaletteIcon,
	megaphone: MegaphoneIcon,
	chart: ChartIcon,
	users: UsersIcon,
	calendar: CalendarIcon,
	heart: HeartIcon,
	star: StarIcon,
	flag: FlagIcon,
	globe: GlobeIcon,
	phone: PhoneIcon,
	briefcase: BriefcaseIcon,
};

/** Three bars, as many solid as the priority is high. */
const Bars = ({ solid, ...p }: IconProps & { solid: 1 | 2 | 3 }) => (
	<Icon {...p}>
		<path d="M4 12.5v-2" opacity={solid >= 1 ? 1 : 0.3} />
		<path d="M8 12.5v-5" opacity={solid >= 2 ? 1 : 0.3} />
		<path d="M12 12.5v-9" opacity={solid >= 3 ? 1 : 0.3} />
	</Icon>
);
export const PriorityUrgentIcon = (p: IconProps) => (
	<Icon {...p}>
		<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" />
		<path d="M8 5.5v3.25M8 10.75v.01" />
	</Icon>
);
export const PriorityHighIcon = (p: IconProps) => <Bars {...p} solid={3} />;
export const PriorityMediumIcon = (p: IconProps) => <Bars {...p} solid={2} />;
export const PriorityLowIcon = (p: IconProps) => <Bars {...p} solid={1} />;
export const PriorityNoneIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3.5 8h2M7 8h2M10.5 8h2" />
	</Icon>
);

export const FlameIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 14c-2.5 0-4-1.6-4-3.6 0-1.9 1.4-3 2.2-4.4.4-.7.5-1.5.4-2.5 2.3 1 3.9 3.1 4 5.2.4-.3.7-.8.8-1.3C12 8.3 12 9.3 12 10.4 12 12.4 10.5 14 8 14z" />
	</Icon>
);
export const ArrowUpIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 13V3M4 7l4-4 4 4" />
	</Icon>
);
export const ArrowDownIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M8 3v10M4 9l4 4 4-4" />
	</Icon>
);
export const CircleIcon = (p: IconProps) => (
	<Icon {...p}>
		<circle cx="8" cy="8" r="5" />
	</Icon>
);

/** The icon component for each name an installation can give a priority (`PRIORITY_ICON_NAMES`). */
export const PRIORITY_ICON_COMPONENTS: Record<
	PriorityIconName,
	(p: IconProps) => ReactElement
> = {
	alert: PriorityUrgentIcon,
	"bars-3": PriorityHighIcon,
	"bars-2": PriorityMediumIcon,
	"bars-1": PriorityLowIcon,
	dash: PriorityNoneIcon,
	flame: FlameIcon,
	"arrow-up": ArrowUpIcon,
	"arrow-down": ArrowDownIcon,
	flag: FlagIcon,
	circle: CircleIcon,
};
