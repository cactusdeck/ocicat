import styles from "./LoadingArea.module.css";
import { LoadingMark } from "./LoadingMark";
import { useDelayedLoader } from "./useDelayedLoader";

export interface LoadingAreaProps {
	/**
	 * Draw the mark. Given by a caller that owns the loading flag (through `useDelayedLoader`, so
	 * the mark is held until it has formed). Left out, the area waits the usual delay itself: for
	 * a Suspense fallback, which is gone as soon as its chunk arrives.
	 */
	visible?: boolean;
	/** The space whose loading animation to show (inside a space). */
	workspaceId?: string | undefined;
	className?: string | undefined;
}

/** A full-area box, busy, with the loading mark in its middle once it is due. */
export function LoadingArea({
	visible,
	workspaceId,
	className,
}: LoadingAreaProps) {
	const own = useDelayedLoader(visible === undefined);
	const show = visible ?? own.visible;
	return (
		<div
			className={className ? `${styles.area} ${className}` : styles.area}
			aria-busy="true"
		>
			{show ? <LoadingMark size={40} workspaceId={workspaceId} /> : null}
		</div>
	);
}
