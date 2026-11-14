import type { NotificationDTO } from "@cactusdeck/pulso-shared";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	type InboxFilter,
	useInbox,
	useInboxMarking,
	useUnreadCount,
} from "../../api/notifications";
import { useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { announce } from "../common/announce";
import { focusHeading } from "../common/focusHeading";
import { Skeleton } from "../common/Skeleton";
import { EmptyState, ErrorState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import { useFocusHeadingOnArrival } from "../common/useFocusHeadingOnArrival";
import shell from "../shell/Shell.module.css";
import { useShell } from "../shell/ShellContext";
import { PeekProvider } from "../tasks/PeekProvider";
import { ROW_LINK, useRowKeys } from "../tasks/useRowKeys";
import styles from "./Inbox.module.css";
import { InboxItem } from "./InboxItem";
import { byNewest, lineOf } from "./notice";

/** Read by `scripts/check-bundle.mjs`: this string must be in the inbox's chunk and never in the initial JavaScript. */
const CHUNK_MARKER = "pulso-inbox-page";

/** The notices of the signed-in person: mentions, assignments, comments and closed tasks. */
export default function InboxPage() {
	const t = useT();
	const { workspace } = useShell();
	useDocumentTitle(t("inbox.title"), workspace?.name);
	useFocusHeadingOnArrival();
	if (!workspace) return null;
	return (
		<div className={shell.page} data-chunk={CHUNK_MARKER}>
			<h1 className={shell.pageTitle} tabIndex={-1}>
				{t("inbox.title")}
			</h1>
			<PeekProvider>
				<Body workspaceId={workspace.id} slug={workspace.slug} />
			</PeekProvider>
		</div>
	);
}

/** The minute hand: "hace 5 minutos" stays right while the page is open. */
function useNow(): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 60_000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

function Body({ workspaceId, slug }: { workspaceId: string; slug: string }) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const now = useNow();
	const [filter, setFilter] = useState<InboxFilter>("unread");
	const inbox = useInbox(workspaceId, filter);
	const unread = useUnreadCount(workspaceId).data ?? 0;
	const listRef = useRef<HTMLUListElement>(null);
	useRowKeys(listRef);

	const marking = useInboxMarking(workspaceId, () =>
		toast.show({ title: t("inbox.markFailed"), tone: "error" }),
	);
	/**
	 * In the unread list, a notice that was just read stays where it is (read) until the person
	 * changes filter or leaves: it must not vanish under the focus. Whatever the server has stopped
	 * listing but we showed is kept here.
	 */
	const [kept, setKept] = useState<ReadonlyMap<string, NotificationDTO>>(
		new Map(),
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new filter starts a clean list
	useEffect(() => setKept(new Map()), [filter]);

	const fetched = useMemo(() => {
		const seen = new Set<string>();
		const items: NotificationDTO[] = [];
		for (const page of inbox.data?.pages ?? [])
			for (const item of page.items)
				if (!seen.has(item.id)) {
					seen.add(item.id);
					items.push(item);
				}
		return items;
	}, [inbox.data]);
	const items = useMemo(() => {
		const ids = new Set(fetched.map((n) => n.id));
		const extra = [...kept.values()].filter((n) => !ids.has(n.id));
		return extra.length > 0 ? [...fetched, ...extra].sort(byNewest) : fetched;
	}, [fetched, kept]);

	const keep = (item: NotificationDTO) => {
		if (filter !== "unread") return;
		setKept((old) =>
			new Map(old).set(item.id, { ...item, readAt: Date.now() }),
		);
	};
	const open = (item: NotificationDTO) => {
		keep(item);
		void marking.markOne(item);
	};
	const mark = async (item: NotificationDTO, row: HTMLElement) => {
		keep(item);
		const done = marking.markOne(item);
		// The button goes away: the row's own link takes the focus, so it does not fall to the page.
		row.querySelector<HTMLElement>(ROW_LINK)?.focus();
		await done;
	};
	const markAll = async () => {
		setKept(new Map());
		// The button disables itself: the heading takes the focus and the change is said.
		focusHeading();
		announce(t("inbox.allRead"));
		await marking.markAll();
	};

	useAnnounceNew(items, filter, inbox.isSuccess, (newOnes) => {
		const [only] = newOnes;
		announce(
			newOnes.length === 1 && only
				? t("inbox.new", { text: lineOf(only, t) })
				: t("inbox.newMany", { count: newOnes.length }),
		);
	});

	return (
		<>
			<div className={styles.toolbar}>
				<fieldset className={styles.filter}>
					<legend className={styles.srOnly}>{t("inbox.filter.label")}</legend>
					{(["unread", "all"] as const).map((value) => (
						<Button
							key={value}
							size="sm"
							variant={filter === value ? "primary" : "secondary"}
							aria-pressed={filter === value}
							onClick={() => setFilter(value)}
						>
							{t(`inbox.filter.${value}`)}
						</Button>
					))}
				</fieldset>
				<Button
					size="sm"
					disabled={unread === 0}
					onClick={() => void markAll()}
				>
					{t("inbox.markAll")}
				</Button>
			</div>
			{inbox.isPending ? (
				<div
					className={styles.loading}
					role="status"
					aria-label={t("common.loading")}
				>
					<Skeleton height={56} />
					<Skeleton height={56} />
					<Skeleton height={56} />
				</div>
			) : inbox.isError && items.length === 0 ? (
				<ErrorState
					message={t("inbox.error")}
					onRetry={() => void inbox.refetch()}
				/>
			) : items.length === 0 ? (
				<div className={shell.emptyCard}>
					<EmptyState
						title={t(
							filter === "unread" ? "inbox.empty.unread" : "inbox.empty.all",
						)}
						description={t(
							filter === "unread"
								? "inbox.empty.unreadHint"
								: "inbox.empty.allHint",
						)}
					/>
				</div>
			) : (
				<>
					<ul
						ref={listRef}
						className={styles.list}
						aria-label={t("inbox.list")}
					>
						{items.map((item) => (
							<InboxItem
								key={item.id}
								item={item}
								slug={slug}
								now={now}
								locale={locale}
								onOpen={open}
								onMark={(n, row) => void mark(n, row)}
							/>
						))}
					</ul>
					{inbox.hasNextPage ? (
						<div className={styles.more}>
							<Button
								size="sm"
								loading={inbox.isFetchingNextPage}
								onClick={() => void inbox.fetchNextPage()}
							>
								{t("inbox.more")}
							</Button>
						</div>
					) : null}
				</>
			)}
		</>
	);
}

/**
 * Says what arrived while the page is open: the notices newer than the newest one already on
 * screen (older ones that "Ver más" loads are not news). Nothing moves and no focus is taken.
 * Without the page open there is no announcement: the badge is the only sign.
 */
function useAnnounceNew(
	items: readonly NotificationDTO[],
	filter: InboxFilter,
	loaded: boolean,
	say: (fresh: NotificationDTO[]) => void,
) {
	const seen = useRef<{ filter: InboxFilter; newest: string } | null>(null);
	const latest = useRef(say);
	latest.current = say;
	useEffect(() => {
		// Nothing is "new" before the list has loaded; an empty list is a baseline too (""): the first notice that comes is news.
		if (!loaded) return;
		const head = items[0];
		const before = seen.current;
		if (!before || before.filter !== filter) {
			seen.current = { filter, newest: head?.id ?? "" };
			return;
		}
		if (!head || head.id <= before.newest) return;
		const fresh = items.filter(
			(n) => n.id > before.newest && n.readAt === null && n.task !== null,
		);
		seen.current = { filter, newest: head.id };
		if (fresh.length > 0) latest.current(fresh);
	}, [items, filter, loaded]);
}
