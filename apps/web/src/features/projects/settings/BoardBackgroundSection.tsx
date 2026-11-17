import {
	BOARD_BACKGROUND_MAX_BYTES,
	BOARD_BACKGROUND_TYPES,
	type ColorName,
	type ProjectDetailDTO,
	sniffImageType,
} from "@cactusdeck/pulso-shared";
import { type ChangeEvent, useState } from "react";
import {
	useRemoveBoardBackground,
	useSetBoardColor,
	useUploadBoardImage,
} from "../../../api/boardBackground";
import { useT } from "../../../i18n";
import {
	Button,
	ColorPicker,
	Field,
	useFieldControl,
	useToast,
} from "../../../ui";
import { backdropVars } from "../../board/backdrop";
import { focusHeading } from "../../common/focusHeading";
import { SectionHeader } from "../../common/SectionHeader";
import { describeError } from "../../common/validation";
import styles from "./ProjectSettings.module.css";

/** The file's own bytes decide the type (the server does too); checking here only saves a round trip. */
async function checkFile(file: File): Promise<"tooBig" | "badType" | null> {
	if (file.size > BOARD_BACKGROUND_MAX_BYTES) return "tooBig";
	const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
	const type = sniffImageType(head);
	return type !== null &&
		(BOARD_BACKGROUND_TYPES as readonly string[]).includes(type)
		? null
		: "badType";
}

/**
 * Settings → General → the board's background: a preview of what is there now, a palette color,
 * an image upload, and the way back to none. Each one is saved at once.
 */
export function BoardBackgroundSection({
	project,
	workspaceId,
}: {
	project: ProjectDetailDTO;
	workspaceId: string;
}) {
	const t = useT();
	const toast = useToast();
	const setColor = useSetBoardColor(workspaceId);
	const remove = useRemoveBoardBackground(workspaceId);
	const current = project.background;
	const [color, setDraft] = useState<ColorName>(
		current?.kind === "color" ? current.color : project.color,
	);
	const [problem, setProblem] = useState<string | null>(null);
	const sameColor = current?.kind === "color" && current.color === color;

	/** A refusal of the color or of the removal: the image field keeps its own messages. */
	const refused = (error: unknown) =>
		toast.show({
			title: describeError(error).form ?? t("errors.generic"),
			tone: "error",
		});

	async function applyColor() {
		setProblem(null);
		try {
			await setColor.mutateAsync({ id: project.id, color });
			toast.show({ title: t("boardBackground.saved"), tone: "success" });
		} catch (error) {
			refused(error);
		}
	}

	async function removeIt() {
		setProblem(null);
		try {
			await remove.mutateAsync({ id: project.id });
			// The button just used is gone with the background.
			focusHeading();
			toast.show({ title: t("boardBackground.removed"), tone: "success" });
		} catch (error) {
			refused(error);
		}
	}

	return (
		<section className={styles.card}>
			<SectionHeader
				title={t("boardBackground.title")}
				description={t("boardBackground.help")}
			/>
			<div
				className={styles.boardPreview}
				data-board-preview={current?.kind ?? "none"}
				style={current ? backdropVars(current) : undefined}
			>
				<span className={styles.boardPreviewColumn}>
					{current
						? t("boardBackground.previewText")
						: t("boardBackground.none")}
				</span>
			</div>
			<div className={styles.fieldset}>
				<span className={styles.legend}>{t("boardBackground.color")}</span>
				<ColorPicker
					value={color}
					onChange={setDraft}
					aria-label={t("boardBackground.color")}
				/>
				<div>
					<Button
						disabled={sameColor || setColor.isPending}
						onClick={() => void applyColor()}
					>
						{t("boardBackground.useColor")}
					</Button>
				</div>
			</div>
			<Field
				label={t("boardBackground.image")}
				hint={t("boardBackground.imageHint")}
				error={problem ?? undefined}
			>
				<ImageControl
					projectId={project.id}
					workspaceId={workspaceId}
					hasImage={current?.kind === "image"}
					onProblem={setProblem}
				/>
			</Field>
			{current ? (
				<div>
					<Button
						variant="ghost"
						disabled={remove.isPending}
						onClick={() => void removeIt()}
					>
						{t("boardBackground.remove")}
					</Button>
				</div>
			) : null}
		</section>
	);
}

function ImageControl({
	projectId,
	workspaceId,
	hasImage,
	onProblem,
}: {
	projectId: string;
	workspaceId: string;
	hasImage: boolean;
	onProblem(message: string | null): void;
}) {
	const t = useT();
	const toast = useToast();
	const control = useFieldControl();
	const upload = useUploadBoardImage(workspaceId);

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
			return onProblem(t("boardBackground.readError"));
		}
		if (rejected) return onProblem(t(`boardBackground.${rejected}`));
		try {
			await upload.mutateAsync({ id: projectId, file });
			toast.show({ title: t("boardBackground.saved"), tone: "success" });
		} catch (error) {
			onProblem(describeError(error).form ?? t("errors.generic"));
		}
	}

	return (
		<label
			className={styles.fileButton}
			data-busy={upload.isPending || undefined}
		>
			<span>
				{upload.isPending
					? t("boardBackground.uploading")
					: hasImage
						? t("boardBackground.replaceImage")
						: t("boardBackground.chooseImage")}
			</span>
			<input
				type="file"
				id={control.id}
				className={styles.fileInput}
				accept={BOARD_BACKGROUND_TYPES.join(",")}
				disabled={upload.isPending}
				aria-describedby={control.describedBy}
				aria-invalid={control.invalid || undefined}
				onChange={(e) => void onFile(e)}
			/>
		</label>
	);
}
