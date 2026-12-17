import {
	type InstanceAppearance,
	normalizeHex,
	PRIORITIES,
	type PrioritiesAppearance,
	UpdateInstanceAppearanceInput,
	UpdateWorkspaceAppearanceInput,
	WEEK_STARTS,
	type WeekStart,
	type WorkspaceAppearance,
} from "@ocicat/shared";
import { type FormEvent, useId, useState } from "react";
import {
	useUpdateInstanceAppearance,
	useUpdateWorkspaceAppearance,
} from "../../api/appearance";
import { useT } from "../../i18n";
import { Button, Field, Input, Select, useToast } from "../../ui";
import { CheckRow } from "../common/CheckRow";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import { AccentField } from "./AccentField";
import styles from "./Appearance.module.css";
import { LoadingAnimationField } from "./LoadingAnimationField";
import { LoginImageField } from "./LoginImageField";
import { LogoField } from "./LogoField";
import { PrioritiesField } from "./PrioritiesField";
import { ThemePreview } from "./ThemePreview";

/** What the form edits. `accent` is the last valid color, `accentText` what is typed (the two differ while it is half-written). */
interface Draft {
	name: string;
	accent: string | null;
	accentText: string;
	logoLightId: string | null;
	logoDarkId: string | null;
	faviconId: string | null;
	loginImageId: string | null;
	/** null = the cat; in a space, the installation's animation. */
	loadingAnimationId: string | null;
	/** null = a space inherits the installation's choice. */
	tintBackgrounds: boolean | null;
	priorities: PrioritiesAppearance;
	weekStartsOn: WeekStart;
}

export type AppearanceScope =
	| { kind: "instance"; saved: InstanceAppearance }
	| {
			kind: "workspace";
			workspaceId: string;
			saved: WorkspaceAppearance;
			/** What the space inherits where it chose nothing: the installation's published theme. */
			inherited: {
				name: string;
				accent: string;
				tintBackgrounds: boolean;
				logo: { light: string | null; dark: string | null };
				/** The installation's loading animation (`/brand/<id>`), or null for the cat. */
				loadingAnimation: string | null;
				priorities: PrioritiesAppearance;
			};
	  };

const FIELDS = [
	"name",
	"accent",
	"logoLightId",
	"logoDarkId",
	"faviconId",
	"loginImageId",
	"loadingAnimationId",
	"tintBackgrounds",
	"priorities",
	"weekStartsOn",
	"file",
] as const;

function draftOf(scope: AppearanceScope): Draft {
	if (scope.kind === "instance") {
		return { ...scope.saved, accentText: scope.saved.accent };
	}
	return {
		name: scope.inherited.name,
		accent: scope.saved.accent,
		accentText: scope.saved.accent ?? "",
		logoLightId: scope.saved.logoLightId,
		logoDarkId: scope.saved.logoDarkId,
		faviconId: null,
		loginImageId: null,
		loadingAnimationId: scope.saved.loadingAnimationId,
		tintBackgrounds: scope.saved.tintBackgrounds,
		priorities: scope.inherited.priorities,
		weekStartsOn: 1,
	};
}

const samePriority = (
	a: PrioritiesAppearance,
	b: PrioritiesAppearance,
): boolean =>
	PRIORITIES.every((p) => a[p].color === b[p].color && a[p].icon === b[p].icon);

/** Only what differs from what is saved, so saving never overwrites what someone else changed. */
function changes(
	scope: AppearanceScope,
	saved: AppearanceScope["saved"],
	draft: Draft,
): Record<string, unknown> {
	const patch: Record<string, unknown> = {};
	if (draft.accent !== saved.accent) patch.accent = draft.accent;
	if (draft.logoLightId !== saved.logoLightId)
		patch.logoLightId = draft.logoLightId;
	if (draft.logoDarkId !== saved.logoDarkId)
		patch.logoDarkId = draft.logoDarkId;
	if (draft.loadingAnimationId !== saved.loadingAnimationId)
		patch.loadingAnimationId = draft.loadingAnimationId;
	if (draft.tintBackgrounds !== saved.tintBackgrounds)
		patch.tintBackgrounds = draft.tintBackgrounds;
	if (scope.kind === "instance") {
		const s = saved as InstanceAppearance;
		if (draft.name !== s.name) patch.name = draft.name;
		if (draft.faviconId !== s.faviconId) patch.faviconId = draft.faviconId;
		if (draft.loginImageId !== s.loginImageId)
			patch.loginImageId = draft.loginImageId;
		if (!samePriority(draft.priorities, s.priorities))
			patch.priorities = draft.priorities;
		if (draft.weekStartsOn !== s.weekStartsOn)
			patch.weekStartsOn = draft.weekStartsOn;
	}
	return patch;
}

/** The appearance of the installation or of one space: fields on one side, the live preview above them. */
export function AppearanceForm({ scope }: { scope: AppearanceScope }) {
	const t = useT();
	const toast = useToast();
	const isInstance = scope.kind === "instance";
	const updateInstance = useUpdateInstanceAppearance();
	const updateWorkspace = useUpdateWorkspaceAppearance(
		scope.kind === "workspace" ? scope.workspaceId : "",
	);
	const saving = isInstance ? updateInstance : updateWorkspace;
	const form = useFormErrors(FIELDS);
	const [draft, setDraft] = useState<Draft>(() => draftOf(scope));
	// What the draft started from (reset on save and on Discard). A refetch that brings someone
	// else's change must not make untouched fields look edited, or Save would revert it.
	const [baseline, setBaseline] = useState(scope.saved);
	// Bumped to start the logo fields afresh (their own messages go with it).
	const [epoch, setEpoch] = useState(0);
	const patch = changes(scope, baseline, draft);
	const dirty = Object.keys(patch).length > 0 || accentText(draft) !== null;
	const inheritedAccent =
		scope.kind === "workspace" ? scope.inherited.accent : null;
	const effectiveAccent = draft.accent ?? inheritedAccent ?? "";
	const effectiveTint =
		draft.tintBackgrounds ??
		(scope.kind === "workspace" ? scope.inherited.tintBackgrounds : true);
	const tintHintId = useId();
	const inheritedLogo =
		scope.kind === "workspace" ? scope.inherited.logo : null;
	const set = (over: Partial<Draft>) => setDraft((d) => ({ ...d, ...over }));

	function setAccentText(text: string) {
		const valid = normalizeHex(text);
		// A space may empty the box to inherit; the last valid color stays while the text is wrong.
		set({
			accentText: text,
			accent: valid ?? (text === "" && !isInstance ? null : draft.accent),
		});
	}

	function accentText(d: Draft): string | null {
		if (d.accentText === "" && !isInstance) return null;
		return normalizeHex(d.accentText) ? null : d.accentText;
	}

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (saving.isPending || !dirty) return;
		const errors: Record<string, string> = {};
		if (accentText(draft) !== null)
			errors.accent = t("appearance.accent.invalid");
		const checked =
			scope.kind === "instance"
				? validate(UpdateInstanceAppearanceInput, patch)
				: validate(UpdateWorkspaceAppearanceInput, patch);
		if (!checked.ok) Object.assign(errors, checked.errors);
		if (Object.keys(errors).length > 0 || !checked.ok) return form.fail(errors);
		form.clear();
		try {
			if (scope.kind === "instance") {
				const answer = await updateInstance.mutateAsync(
					checked.data as UpdateInstanceAppearanceInput,
				);
				setDraft(draftOf({ ...scope, saved: answer.appearance }));
				setBaseline(answer.appearance);
			} else {
				const answer = await updateWorkspace.mutateAsync(
					checked.data as UpdateWorkspaceAppearanceInput,
				);
				setDraft(draftOf({ ...scope, saved: answer.appearance }));
				setBaseline(answer.appearance);
			}
			setEpoch((n) => n + 1);
			form.formRef.current?.focus();
			toast.show({ title: t("common.saved"), tone: "success" });
		} catch (error) {
			form.failFrom(error);
		}
	}

	function discard() {
		form.clear();
		setDraft(draftOf(scope));
		setBaseline(scope.saved);
		setEpoch((n) => n + 1);
		form.formRef.current?.focus();
	}

	const previewName =
		scope.kind === "instance" ? draft.name : scope.inherited.name;
	// Logos go as a pair, as the server builds them: a space with either logo of its own shows its
	// own pair; with none, the installation's.
	const ownLogo = draft.logoLightId !== null || draft.logoDarkId !== null;
	const previewLogo =
		ownLogo || !inheritedLogo
			? {
					light: draft.logoLightId ? `/brand/${draft.logoLightId}` : null,
					dark: draft.logoDarkId ? `/brand/${draft.logoDarkId}` : null,
				}
			: inheritedLogo;

	return (
		<section>
			<SectionHeader
				title={t("appearance.title")}
				description={t(
					isInstance
						? "appearance.description.instance"
						: "appearance.description.workspace",
				)}
			/>
			<ThemePreview
				accent={effectiveAccent}
				tint={effectiveTint}
				name={previewName}
				logo={previewLogo}
				priorities={draft.priorities}
			/>
			<form
				ref={form.formRef}
				tabIndex={-1}
				aria-label={t("appearance.title")}
				className={styles.form}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				{isInstance ? (
					<Field
						label={t("appearance.name")}
						error={form.fieldErrors.name}
						required
					>
						<Input
							name="name"
							value={draft.name}
							onChange={(e) => set({ name: e.target.value })}
						/>
					</Field>
				) : null}
				<AccentField
					text={draft.accentText}
					accent={effectiveAccent}
					inheritedFrom={inheritedAccent ?? undefined}
					error={
						form.fieldErrors.accent ??
						(accentText(draft) === null
							? undefined
							: t("appearance.accent.invalid"))
					}
					onTextChange={setAccentText}
				/>
				<div className={styles.tint}>
					<CheckRow
						flush
						checked={effectiveTint}
						onChange={(tintBackgrounds) => set({ tintBackgrounds })}
						describedBy={
							form.fieldErrors.tintBackgrounds
								? `${tintHintId} ${tintHintId}-error`
								: tintHintId
						}
					>
						{t("appearance.tint")}
					</CheckRow>
					<p id={tintHintId} className={styles.tintHint}>
						{t("appearance.tint.hint")}
						{draft.tintBackgrounds === null
							? ` ${t("appearance.tint.inherited")}`
							: null}
					</p>
					{form.fieldErrors.tintBackgrounds ? (
						<p id={`${tintHintId}-error`} className={styles.tintError}>
							{form.fieldErrors.tintBackgrounds}
						</p>
					) : null}
				</div>
				<LogoField
					key={`light-${epoch}`}
					label={t("appearance.logoLight")}
					value={draft.logoLightId}
					onChange={(id) => set({ logoLightId: id })}
					{...(scope.kind === "workspace"
						? { workspaceId: scope.workspaceId }
						: {})}
					emptyText={t(
						isInstance || ownLogo
							? "appearance.logo.none"
							: "appearance.logo.inherited",
					)}
					error={form.fieldErrors.logoLightId ?? form.fieldErrors.file}
				/>
				<LogoField
					key={`dark-${epoch}`}
					label={t("appearance.logoDark")}
					value={draft.logoDarkId}
					onChange={(id) => set({ logoDarkId: id })}
					{...(scope.kind === "workspace"
						? { workspaceId: scope.workspaceId }
						: {})}
					emptyText={t(
						isInstance || ownLogo
							? "appearance.logo.none"
							: "appearance.logo.inherited",
					)}
					error={form.fieldErrors.logoDarkId}
				/>
				{isInstance ? (
					<>
						<LogoField
							key={`favicon-${epoch}`}
							label={t("appearance.favicon")}
							value={draft.faviconId}
							onChange={(id) => set({ faviconId: id })}
							emptyText={t("appearance.logo.none")}
							error={form.fieldErrors.faviconId}
						/>
						<LoginImageField
							key={`login-${epoch}`}
							value={draft.loginImageId}
							onChange={(id) => set({ loginImageId: id })}
							error={form.fieldErrors.loginImageId}
						/>
						<LoadingAnimationField
							key={`loading-${epoch}`}
							value={draft.loadingAnimationId}
							onChange={(id) => set({ loadingAnimationId: id })}
							error={form.fieldErrors.loadingAnimationId}
						/>
						<PrioritiesField
							value={draft.priorities}
							onChange={(priorities) => set({ priorities })}
						/>
						<Field
							label={t("appearance.weekStart")}
							error={form.fieldErrors.weekStartsOn}
						>
							<Select
								options={WEEK_STARTS.map((day) => ({
									value: String(day),
									label: t(`appearance.week.${day}`),
								}))}
								value={String(draft.weekStartsOn)}
								onValueChange={(v) =>
									set({
										weekStartsOn:
											WEEK_STARTS.find((day) => String(day) === v) ?? 1,
									})
								}
							/>
						</Field>
					</>
				) : (
					<>
						<LoadingAnimationField
							key={`loading-${epoch}`}
							value={draft.loadingAnimationId}
							onChange={(id) => set({ loadingAnimationId: id })}
							workspaceId={scope.workspaceId}
							inherited={scope.inherited.loadingAnimation}
							error={form.fieldErrors.loadingAnimationId}
						/>
						<div>
							<Button
								disabled={
									draft.accent === null &&
									draft.tintBackgrounds === null &&
									draft.logoLightId === null &&
									draft.logoDarkId === null &&
									draft.loadingAnimationId === null
								}
								onClick={() => {
									set({
										accent: null,
										accentText: "",
										tintBackgrounds: null,
										logoLightId: null,
										logoDarkId: null,
										loadingAnimationId: null,
									});
									setEpoch((n) => n + 1);
									// The button disables itself: keep the keyboard in the form.
									form.formRef.current?.focus();
								}}
							>
								{t("appearance.useInstance")}
							</Button>
						</div>
					</>
				)}
				<div className={styles.formActions}>
					<Button
						type="submit"
						variant="primary"
						loading={saving.isPending}
						disabled={!dirty}
					>
						{t("common.save")}
					</Button>
					<Button disabled={!dirty || saving.isPending} onClick={discard}>
						{t("appearance.discard")}
					</Button>
				</div>
			</form>
		</section>
	);
}
