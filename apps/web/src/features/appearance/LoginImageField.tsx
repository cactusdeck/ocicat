import {
	BRAND_ASSET_TYPES,
	LOGIN_IMAGE_MAX_BYTES,
} from "@cactusdeck/pulso-shared";
import { useState } from "react";
import { useUploadBrandAsset } from "../../api/appearance";
import { useT } from "../../i18n";
import { Button, Field } from "../../ui";
import { ImageFileButton } from "../common/ImageFileButton";
import styles from "./Appearance.module.css";
import { LoginPreview } from "./LoginPreview";

export interface LoginImageFieldProps {
	/** The id of the chosen brand asset, or null. */
	value: string | null;
	onChange(id: string | null): void;
	/** A message from the server about this field. */
	error?: string | undefined;
}

/**
 * The installation's image for the entry screens (up to 2 MB): a preview of the sign-in screen
 * with it, a button to choose another file and one to remove it.
 */
export function LoginImageField({
	value,
	onChange,
	error,
}: LoginImageFieldProps) {
	const t = useT();
	const [problem, setProblem] = useState<string | null>(null);
	const upload = useUploadBrandAsset(undefined, "login");
	const label = t("appearance.loginImage");
	return (
		<Field
			label={label}
			hint={t("appearance.loginImage.hint")}
			error={problem ?? error}
		>
			<div className={styles.loginImage}>
				<LoginPreview image={value ? `/brand/${value}` : null} />
				<div className={styles.logoActions}>
					{value ? null : (
						<span className={styles.loginImageNone}>
							{t("appearance.logo.none")}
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
						maxBytes={LOGIN_IMAGE_MAX_BYTES}
						types={BRAND_ASSET_TYPES}
						messages={{
							tooBig: t("appearance.loginImage.tooBig"),
							badType: t("appearance.logo.badType"),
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
