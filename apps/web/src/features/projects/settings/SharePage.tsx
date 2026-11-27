import type { PublicLinkDTO } from "@cactusdeck/pulso-shared";
import { useEffect, useId, useRef, useState } from "react";
import { ApiError } from "../../../api/client";
import {
	useCreatePublicLink,
	usePublicLink,
	useRevokePublicLink,
} from "../../../api/publicLinks";
import { useLocale, useT } from "../../../i18n";
import { Button, useToast } from "../../../ui";
import { formatAbsolute } from "../../activity/time";
import { ConfirmDialog } from "../../common/ConfirmDialog";
import { CopyLink } from "../../common/CopyLink";
import { Notice } from "../../common/Notice";
import { SectionHeader } from "../../common/SectionHeader";
import { Skeleton } from "../../common/Skeleton";
import { ErrorState } from "../../common/states";
import { useDocumentTitle } from "../../common/useDocumentTitle";
import { describeError } from "../../common/validation";
import NotFound from "../../shell/NotFound";
import { useShell } from "../../shell/ShellContext";
import { useCurrentProject } from "../ProjectContext";
import styles from "./ProjectSettings.module.css";

/** Who cannot share gets the page of an address that does not exist (403 and 404 alike). */
const refused = (error: unknown) =>
	error instanceof ApiError && (error.status === 403 || error.status === 404);

/**
 * Ajustes → Compartir (`project.share`: the space's admins, or whoever a module's policy lets):
 * the project's read-only public link, to make, copy, change or turn off. Anyone else, whatever
 * the address says, finds nothing here. On an archived project the link does not open (it comes
 * back on restoring), so the page only shows it and turns it off: making or changing one would
 * be refused (409).
 */
export default function SharePage() {
	const project = useCurrentProject();
	const link = usePublicLink(project.id, project.canShare);
	if (!project.canShare || refused(link.error)) return <NotFound />;
	return (
		<ShareSettings
			link={link.data?.link}
			// A refresh that fails keeps what was already shown.
			failed={link.isError && link.data === undefined}
			onRetry={() => void link.refetch()}
		/>
	);
}

function ShareSettings({
	link,
	failed,
	onRetry,
}: {
	/** The live link, `null` without one, `undefined` while it loads. */
	link: PublicLinkDTO | null | undefined;
	failed: boolean;
	onRetry(): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const project = useCurrentProject();
	const { workspace } = useShell();
	const create = useCreatePublicLink(project.id);
	const revoke = useRevokePublicLink(project.id);
	const [confirming, setConfirming] = useState<"rotate" | "revoke" | null>(
		null,
	);
	const [dialogError, setDialogError] = useState<string | null>(null);
	// The notice that a link was just made: once, on this visit; coming back does not show it.
	const [fresh, setFresh] = useState<"created" | "rotated" | null>(null);
	const freshTitle = useId();
	const freshRef = useRef<HTMLDivElement>(null);
	const createRef = useRef<HTMLButtonElement>(null);
	const archived = project.archivedAt !== null;
	const archivedId = useId();
	const whyOff = archived ? archivedId : undefined;
	// Turned off on an archived project, «Crear enlace» cannot take the focus back: the notice does.
	const archivedRef = useRef<HTMLDivElement>(null);
	// After a change the notice takes focus; a cancelled one goes back to its button.
	const rotated = useRef(false);
	const afterRotate = {
		get current() {
			return rotated.current ? freshRef.current : null;
		},
	};
	useDocumentTitle(
		`${t("projectSettings.share")} · ${project.name}`,
		workspace?.name,
	);
	// A link just made takes focus once its notice is drawn (the answer may land a draw later).
	const focusFresh = useRef(false);
	useEffect(() => {
		if (!focusFresh.current || !freshRef.current) return;
		focusFresh.current = false;
		freshRef.current.focus();
	});

	async function make() {
		try {
			await create.mutateAsync();
			// The focused notice says it (no toast on top: it would be announced twice).
			focusFresh.current = true;
			setFresh("created");
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	async function confirmRotate() {
		setDialogError(null);
		try {
			await create.mutateAsync();
			rotated.current = true;
			setFresh("rotated");
			setConfirming(null);
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	async function confirmRevoke() {
		setDialogError(null);
		try {
			await revoke.mutateAsync();
			setFresh(null);
			toast.show({ title: t("share.revoked"), tone: "success" });
			setConfirming(null);
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const ask = (what: "rotate" | "revoke") => {
		rotated.current = false;
		setDialogError(null);
		setConfirming(what);
	};
	const onOpenChange = (open: boolean) => {
		if (!open) setConfirming(null);
	};

	return (
		<div className={`${styles.card} ${styles.wide}`}>
			<SectionHeader
				title={t("projectSettings.share")}
				description={t("share.help")}
				actions={
					link === null ? (
						<Button
							ref={createRef}
							variant="primary"
							loading={create.isPending}
							disabled={archived}
							aria-describedby={whyOff}
							onClick={() => void make()}
						>
							{t("share.create")}
						</Button>
					) : undefined
				}
			/>
			{archived && link !== undefined && !failed ? (
				<div id={archivedId} ref={archivedRef} tabIndex={-1}>
					<Notice>
						{t(link ? "share.archived.live" : "share.archived.none")}
					</Notice>
				</div>
			) : null}
			{failed ? (
				<ErrorState message={t("share.loadError")} onRetry={onRetry} />
			) : link === undefined ? (
				<div aria-busy="true">
					<Skeleton width="60%" height={20} />
				</div>
			) : link ? (
				<>
					{fresh ? (
						<div
							ref={freshRef}
							tabIndex={-1}
							role="status"
							aria-labelledby={freshTitle}
							className={styles.fresh}
						>
							<p id={freshTitle} className={styles.freshTitle}>
								{t("share.fresh.title")}
							</p>
							<p>
								{t("share.fresh.help")}
								{fresh === "rotated" ? ` ${t("share.fresh.rotated")}` : null}
							</p>
						</div>
					) : null}
					{link.url ? (
						<CopyLink url={link.url} label={t("share.field")} />
					) : (
						<Notice>{t("share.unreadable")}</Notice>
					)}
					<p className={styles.help}>
						{link.createdBy
							? t("share.createdBy", {
									date: formatAbsolute(link.createdAt, locale),
									name: link.createdBy.name,
								})
							: t("share.createdAt", {
									date: formatAbsolute(link.createdAt, locale),
								})}
					</p>
					<div className={styles.actions}>
						<Button
							disabled={archived}
							aria-describedby={whyOff}
							onClick={() => ask("rotate")}
						>
							{t("share.rotate")}
						</Button>
						<Button variant="danger" onClick={() => ask("revoke")}>
							{t("share.revoke")}
						</Button>
					</div>
				</>
			) : null}
			<ConfirmDialog
				open={confirming === "rotate"}
				onOpenChange={onOpenChange}
				returnFocusTo={afterRotate}
				title={t("share.rotateTitle")}
				description={t("share.rotateHelp")}
				confirmLabel={t("share.rotate")}
				pending={create.isPending}
				error={dialogError}
				onConfirm={() => void confirmRotate()}
			/>
			<ConfirmDialog
				open={confirming === "revoke"}
				onOpenChange={onOpenChange}
				returnFocusTo={archived ? archivedRef : createRef}
				title={t("share.revokeTitle")}
				description={t("share.revokeHelp")}
				confirmLabel={t("share.revoke")}
				pending={revoke.isPending}
				error={dialogError}
				onConfirm={() => void confirmRevoke()}
			/>
		</div>
	);
}
