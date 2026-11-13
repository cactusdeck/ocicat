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
