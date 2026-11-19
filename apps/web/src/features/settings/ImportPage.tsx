import {
	IMPORT_SOURCE_NAMES,
	type ImportJobDTO,
	type ImportState,
} from "@cactusdeck/pulso-shared";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import {
	OPEN_IMPORT_STATES,
	useCancelImport,
	useImport,
	useImports,
} from "../../api/imports";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { formatAbsolute } from "../activity/time";
import { ConfirmDialog } from "../common/ConfirmDialog";
import { SectionHeader } from "../common/SectionHeader";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useTargetDialog } from "../common/useTargetDialog";
import { describeError } from "../common/validation";
import { useShell } from "../shell/ShellContext";
import { ImportChooser } from "./ImportChooser";
import {
	ImportCancelled,
	ImportDone,
	ImportFailed,
	ImportReading,
	ImportRunning,
} from "./ImportOutcome";
import { ImportReview } from "./ImportReview";
import styles from "./Integrations.module.css";

type View =
	| { kind: "auto" }
	| { kind: "chooser" }
	| { kind: "job"; id: string };

/** The steps a job goes through, as the page shows them (queued and running look alike). */
const STEP: Record<ImportState, string> = {
	uploaded: "reading",
	ready: "review",
	queued: "running",
	running: "running",
	done: "done",
	failed: "failed",
	cancelled: "cancelled",
};

/**
 * Settings → Integraciones → Importar (workspace admins): choose the tool and send its export,
 * review what the server proposes (keys, categories, people), then follow the import live to its
 * summary. An import still open (being read, waiting for review, or running) is shown on arrival.
 */
export default function ImportPage() {
	const t = useT();
	const toast = useToast();
	const { workspace } = useShell();
	const ws = workspace?.id ?? "";
	const list = useImports(workspace?.id);
	const [view, setView] = useState<View>({ kind: "auto" });
	const jobs = list.data;
	const currentId = view.kind === "job" ? view.id : null;
	const job = useImport(
		currentId,
		jobs?.find((j) => j.id === currentId),
	).data;
	const cancel = useCancelImport(ws);
	const confirming = useTargetDialog<{
		kind: "discard" | "cancel";
		id: string;
	}>();
	const [dialogError, setDialogError] = useState<string | null>(null);
	const page = useRef<HTMLDivElement>(null);
	useDocumentTitle(t("integrations.import"), workspace?.name);

	// On arrival: the open import, if there is one; the chooser otherwise.
	useEffect(() => {
		if (view.kind !== "auto" || !jobs) return;
		const open = jobs.find((j) => OPEN_IMPORT_STATES.includes(j.state));
		setView(open ? { kind: "job", id: open.id } : { kind: "chooser" });
	}, [view, jobs]);

	// A step that replaces the one holding the focus gives it to its own heading.
	const step =
		view.kind === "chooser" ? "chooser" : job ? STEP[job.state] : null;
	const lastStep = useRef<string | null>(null);
	useEffect(() => {
		if (step === null || step === lastStep.current) return;
		const first = lastStep.current === null;
		lastStep.current = step;
		const active = document.activeElement;
		if (first || (active && active !== document.body)) return;
		page.current?.querySelector<HTMLElement>("[data-step-heading]")?.focus();
	}, [step]);

	if (!workspace) return null;

	const openConfirm =
		(kind: "discard" | "cancel", id: string) => (button: HTMLElement) => {
			setDialogError(null);
			confirming.openFor({ kind, id })({ triggerRef: { current: button } });
		};

	async function confirm() {
		const target = confirming.item;
		if (!target) return;
		setDialogError(null);
		try {
			await cancel.mutateAsync({ id: target.id });
			if (target.kind === "discard") {
				setView({ kind: "chooser" });
				toast.show({ title: t("import.discarded"), tone: "success" });
			} else toast.show({ title: t("import.cancelled"), tone: "success" });
			confirming.finish();
		} catch (e) {
			setDialogError(describeError(e).form ?? t("errors.generic"));
		}
	}

	const showJob = (id: string) => setView({ kind: "job", id });
	const startOver = () => setView({ kind: "chooser" });

	let body: ReactNode;
	if (list.isError)
		body = (
			<ErrorState
				message={t("import.loadError")}
				onRetry={() => list.refetch()}
			/>
		);
	else if (view.kind === "chooser")
		body = (
			<>
				<ImportChooser workspaceId={ws} onUploaded={showJob} />
				<History
					jobs={(jobs ?? []).filter(
						(j) => !OPEN_IMPORT_STATES.includes(j.state),
					)}
					onOpen={showJob}
				/>
			</>
		);
	else if (!job) body = <Skeleton width="60%" height={20} />;
	else
		body = (
			<Step
				job={job}
				workspaceId={ws}
				workspaceSlug={workspace.slug}
				onDiscard={openConfirm("discard", job.id)}
				onCancel={openConfirm("cancel", job.id)}
				onStartOver={startOver}
			/>
		);

	const kind = confirming.item?.kind ?? "discard";
	return (
		<div className={styles.page} ref={page}>
			<SectionHeader
				title={t("import.title")}
				description={t("import.description")}
			/>
			{body}
			<ConfirmDialog
				{...confirming.dialogProps}
				title={t(
					kind === "discard" ? "import.discard.title" : "import.cancel.title",
				)}
				description={t(
					kind === "discard" ? "import.discard.help" : "import.cancel.help",
				)}
				confirmLabel={t(
					kind === "discard" ? "import.discard" : "import.cancel",
				)}
				cancelLabel={t(
					kind === "discard" ? "import.discard.back" : "import.cancel.back",
				)}
				pending={cancel.isPending}
				error={dialogError}
				onConfirm={confirm}
			/>
		</div>
	);
}

function Step({
	job,
	workspaceId,
	workspaceSlug,
	onDiscard,
	onCancel,
	onStartOver,
}: {
	job: ImportJobDTO;
	workspaceId: string;
	workspaceSlug: string;
	onDiscard(button: HTMLElement): void;
	onCancel(button: HTMLElement): void;
	onStartOver(): void;
}) {
	switch (job.state) {
		case "uploaded":
			return <ImportReading job={job} onDiscard={onDiscard} />;
		case "ready":
			return job.preview ? (
				<ImportReview
					key={job.id}
					job={job}
					preview={job.preview}
					workspaceId={workspaceId}
					onDiscard={onDiscard}
				/>
			) : null;
		case "queued":
		case "running":
			return <ImportRunning job={job} onCancel={onCancel} />;
		case "done":
			return (
				<ImportDone
					job={job}
					workspaceSlug={workspaceSlug}
					onAgain={onStartOver}
				/>
			);
		case "failed":
			return (
				<ImportFailed
					job={job}
					workspaceSlug={workspaceSlug}
					onAgain={onStartOver}
				/>
			);
		case "cancelled":
			return (
				<ImportCancelled
					job={job}
					workspaceSlug={workspaceSlug}
					onAgain={onStartOver}
				/>
			);
	}
}

/** The imports that ended, newest first: each opens its summary again. */
function History({
	jobs,
	onOpen,
}: {
	jobs: ImportJobDTO[];
	onOpen(id: string): void;
}) {
	const t = useT();
	const { locale } = useLocale();
	const titleId = useId();
	if (jobs.length === 0) return null;
	return (
		<section className={styles.importSection} aria-labelledby={titleId}>
			<h3 id={titleId} className={styles.stepTitle}>
				{t("import.history")}
			</h3>
			<ul aria-labelledby={titleId} className={styles.list}>
				{jobs.map((j) => (
					<li key={j.id} className={styles.historyRow}>
						<span className={styles.historyName}>{j.fileName}</span>
						<span className={styles.meta}>
							{IMPORT_SOURCE_NAMES[j.source]} ·{" "}
							{formatAbsolute(j.finishedAt ?? j.createdAt, locale)}
						</span>
						<span className={styles.badge} data-tone={TONE[j.state]}>
							{t(`import.state.${j.state}`)}
						</span>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("import.history.open", { name: j.fileName })}
							onClick={() => onOpen(j.id)}
						>
							{t("import.history.view")}
						</Button>
					</li>
				))}
			</ul>
		</section>
	);
}

const TONE: Partial<Record<ImportState, string>> = {
	done: "ok",
	failed: "danger",
};
