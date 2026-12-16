import { BRAND_ASSET_MAX_BYTES, BRAND_ASSET_TYPES } from "@ocicat/shared";
import { useState } from "react";
import { useUploadBrandAsset } from "../../api/appearance";
import { useT } from "../../i18n";
import { Button, Field } from "../../ui";
import { ImageFileButton } from "../common/ImageFileButton";
import styles from "./Appearance.module.css";

export interface LogoFieldProps {
	label: string;
	/** The id of the chosen brand asset, or null. */
	value: string | null;
	onChange(id: string | null): void;
	/** A workspace (its own logos); none = the installation's. */
	workspaceId?: string;
	/** What an empty value means: "no image", or (spaces) the installation's. */
	emptyText: string;
	/** A message from the server about this field. */
	error?: string | undefined;
}

/** A logo or favicon: the image, a button to choose another file and one to remove it. */
export function LogoField(props: LogoFieldProps) {
	const t = useT();
	const [problem, setProblem] = useState<string | null>(null);
	return (
		<Field
			label={props.label}
			hint={t("appearance.logo.hint")}
			error={problem ?? props.error}
		>
			<LogoControl {...props} onProblem={setProblem} />
		</Field>
	);
}

function LogoControl({
	label,
	value,
	onChange,
	workspaceId,
	emptyText,
	onProblem,
}: LogoFieldProps & { onProblem(message: string | null): void }) {
	const t = useT();
	const upload = useUploadBrandAsset(workspaceId);

	return (
		<div className={styles.logo}>
			<span className={styles.thumb} data-empty={value ? undefined : ""}>
				{value ? (
					<img src={`/brand/${value}`} alt="" />
				) : (
					<span className={styles.thumbEmpty}>{emptyText}</span>
				)}
			</span>
			<div className={styles.logoActions}>
				<ImageFileButton
					text={
						upload.isPending
							? t("appearance.logo.uploading")
							: value
								? t("appearance.logo.replace")
								: t("appearance.logo.choose")
					}
					busy={upload.isPending}
					maxBytes={BRAND_ASSET_MAX_BYTES}
					types={BRAND_ASSET_TYPES}
					messages={{
						tooBig: t("appearance.logo.tooBig"),
						badType: t("appearance.logo.badType"),
						readError: t("appearance.logo.readError"),
					}}
					onProblem={onProblem}
					onFile={async (file) => onChange((await upload.mutateAsync(file)).id)}
				/>
				{value ? (
					<Button
						size="sm"
						variant="ghost"
						aria-label={`${t("appearance.logo.remove")}: ${label}`}
						disabled={upload.isPending}
						onClick={() => {
							onProblem(null);
							onChange(null);
						}}
					>
						{t("appearance.logo.remove")}
					</Button>
				) : null}
			</div>
		</div>
	);
}
