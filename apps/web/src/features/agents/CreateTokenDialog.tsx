import {
	type CreatedTokenDTO,
	CreateTokenInput,
	type ProjectDTO,
	TOKEN_EXPIRY_DAYS,
	type TokenScope,
} from "@cactusdeck/pulso-shared";
import {
	type FormEvent,
	type RefObject,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useCreateAgentToken } from "../../api/agents";
import { useCreateToken } from "../../api/tokens";
import { useT } from "../../i18n";
import { Button, Dialog, Field, Input, MultiPicker, Select } from "../../ui";
import { FormError } from "../common/FormError";
import { describeError, validate } from "../common/validation";
import styles from "./Agents.module.css";

type Expiry = "never" | `${(typeof TOKEN_EXPIRY_DAYS)[number]}`;

/** Name, what the token may do, which projects, and when it stops working. */
export function CreateTokenDialog({
	open,
	onOpenChange,
	workspaceId,
	projects,
	onCreated,
	agentId,
	returnFocusTo,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	workspaceId: string;
	projects: ProjectDTO[];
	onCreated(token: CreatedTokenDTO): void;
	/** Makes the token for this agent member instead of for the signed-in person. */
	agentId?: string;
	/** Where focus goes on close: the secret's copy button, which exists by then. */
	returnFocusTo?: RefObject<HTMLElement | null>;
}) {
	const t = useT();
	const own = useCreateToken(workspaceId);
	const forAgent = useCreateAgentToken(workspaceId, agentId ?? "");
	const create = agentId ? forAgent : own;
	const [name, setName] = useState("");
	const [scope, setScope] = useState<TokenScope>("read");
	const [all, setAll] = useState(true);
	const [picked, setPicked] = useState<string[]>([]);
	const [expiry, setExpiry] = useState<Expiry>("90");
	const [invalid, setInvalid] = useState<Record<string, string>>({});
	const [error, setError] = useState<string | null>(null);
	// Focus goes to the secret's copy button only after a token was made here; cancelling returns
	// it to whoever opened the dialog (an older secret block may still be on screen).
	const madeOne = useRef(false);
	const focusTarget = useMemo<RefObject<HTMLElement | null>>(
		() => ({
			get current() {
				return madeOne.current ? (returnFocusTo?.current ?? null) : null;
			},
			set current(_value) {},
		}),
		[returnFocusTo],
	);

	// A fresh form every time it opens (a refusal keeps what was typed while it stays open).
	useEffect(() => {
		if (!open) return;
		madeOne.current = false;
		setName("");
		setScope("read");
		setAll(true);
		setPicked([]);
		setExpiry("90");
		setInvalid({});
		setError(null);
	}, [open]);

	async function submit(event: FormEvent) {
		event.preventDefault();
		setError(null);
		if (!all && picked.length === 0) {
			setInvalid({});
			setError(t("agents.create.noProjects"));
			return;
		}
		const result = validate(
			CreateTokenInput,
			{
				workspaceId,
				name,
				scope,
				projectIds: all ? null : picked,
				expiresInDays: expiry === "never" ? null : Number(expiry),
			},
			["name"],
		);
		if (!result.ok) {
			setInvalid(result.errors);
			return;
		}
		setInvalid({});
		try {
			const created = await create.mutateAsync(result.data);
			madeOne.current = true;
			onCreated(created);
			// The secret now lives only in the caller's state, not in this mutation's result.
			create.reset();
			onOpenChange(false);
		} catch (e) {
			setError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const expiryOptions = [
		...TOKEN_EXPIRY_DAYS.map((days) => ({
			value: String(days),
			label:
				days === 365
					? t("agents.expiry.year")
					: t("agents.expiry.days", { n: days }),
		})),
		{ value: "never", label: t("agents.expiry.never") },
	];

	return (
		<Dialog
			open={open}
			{...(returnFocusTo ? { returnFocusTo: focusTarget } : {})}
			onOpenChange={onOpenChange}
			title={t("agents.create.title")}
			description={t("agents.create.description")}
			footer={
				<>
					<Button onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						type="submit"
						form="create-token-form"
						variant="primary"
						loading={create.isPending}
					>
						{t("agents.create.submit")}
					</Button>
				</>
			}
		>
			<form
				id="create-token-form"
				className={styles.form}
				onSubmit={submit}
				noValidate
			>
				<FormError message={error} />
				<Field label={t("agents.create.name")} error={invalid.name} required>
					<Input
						value={name}
						maxLength={60}
						autoComplete="off"
						placeholder={t("agents.create.namePlaceholder")}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<fieldset className={styles.fieldset}>
					<legend className={styles.legend}>{t("agents.create.scope")}</legend>
					<label className={styles.choice}>
						<input
							type="radio"
							name="scope"
							checked={scope === "read"}
							onChange={() => setScope("read")}
						/>
						<span>
							{t("agents.scope.read")}
							<small>{t("agents.scope.readHelp")}</small>
						</span>
					</label>
					<label className={styles.choice}>
						<input
							type="radio"
							name="scope"
							checked={scope === "write"}
							onChange={() => setScope("write")}
						/>
						<span>
							{t("agents.scope.write")}
							<small>{t("agents.scope.writeHelp")}</small>
						</span>
					</label>
				</fieldset>
				<fieldset className={styles.fieldset}>
					<legend className={styles.legend}>
						{t("agents.create.projects")}
					</legend>
					<label className={styles.choice}>
						<input
							type="radio"
							name="projects"
							checked={all}
							onChange={() => setAll(true)}
						/>
						<span>{t("agents.projects.all")}</span>
					</label>
					<label className={styles.choice}>
						<input
							type="radio"
							name="projects"
							checked={!all}
							onChange={() => setAll(false)}
						/>
						<span>{t("agents.projects.some")}</span>
					</label>
					{all ? null : (
						<MultiPicker
							label={t("agents.projects.picker")}
							filterPlaceholder={t("agents.projects.filter")}
							emptyText={t("agents.projects.empty")}
							items={projects.map((p) => ({
								id: p.id,
								label: `${p.name} (${p.key})`,
							}))}
							selected={picked}
							onToggle={(id, on) =>
								setPicked((cur) =>
									on ? [...cur, id] : cur.filter((x) => x !== id),
								)
							}
						/>
					)}
				</fieldset>
				<Field label={t("agents.create.expiry")}>
					<Select
						options={expiryOptions}
						value={expiry}
						onValueChange={(v) => setExpiry(v as Expiry)}
					/>
				</Field>
			</form>
		</Dialog>
	);
}
