import { Skeleton } from "./Skeleton";
import styles from "./table.module.css";

/** Table rows with the height of the real ones, so nothing jumps when the data arrives. */
export function SkeletonRows({
	rows = 3,
	cols,
}: {
	rows?: number;
	cols: number;
}) {
	return Array.from({ length: rows }, (_, row) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
		<tr key={row}>
			{Array.from({ length: cols }, (_, col) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: static placeholders
				<td key={col} className={col === 0 ? undefined : styles.hideSmall}>
					<Skeleton width={col === 0 ? "60%" : "40%"} />
				</td>
			))}
		</tr>
	));
}
