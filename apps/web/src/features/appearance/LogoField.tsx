import {
	BRAND_ASSET_MAX_BYTES,
	BRAND_ASSET_TYPES,
	sniffImageType,
} from "@cactusdeck/pulso-shared";
import { type ChangeEvent, useState } from "react";
import { useUploadBrandAsset } from "../../api/appearance";
import { useT } from "../../i18n";
import { Button, Field, useFieldControl } from "../../ui";
import { describeError } from "../common/validation";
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

/** The file's own bytes decide the type (the server does too); a client-side check only saves a round trip. */
async function checkFile(file: File): Promise<"tooBig" | "badType" | null> {
	if (file.size > BRAND_ASSET_MAX_BYTES) return "tooBig";
	const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	const type = sniffImageType(head);
	return type !== null &&
		(BRAND_ASSET_TYPES as readonly string[]).includes(type)
		? null
		: "badType";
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
	const control = useFieldControl();
	const upload = useUploadBrandAsset(workspaceId);

	async function onFile(event: ChangeEvent<HTMLInputElement>) {
		const input = event.target;
		const file = input.files?.[0];
		// Choosing the same file again must fire a change.
		input.value = "";
		if (!file) return;
		onProblem(null);
		let rejected: Awaited<ReturnType<typeof checkFile>>;
		try {
			rejected = await checkFile(file);
		} catch {
			return onProblem(t("appearance.logo.readError"));
		}
		if (rejected) return onProblem(t(`appearance.logo.${rejected}`));
		try {
			onChange((await upload.mutateAsync(file)).id);
		} catch (error) {
			onProblem(describeError(error).form ?? t("errors.generic"));
		}
	}

	return (
		<div className={styles.logo}>
			<span className={styles.thumb}>
				{value ? (
					<img src={`/brand/${value}`} alt="" />
				) : (
					<span className={styles.thumbEmpty}>{emptyText}</span>
				)}
			</span>
			<div className={styles.logoActions}>
				<label
					className={styles.fileButton}
					data-busy={upload.isPending || undefined}
				>
					<span>
						{upload.isPending
							? t("appearance.logo.uploading")
							: value
								? t("appearance.logo.replace")
								: t("appearance.logo.choose")}
					</span>
					<input
						type="file"
						id={control.id}
						className={styles.fileInput}
						accept={BRAND_ASSET_TYPES.join(",")}
						disabled={upload.isPending}
						aria-describedby={control.describedBy}
						aria-invalid={control.invalid || undefined}
						onChange={(e) => void onFile(e)}
					/>
				</label>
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
