import {
	CreateViewInput,
	type ViewConfig,
	type ViewDTO,
} from "@cactusdeck/pulso-shared";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useId,
	useState,
} from "react";
import { useCreateView, useUpdateView } from "../../api/views";
import { useT } from "../../i18n";
import { Button, Dialog, Field, Input } from "../../ui";
import { CheckRow } from "../common/CheckRow";
import { FormError } from "../common/FormError";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import styles from "./ViewPicker.module.css";

const NAME_FIELDS = ["name"] as const;
const nameSchema = CreateViewInput.pick({ name: true });

/**
 * Names a view: "Guardar vista" saves `config` as a new one (personal, or shared with whoever sees
 * the scope); "Renombrar vista" changes the name of `view`. Nothing here knows about projects beyond
 * `projectId` (null for a view of the whole workspace) and the wording of the share box.
 */
export function SaveViewDialog({
	open,
	onOpenChange,
	returnFocusTo,
	workspaceId,
	projectId,
	config,
	rename,
	canShare,
	notSharedBecause = "guest",
	onSaved,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	returnFocusTo?: RefObject<HTMLElement | null>;
	workspaceId: string;
	/** The project the view belongs to; null for a view of the whole workspace. */
	projectId: string | null;
	/** What a new view stores (ignored when renaming). */
	config: ViewConfig;
	/** The view to rename; without it the dialog saves a new one. */
	rename?: ViewDTO | undefined;
	/** False for guests (or where the person may not write): the box is shown, disabled, with the reason. */
	canShare: boolean;
	/** Why `canShare` is false: a guest of the workspace, or the project's `rights`. */
	notSharedBecause?: "guest" | "rights";
	onSaved(view: ViewDTO): void;
}) {
	const t = useT();
	const create = useCreateView(workspaceId);
	const update = useUpdateView(workspaceId);
	const form = useFormErrors(NAME_FIELDS);
	const [name, setName] = useState("");
	const [shared, setShared] = useState(false);
	const reasonId = useId();
	const { clear } = form;
	const initial = rename?.name ?? "";
	useEffect(() => {
		if (!open) return;
		setName(initial);
		setShared(false);
		clear();
	}, [open, initial, clear]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		form.clear();
		const result = validate(nameSchema, { name }, ["name"]);
		if (!result.ok)
			return form.fail({
				name: result.errors.name ?? t("validation.invalid"),
			});
		try {
			const saved = rename
				? await update.mutateAsync({ id: rename.id, name: result.data.name })
				: await create.mutateAsync({
						projectId,
						name: result.data.name,
						shared: canShare && shared,
						config,
					});
			onSaved(saved);
			onOpenChange(false);
		} catch (e) {
			form.failFrom(e);
		}
	}

	const pending = create.isPending || update.isPending;
	return (
		<Dialog
			open={open}
			onOpenChange={onOpenChange}
			{...(returnFocusTo ? { returnFocusTo } : {})}
			title={
				rename ? t("views.dialog.renameTitle") : t("views.dialog.saveTitle")
			}
		>
			<form
				ref={form.formRef}
				className={styles.form}
				onSubmit={submit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field
					label={t("views.dialog.name")}
					error={form.fieldErrors.name}
					required
				>
					<Input
						value={name}
						onChange={(e) => setName(e.target.value)}
						autoComplete="off"
						maxLength={60}
					/>
				</Field>
				{rename ? null : (
					<div>
						<CheckRow
							checked={canShare && shared}
							onChange={setShared}
							disabled={!canShare}
							{...(canShare ? {} : { describedBy: reasonId })}
						>
							{t(
								projectId === null
									? "views.share.workspace"
									: "views.share.project",
							)}
						</CheckRow>
						{canShare ? null : (
							<p id={reasonId} className={styles.reason}>
								{t(
									notSharedBecause === "guest"
										? "views.dialog.guestShare"
										: "views.dialog.rightsShare",
								)}
							</p>
						)}
					</div>
				)}
				<div className={styles.actions}>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button type="submit" variant="primary" loading={pending}>
						{t("views.save")}
					</Button>
				</div>
			</form>
		</Dialog>
	);
}
