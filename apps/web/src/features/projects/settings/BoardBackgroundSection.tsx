import {
	BOARD_BACKGROUND_MAX_BYTES,
	BOARD_BACKGROUND_TYPES,
	type ColorName,
	type ProjectDetailDTO,
} from "@cactusdeck/pulso-shared";
import { useState } from "react";
import {
	useRemoveBoardBackground,
	useSetBoardColor,
	useUploadBoardImage,
} from "../../../api/boardBackground";
import { useT } from "../../../i18n";
import { Button, ColorPicker, Field, useToast } from "../../../ui";
import { backdropVars } from "../../board/backdrop";
import { focusHeading } from "../../common/focusHeading";
import { ImageFileButton } from "../../common/ImageFileButton";
import { SectionHeader } from "../../common/SectionHeader";
import { describeError } from "../../common/validation";
import styles from "./ProjectSettings.module.css";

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
	const upload = useUploadBoardImage(workspaceId);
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
					{/* Not `disabled`: a native disabled button drops the focus to the page once the
					    color is saved (it is the board's now), and it is used from the keyboard. */}
					<Button
						aria-disabled={sameColor || setColor.isPending || undefined}
						onClick={() => {
							if (!sameColor && !setColor.isPending) void applyColor();
						}}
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
				<div>
					<ImageFileButton
						text={
							upload.isPending
								? t("boardBackground.uploading")
								: current?.kind === "image"
									? t("boardBackground.replaceImage")
									: t("boardBackground.chooseImage")
						}
						busy={upload.isPending}
						maxBytes={BOARD_BACKGROUND_MAX_BYTES}
						types={BOARD_BACKGROUND_TYPES}
						messages={{
							tooBig: t("boardBackground.tooBig"),
							badType: t("boardBackground.badType"),
							readError: t("boardBackground.readError"),
						}}
						onProblem={setProblem}
						onFile={async (file) => {
							await upload.mutateAsync({ id: project.id, file });
							toast.show({
								title: t("boardBackground.saved"),
								tone: "success",
							});
						}}
					/>
				</div>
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
