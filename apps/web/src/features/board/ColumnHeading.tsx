import {
	CreateStatusInput,
	type StatusCategory,
	type StatusDTO,
	WIP_LIMIT_MAX,
} from "@ocicat/shared";
import {
	type FormEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useRef,
	useState,
} from "react";
import { useT } from "../../i18n";
import {
	Button,
	ColorPicker,
	Field,
	Input,
	Menu,
	type MenuItem,
	Popover,
	Select,
	useToast,
} from "../../ui";
import { MoreIcon, PlusIcon } from "../../ui/icons";
import { InlineName } from "../common/InlineName";
import { describeError, validate } from "../common/validation";
import {
	CATEGORIES,
	categoryKey,
	DEFAULT_COLOR,
} from "../projects/settings/statusCategories";
import { readWipLimit } from "../projects/settings/WipLimitField";
import styles from "./Board.module.css";
import { type ColumnTools, useColumnTools } from "./columnTools";

/** What `useColumnDrag` gives a column's heading. */
interface HeadingDrag {
	enabled: boolean;
	ref(node: HTMLElement | null): void;
	listeners: Record<string, unknown>;
}

/** The panels a column's menu opens next to its heading. */
type Panel = "color" | "wip" | "left" | "right";

/**
 * A column's heading: its title (a button that folds it, for a foldable one), and for whoever
 * manages the statuses a "⋯" menu (add a column beside it, rename, colour, task limit, move it
 * within its group, delete) and the heading itself to drag it within its group.
 */
export function ColumnHeading({
	status,
	title,
	foldable,
	open,
	onToggle,
	controls,
	drag,
}: {
	status: StatusDTO;
	/** The name, count and limit (`ColumnTitle`). */
	title: ReactNode;
	foldable: boolean;
	open: boolean;
	onToggle(): void;
	/** The id of what the fold button shows and hides. */
	controls?: string;
	drag: HeadingDrag;
}) {
	const t = useT();
	const tools = useColumnTools();
	const [renaming, setRenaming] = useState(false);
	const [panel, setPanel] = useState<Panel | null>(null);
	const menuButton = useRef<HTMLButtonElement>(null);
	const renameBox = useRef<HTMLSpanElement>(null);
	// After a rename the focus goes back to the menu, once it is drawn again.
	const [refocus, setRefocus] = useState(false);
	useEffect(() => {
		if (!refocus) return;
		menuButton.current?.focus();
		setRefocus(false);
	}, [refocus]);
	const heading = (
		<h2 className={styles.columnHead}>
			{foldable ? (
				<button
					type="button"
					className={styles.columnToggle}
					aria-expanded={open}
					aria-controls={controls}
					onClick={onToggle}
				>
					{title}
				</button>
			) : (
				<span className={styles.columnToggle}>{title}</span>
			)}
		</h2>
	);
	if (!tools) return heading;
	const done = () => {
		// Left with Enter or Escape the focus is still in the field; a click elsewhere keeps its own.
		const at = document.activeElement;
		setRefocus(
			!at || at === document.body || !!renameBox.current?.contains(at),
		);
		setRenaming(false);
	};
	return (
		<Popover
			aria-label={panelLabel(t, panel, status)}
			open={panel !== null}
			onOpenChange={(next) => {
				if (!next) setPanel(null);
			}}
			onCloseAutoFocus={(event) => {
				event.preventDefault();
				menuButton.current?.focus();
			}}
			anchor={
				<div
					ref={drag.ref}
					{...drag.listeners}
					className={styles.columnHeadRow}
					data-column-draggable={drag.enabled || undefined}
				>
					{renaming ? (
						<h2 className={styles.columnHead}>
							<span
								ref={renameBox}
								className={styles.columnRename}
								data-no-column-drag=""
							>
								<InlineName
									value={status.name}
									maxLength={40}
									label={t("statuses.nameOf", { name: status.name })}
									className={styles.columnRenameInput}
									onSave={async (name) => {
										await tools.update(status, { name });
									}}
									onDone={done}
								/>
							</span>
						</h2>
					) : (
						heading
					)}
					{open && !renaming ? (
						<ColumnMenu
							status={status}
							tools={tools}
							buttonRef={menuButton}
							onRename={() => setRenaming(true)}
							onPanel={setPanel}
						/>
					) : null}
				</div>
			}
		>
			{panel ? (
				<ColumnPanel
					panel={panel}
					status={status}
					tools={tools}
					onClose={() => setPanel(null)}
				/>
			) : null}
		</Popover>
	);
}

function panelLabel(
	t: ReturnType<typeof useT>,
	panel: Panel | null,
	status: StatusDTO,
): string {
	if (panel === "color") return t("statuses.colorOf", { name: status.name });
	if (panel === "wip") return t("statuses.wipOf", { name: status.name });
	if (panel === "left") return t("board.columns.addLeft");
	if (panel === "right") return t("board.columns.addRight");
	return t("board.columns.menu", { name: status.name });
}

/** The "⋯" of a column's heading. What opens next to the heading waits until the menu has closed. */
function ColumnMenu({
	status,
	tools,
	buttonRef,
	onRename,
	onPanel,
}: {
	status: StatusDTO;
	tools: ColumnTools;
	buttonRef: RefObject<HTMLButtonElement | null>;
	onRename(): void;
	onPanel(panel: Panel): void;
}) {
	const t = useT();
	// The choice is acted on as the menu closes, so focus can go to the field it opens.
	const chosen = useRef<Panel | "rename" | null>(null);
	const choose = (what: Panel | "rename") => () => {
		chosen.current = what;
	};
	const left = tools.stepTarget(status, -1);
	const right = tools.stepTarget(status, 1);
	const items: MenuItem[] = [
		{
			id: "add-left",
			label: t("board.columns.addLeft"),
			onSelect: choose("left"),
		},
		{
			id: "add-right",
			label: t("board.columns.addRight"),
			onSelect: choose("right"),
		},
		{ separator: true },
		{
			id: "rename",
			label: t("board.columns.rename"),
			onSelect: choose("rename"),
		},
		{ id: "color", label: t("board.columns.color"), onSelect: choose("color") },
		{ id: "wip", label: t("board.columns.wip"), onSelect: choose("wip") },
		{ separator: true },
		{
			id: "move-left",
			label: t("board.columns.moveLeft"),
			disabled: left === undefined,
			onSelect: () => tools.step(status, -1),
		},
		{
			id: "move-right",
			label: t("board.columns.moveRight"),
			disabled: right === undefined,
			onSelect: () => tools.step(status, 1),
		},
		{ separator: true },
		{
			id: "delete",
			label: t("statuses.delete"),
			tone: "danger",
			onSelect: tools.remove(status),
		},
	];
	return (
		<Menu
			align="end"
			items={items}
			onCloseAutoFocus={(event) => {
				const what = chosen.current;
				chosen.current = null;
				if (what === null) return;
				event.preventDefault();
				if (what === "rename") onRename();
				else onPanel(what);
			}}
			trigger={
				<Button
					ref={buttonRef}
					variant="ghost"
					size="sm"
					className={styles.columnMenuButton}
					data-no-column-drag=""
					aria-label={t("board.columns.menu", { name: status.name })}
				>
					<MoreIcon />
				</Button>
			}
		/>
	);
}

/** What a column's menu opens next to its heading: its colour, its limit, or a new column beside it. */
function ColumnPanel({
	panel,
	status,
	tools,
	onClose,
}: {
	panel: Panel;
	status: StatusDTO;
	tools: ColumnTools;
	onClose(): void;
}) {
	const t = useT();
	if (panel === "color")
		return (
			<div className={styles.panel}>
				<ColorPicker
					value={status.color}
					aria-label={t("statuses.colorOf", { name: status.name })}
					onChange={(color) => {
						tools.update(status, { color }).catch(() => {});
						onClose();
					}}
				/>
			</div>
		);
	if (panel === "wip")
		return <WipForm status={status} tools={tools} onDone={onClose} />;
	const left = panel === "left";
	const index = tools.statuses.findIndex((s) => s.id === status.id);
	return (
		<AddColumnForm
			tools={tools}
			category={status.category}
			afterStatusId={left ? (tools.statuses[index - 1]?.id ?? null) : status.id}
			note={t(left ? "board.columns.addLeftOf" : "board.columns.addRightOf", {
				name: status.name,
				group: tools.groupOf(status),
			})}
			onDone={onClose}
		/>
	);
}

/** A column's task limit: a whole number from 1 to 999, empty for none. */
function WipForm({
	status,
	tools,
	onDone,
}: {
	status: StatusDTO;
	tools: ColumnTools;
	onDone(): void;
}) {
	const t = useT();
	const [value, setValue] = useState(status.wipLimit?.toString() ?? "");
	const [invalid, setInvalid] = useState<string | undefined>();
	const [saving, setSaving] = useState(false);

	async function submit(event: FormEvent) {
		event.preventDefault();
		const limit = readWipLimit(value);
		if (limit === undefined)
			return setInvalid(t("statuses.wipInvalid", { max: WIP_LIMIT_MAX }));
		setInvalid(undefined);
		if (limit === status.wipLimit) return onDone();
		setSaving(true);
		try {
			await tools.update(status, { wipLimit: limit });
			onDone();
		} catch {
			// The toast says why; the field keeps what was typed.
		} finally {
			setSaving(false);
		}
	}

	return (
		<form className={styles.panel} onSubmit={submit} noValidate>
			<div className={styles.addRow}>
				<Field
					label={t("board.columns.wip")}
					hint={t("board.columns.wipHelp")}
					error={invalid}
				>
					<Input
						type="number"
						inputMode="numeric"
						min={1}
						max={WIP_LIMIT_MAX}
						step={1}
						value={value}
						placeholder={t("statuses.wipPlaceholder")}
						onChange={(e) => setValue(e.target.value)}
					/>
				</Field>
				<Button type="submit" loading={saving}>
					{t("common.save")}
				</Button>
			</div>
		</form>
	);
}

/**
 * A new column: its name and, unless it goes beside another column (`category` given), its group.
 * The button stays on the name's line when a message shows under it.
 */
function AddColumnForm({
	tools,
	category: fixed,
	afterStatusId,
	note,
	onDone,
}: {
	tools: ColumnTools;
	/** The group of the column it goes beside; left out, the person picks one. */
	category?: StatusCategory;
	/** Where it goes (see `CreateStatusInput`); left out, at the end of its group. */
	afterStatusId?: string | null;
	/** Says where it goes. */
	note?: string;
	onDone(): void;
}) {
	const t = useT();
	const toast = useToast();
	const [name, setName] = useState("");
	const [chosen, setChosen] = useState<StatusCategory>("started");
	const [invalid, setInvalid] = useState<string | undefined>();
	const [saving, setSaving] = useState(false);
	const category = fixed ?? chosen;

	async function submit(event: FormEvent) {
		event.preventDefault();
		const result = validate(
			CreateStatusInput,
			{
				name,
				category,
				color: DEFAULT_COLOR[category],
				...(afterStatusId === undefined ? {} : { afterStatusId }),
			},
			["name"],
		);
		if (!result.ok)
			return setInvalid(result.errors.name ?? t("validation.invalid"));
		setInvalid(undefined);
		setSaving(true);
		try {
			const created = await tools.create(result.data);
			toast.show({
				title: t("board.columns.added", { name: created.name }),
				tone: "success",
			});
			onDone();
			// The new column may be off screen, in the middle of the board.
			requestAnimationFrame(() =>
				document.getElementById(`column-${created.id}`)?.scrollIntoView?.({
					block: "nearest",
					inline: "nearest",
				}),
			);
		} catch (e) {
			const said = describeError(e, { fields: ["name"] });
			setInvalid(said.field?.message ?? said.form);
		} finally {
			setSaving(false);
		}
	}

	return (
		<form className={styles.panel} onSubmit={submit} noValidate>
			{note ? <p className={styles.panelNote}>{note}</p> : null}
			<div className={styles.addRow}>
				<Field label={t("board.columns.name")} error={invalid}>
					<Input
						value={name}
						maxLength={40}
						autoComplete="off"
						placeholder={t("board.columns.namePlaceholder")}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<Button type="submit" variant="primary" loading={saving}>
					{t("board.columns.addButton")}
				</Button>
			</div>
			{fixed ? null : (
				<Field
					label={t("board.columns.group")}
					hint={t("board.columns.groupHelp")}
				>
					<Select
						value={chosen}
						onValueChange={(next) => setChosen(next as StatusCategory)}
						options={CATEGORIES.map((c) => ({
							value: c,
							label: t(categoryKey(c)),
						}))}
					/>
				</Field>
			)}
		</form>
	);
}

/**
 * "+ Añadir columna" after the last column, for whoever manages the statuses: a name and a group,
 * and the column goes at the end of its group.
 */
export function AddColumn() {
	const t = useT();
	const tools = useColumnTools();
	const [open, setOpen] = useState(false);
	if (!tools) return null;
	return (
		<Popover
			aria-label={t("board.columns.addTitle")}
			open={open}
			onOpenChange={setOpen}
			trigger={
				<button type="button" className={styles.addColumn}>
					<PlusIcon />
					{t("board.columns.add")}
				</button>
			}
		>
			<AddColumnForm tools={tools} onDone={() => setOpen(false)} />
		</Popover>
	);
}
