import { UpdateWorkspaceInput } from "@cactusdeck/pulso-shared";
import { type FormEvent, useState } from "react";
import { useNavigate } from "react-router";
import { useUpdateWorkspace } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Field, Input, useToast } from "../../ui";
import { FormError } from "../common/FormError";
import { SectionHeader } from "../common/SectionHeader";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFormErrors } from "../common/useFormErrors";
import { validate } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import styles from "./Settings.module.css";

const FIELDS = ["name", "slug"] as const;

export default function WorkspacePage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("settings.nav.workspace"), workspace?.name);
	if (!workspace) return null;
	// Keyed by id so switching workspaces starts from that workspace's values.
	return <WorkspaceForm key={workspace.id} />;
}

function WorkspaceForm() {
	const t = useT();
	const navigate = useNavigate();
	const toast = useToast();
	const { workspace } = useShell();
	const update = useUpdateWorkspace(workspace?.id ?? "");
	const form = useFormErrors(FIELDS);
	const [name, setName] = useState(workspace?.name ?? "");
	const [slug, setSlug] = useState(workspace?.slug ?? "");
	if (!workspace) return null;
	const dirty = name !== workspace.name || slug !== workspace.slug;

	async function onSubmit(event: FormEvent) {
		event.preventDefault();
		if (update.isPending || !dirty) return;
		const result = validate(UpdateWorkspaceInput, { name, slug }, FIELDS);
		if (!result.ok) return form.fail(result.errors);
		form.clear();
		try {
			const saved = await update.mutateAsync(result.data);
			toast.show({ title: t("common.saved"), tone: "success" });
			if (saved.slug !== workspace?.slug) {
				navigate(`/w/${saved.slug}/settings/workspace`, { replace: true });
			}
		} catch (error) {
			form.failFrom(error);
		}
	}

	return (
		<section>
			<SectionHeader
				title={t("workspace.title")}
				description={t("workspace.description")}
			/>
			<form
				ref={form.formRef}
				className={styles.formCard}
				onSubmit={onSubmit}
				noValidate
			>
				<FormError message={form.formError} />
				<Field
					label={t("workspace.name")}
					error={form.fieldErrors.name}
					required
				>
					<Input
						name="name"
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
				</Field>
				<Field
					label={t("workspace.slug")}
					hint={t("workspace.slugHint", {
						path: `${window.location.host}/w/${slug || t("workspace.slugPlaceholder")}`,
					})}
					error={form.fieldErrors.slug}
					required
				>
					<Input
						name="slug"
						value={slug}
						autoCapitalize="none"
						spellCheck={false}
						onChange={(e) => setSlug(e.target.value.toLowerCase())}
					/>
				</Field>
				<div className={styles.formActions}>
					<Button
						type="submit"
						variant="primary"
						loading={update.isPending}
						disabled={!dirty}
					>
						{t("common.save")}
					</Button>
				</div>
			</form>
		</section>
	);
}
