import {
	brandAssetTypesFor,
	LOADING_ANIMATION_MAX_BYTES,
} from "@ocicat/shared";
import { useState } from "react";
import { useUploadBrandAsset } from "../../api/appearance";
import { useT } from "../../i18n";
import { Button, Field, LoadingMark } from "../../ui";
import { ImageFileButton } from "../common/ImageFileButton";
import styles from "./Appearance.module.css";

const TYPES = brandAssetTypesFor("loading");

export interface LoadingAnimationFieldProps {
	/** The id of the chosen brand asset, or null (the Ocicat cat, or the installation's in a space). */
	value: string | null;
	onChange(id: string | null): void;
	/** A space's field: uploads go to the space, and null shows what it inherits. */
	workspaceId?: string | undefined;
	/** In a space, the installation's animation (`/brand/<id>`), or null for the Ocicat cat. */
	inherited?: string | null | undefined;
	/** A message from the server about this field. */
	error?: string | undefined;
}

/**
 * The image shown while something loads (up to 1 MB; an animated GIF, WebP or PNG, or a still
 * image): a live preview of the loader with it, a button to choose another file and one to remove
 * it. Without one, the preview plays the Ocicat cat (or, in a space, the installation's choice).
 */
export function LoadingAnimationField({
	value,
	onChange,
	workspaceId,
	inherited,
	error,
}: LoadingAnimationFieldProps) {
	const t = useT();
	const [problem, setProblem] = useState<string | null>(null);
	const upload = useUploadBrandAsset(workspaceId, "loading");
	const label = t("appearance.loadingAnimation");
	const inSpace = workspaceId !== undefined;
	const shown = value
		? `/brand/${value}`
		: inSpace
			? (inherited ?? null)
			: null;
	return (
		<Field
			label={label}
			hint={t("appearance.loadingAnimation.hint")}
			error={problem ?? error}
		>
			<div className={styles.loginImage}>
				<div
					className={styles.loadingPreview}
					data-loading-preview=""
					aria-hidden="true"
				>
					<LoadingMark size={40} image={shown} decorative />
				</div>
				<div className={styles.logoActions}>
					{value ? null : (
						<span className={styles.loginImageNone}>
							{t(
								inSpace
									? "appearance.loadingAnimation.inherited"
									: "appearance.loadingAnimation.none",
							)}
						</span>
					)}
					<ImageFileButton
						text={
							upload.isPending
								? t("appearance.logo.uploading")
								: value
									? t("appearance.logo.replace")
									: t("appearance.logo.choose")
						}
						busy={upload.isPending}
						maxBytes={LOADING_ANIMATION_MAX_BYTES}
						types={TYPES}
						messages={{
							tooBig: t("appearance.loadingAnimation.tooBig"),
							badType: t("appearance.loadingAnimation.badType"),
							readError: t("appearance.logo.readError"),
						}}
						onProblem={setProblem}
						onFile={async (file) =>
							onChange((await upload.mutateAsync(file)).id)
						}
					/>
					{value ? (
						<Button
							size="sm"
							variant="ghost"
							aria-label={`${t("appearance.logo.remove")}: ${label}`}
							disabled={upload.isPending}
							onClick={() => {
								setProblem(null);
								onChange(null);
							}}
						>
							{t("appearance.logo.remove")}
						</Button>
					) : null}
				</div>
			</div>
		</Field>
	);
}
