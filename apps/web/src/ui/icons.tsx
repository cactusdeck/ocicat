import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 16, children, ...rest }: IconProps) {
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

export const CheckIcon = (p: IconProps) => (
	<Icon {...p}>
		<path d="M3.5 8.5l3 3 6-7" />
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
