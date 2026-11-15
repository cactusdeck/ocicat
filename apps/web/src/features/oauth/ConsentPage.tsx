import { useState } from "react";
import { useSearchParams } from "react-router";
import { ApiError } from "../../api/client";
import { useConsentDecision, useConsentRequest } from "../../api/oauth";
import { useInstance } from "../../api/queries";
import { useT } from "../../i18n";
import { Button, Field, MultiPicker, Select, Spinner } from "../../ui";
import styles from "../agents/Agents.module.css";
import { AuthLayout } from "../auth/AuthLayout";
import { FormError } from "../common/FormError";
import { describeError } from "../common/validation";

/**
 * "Allow this app to use your Pulso?": the page the server's `/oauth/authorize` step leaves the
 * browser on. It shows who asks (the name anyone could have chosen AND where the browser goes
 * back to), lets the person pick workspace, permission and projects, and never decides by itself.
 */
export default function ConsentPage() {
	const t = useT();
	const [params] = useSearchParams();
	const requestId = params.get("request_id");
	const instance = useInstance();
	const request = useConsentRequest(requestId);
	const decide = useConsentDecision();
	const [workspaceId, setWorkspaceId] = useState<string | null>(null);
	const [scope, setScope] = useState<"read" | "write">("read");
	const [all, setAll] = useState(true);
	const [picked, setPicked] = useState<string[]>([]);
	const [error, setError] = useState<string | null>(null);
	// After a decision the browser is leaving: nothing may be pressed twice.
	const [leaving, setLeaving] = useState<string | null>(null);

	const consent = request.data;
	const instanceName = instance.data?.name ?? t("app.name");
	const failure = !requestId
		? t("consent.missing")
		: request.error instanceof ApiError
			? request.error.status === 410
				? t("consent.expired")
				: request.error.status === 422
					? t("consent.invalid")
					: request.error.message
			: request.isError
				? t("errors.generic")
				: null;

	if (!consent) {
		return (
			<AuthLayout title={t("consent.page")}>
				{failure ? (
					<FormError message={failure} />
				) : (
					<div className={styles.actions}>
						<Spinner size={18} />
					</div>
				)}
			</AuthLayout>
		);
	}

	const selected =
		consent.workspaces.find((w) => w.id === workspaceId) ??
		consent.workspaces[0];
	const canWrite = consent.maxScope === "write" && selected?.canWrite === true;
	const effectiveScope = canWrite ? scope : "read";

	async function send(decision: "allow" | "deny") {
		if (!requestId) return;
		setError(null);
		if (decision === "allow") {
			if (!selected) return;
			if (!all && picked.length === 0) {
				setError(t("consent.projects.none"));
				return;
			}
		}
		try {
			const result = await decide.mutateAsync(
				decision === "deny"
					? { request_id: requestId, decision }
					: {
							request_id: requestId,
							decision,
							workspaceId: selected?.id,
							scope: effectiveScope,
							projectIds: all ? null : picked,
						},
			);
			setLeaving(consent?.redirectHost ?? "");
			// A full navigation: it is the client's own address (possibly a custom scheme or host).
			window.location.assign(result.redirect);
		} catch (e) {
			if (e instanceof ApiError && e.status === 410)
				setError(t("consent.expired"));
			else if (
				e instanceof ApiError &&
				e.status === 422 &&
				e.details?.field === "request_id"
			)
				setError(t("consent.invalid"));
			else setError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const busy = decide.isPending || leaving !== null;
	return (
		<AuthLayout
			title={t("consent.title", {
				client: consent.client.name,
				instance: instanceName,
			})}
			subtitle={t("consent.returnTo", { host: consent.redirectHost })}
			pageTitle={t("consent.page")}
		>
			{consent.workspaces.length === 0 ? (
				<>
					<FormError message={t("consent.noWorkspaces")} />
					<Button onClick={() => void send("deny")} loading={decide.isPending}>
						{t("consent.deny")}
					</Button>
				</>
			) : (
				<div className={styles.consentList}>
					<FormError message={error} />
					<Field label={t("consent.workspace")}>
						<Select
							options={consent.workspaces.map((w) => ({
								value: w.id,
								label: w.name,
							}))}
							value={selected?.id ?? ""}
							onValueChange={(v) => {
								setWorkspaceId(v);
								setPicked([]);
							}}
						/>
					</Field>
					<fieldset className={styles.fieldset}>
						<legend className={styles.legend}>{t("consent.scope")}</legend>
						<label className={styles.choice}>
							<input
								type="radio"
								name="scope"
								checked={effectiveScope === "read"}
								onChange={() => setScope("read")}
							/>
							<span>
								{t("consent.scope.read")}
								<small>{t("consent.scope.readHelp")}</small>
							</span>
						</label>
						<label className={styles.choice}>
							<input
								type="radio"
								name="scope"
								checked={effectiveScope === "write"}
								disabled={!canWrite}
								onChange={() => setScope("write")}
							/>
							<span>
								{t("consent.scope.write")}
								<small>
									{!selected?.canWrite
										? t("consent.scope.guest")
										: consent.maxScope === "read"
											? t("consent.scope.clientRead")
											: t("consent.scope.writeHelp")}
								</small>
							</span>
						</label>
					</fieldset>
					<fieldset className={styles.fieldset}>
						<legend className={styles.legend}>{t("consent.projects")}</legend>
						<label className={styles.choice}>
							<input
								type="radio"
								name="projects"
								checked={all}
								onChange={() => setAll(true)}
							/>
							<span>{t("consent.projects.all")}</span>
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
								label={t("consent.projects.picker")}
								filterPlaceholder={t("consent.projects.filter")}
								emptyText={t("consent.projects.empty")}
								items={(selected?.projects ?? []).map((p) => ({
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
					<div className={styles.actions}>
						<Button
							variant="primary"
							disabled={busy}
							loading={decide.isPending}
							onClick={() => void send("allow")}
						>
							{t("consent.allow")}
						</Button>
						<Button disabled={busy} onClick={() => void send("deny")}>
							{t("consent.deny")}
						</Button>
					</div>
					{leaving !== null ? (
						<p className={styles.note} role="status">
							{t("consent.redirecting", { host: leaving })}
						</p>
					) : null}
				</div>
			)}
		</AuthLayout>
	);
}
