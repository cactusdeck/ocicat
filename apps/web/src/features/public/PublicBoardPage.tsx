import type {
	PublicBoardDTO,
	PublicCardDTO,
	PublicColumnDTO,
} from "@cactusdeck/pulso-shared";
import { type ReactNode, useEffect } from "react";
import { useParams } from "react-router";
import { ApiError } from "../../api/client";
import { isGoneLink, usePublicBoard } from "../../api/publicLinks";
import { useInstance } from "../../api/queries";
import { useToday } from "../../api/today";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { BrandMark, Button, colorVars, PriorityIcon } from "../../ui";
import {
	AlertIcon,
	CalendarIcon,
	PROJECT_ICON_COMPONENTS,
} from "../../ui/icons";
import { ScreenLoading } from "../auth/guards";
import boardStyles from "../board/Board.module.css";
import { useDocumentTitle } from "../common/useDocumentTitle";
import projectStyles from "../projects/Projects.module.css";
import taskStyles from "../tasks/Tasks.module.css";
import { TypeIcon } from "../tasks/TypeIcon";
import { formatCalendarDate } from "../tasks/taskDates";
import styles from "./PublicBoard.module.css";

/** Read by `scripts/check-bundle.mjs`: this string must be in the page's chunk and never in the initial JavaScript. */
const CHUNK_MARKER = "pulso-public-board";

/**
 * `/public/:token`: a project's board as anyone with its link sees it — no session, no shell, no
 * module, no live channel. Columns and cards only, nothing to press: the cards open nothing. It asks
 * again every minute while visible; a refused or failed refresh keeps the last board and says so.
 * Every link that opens nothing reads the same, with no hint of why.
 */
export default function PublicBoardPage() {
	const t = useT();
	const { token = "" } = useParams();
	const board = usePublicBoard(token);
	useHiddenFromOthers();

	let content: ReactNode;
	if (isGoneLink(board.error)) {
		content = <Message title={t("public.notFound")} />;
	} else if (board.data) {
		content = (
			<Board board={board.data} failure={board.isError ? board.error : null} />
		);
	} else if (board.isError) {
		const limited = isLimited(board.error);
		content = (
			<Message
				title={t(limited ? "public.limited.title" : "public.error.title")}
				help={t(limited ? "public.limited.help" : "public.error.help")}
				onRetry={() => void board.refetch()}
				retrying={board.isFetching}
			/>
		);
	} else {
		content = <ScreenLoading />;
	}

	return (
		<div className={styles.page} data-chunk={CHUNK_MARKER}>
			<header className={styles.top}>
				<BrandMark size={20} />
			</header>
			<main className={styles.main}>{content}</main>
			<Footer />
		</div>
	);
}

const isLimited = (error: unknown) =>
	error instanceof ApiError && error.status === 429;

/**
 * While the page is open: not indexed (the server says it too, for whoever reads no script) and no
 * `Referer` with the token for anything it links to or loads. Both go when the page is left.
 */
function useHiddenFromOthers() {
	useEffect(() => {
		const metas = [
			["robots", "noindex, nofollow"],
			["referrer", "no-referrer"],
		].map(([name = "", content = ""]) => {
			const meta = document.createElement("meta");
			meta.name = name;
			meta.content = content;
			document.head.append(meta);
			return meta;
		});
		return () => {
			for (const meta of metas) meta.remove();
		};
	}, []);
}

/** One centered message for a link that opens nothing, or a board that could not be read. */
function Message({
	title,
	help,
	onRetry,
	retrying = false,
}: {
	title: string;
	help?: string;
	onRetry?: () => void;
	retrying?: boolean;
}) {
	const t = useT();
	useDocumentTitle(t("public.pageTitle"));
	return (
		<div className={styles.message}>
			<h1 className={styles.messageTitle}>{title}</h1>
			{help ? <p className={styles.messageHelp}>{help}</p> : null}
			{onRetry ? (
				<Button loading={retrying} onClick={onRetry}>
					{t("common.retry")}
				</Button>
			) : null}
		</div>
	);
}

function Board({
	board,
	failure,
}: {
	board: PublicBoardDTO;
	/** Why the last refresh failed, while the board shown is the one before it. */
	failure: unknown;
}) {
	const t = useT();
	const { locale } = useLocale();
	const { project } = board;
	const Glyph = PROJECT_ICON_COMPONENTS[project.icon ?? "box"];
	useDocumentTitle(project.name);
	const updated = new Intl.DateTimeFormat(locale, {
		hour: "2-digit",
		minute: "2-digit",
	}).format(new Date(board.generatedAt));
	return (
		<>
			<div className={styles.header}>
				<span
					className={`${projectStyles.tile} ${styles.tile}`}
					style={colorVars(project.color)}
					aria-hidden="true"
				>
					<Glyph size={18} />
				</span>
				<div className={styles.heading}>
					<h1 className={styles.title}>{project.name}</h1>
					<p className={styles.meta}>
						<span className={styles.key}>{project.key}</span>
						<span>{t("public.readOnly")}</span>
						<span>{t("public.updatedAt", { time: updated })}</span>
					</p>
				</div>
			</div>
			{/* Mounted from the start, so a screen reader hears the notice when it comes. */}
			<div role="status" className={styles.notice}>
				{failure
					? t(
							isLimited(failure)
								? "public.limited.notice"
								: "public.error.notice",
						)
					: null}
			</div>
			{/* Focusable only so a keyboard can scroll the columns sideways: nothing inside takes focus. */}
			{/* biome-ignore lint/a11y/useSemanticElements: a div that scrolls; a <section> would still need the tabindex below */}
			<div
				role="region"
				aria-label={t("public.board")}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling box must be focusable for keyboard users
				tabIndex={0}
				className={`${boardStyles.board} ${styles.board}`}
			>
				{board.columns.map((column, position) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: no ids leave the server (the column's place is its key)
					<Column key={position} column={column} />
				))}
			</div>
		</>
	);
}

function Column({ column }: { column: PublicColumnDTO }) {
	const t = useT();
	const hidden = column.total - column.cards.length;
	return (
		<section
			className={`${boardStyles.column} ${styles.column}`}
			style={colorVars(column.color ?? "gray")}
		>
			<h2 className={boardStyles.columnHead}>
				<span className={boardStyles.columnToggle}>
					<span className={boardStyles.dot} aria-hidden="true" />
					<span className={boardStyles.columnName}>{column.name}</span>{" "}
					<span className={boardStyles.count}>{column.total}</span>
				</span>
			</h2>
			<div className={`${boardStyles.columnBody} ${styles.columnBody}`}>
				{column.cards.length === 0 ? (
					<p className={boardStyles.columnEmpty}>{t("public.empty")}</p>
				) : (
					<ul
						className={boardStyles.cards}
						aria-label={t("public.cards", { name: column.name })}
					>
						{column.cards.map((card) => (
							<Card
								key={card.ref}
								card={card}
								finished={
									column.category === "done" || column.category === "canceled"
								}
							/>
						))}
					</ul>
				)}
				{hidden > 0 ? (
					<p className={styles.more}>{t("public.more", { count: hidden })}</p>
				) : null}
			</div>
		</section>
	);
}

/** A card as the link shows it: what it is, its labels, sub-tasks and due date. It opens nothing. */
function Card({ card, finished }: { card: PublicCardDTO; finished: boolean }) {
	const t = useT();
	const { locale } = useLocale();
	const today = useToday();
	const overdue = card.dueDate !== null && card.dueDate < today && !finished;
	const typeName = t(`task.type.${card.type}` satisfies MessageKey);
	return (
		<li className={`${boardStyles.card} ${styles.card}`}>
			<div className={boardStyles.cardTop}>
				<span className={boardStyles.ref}>{card.ref}</span>
				<span
					role="img"
					className={boardStyles.priority}
					aria-label={t("tasks.row.priority", {
						name: t(`priority.${card.priority}`),
					})}
				>
					<PriorityIcon priority={card.priority} size={14} />
				</span>
				{card.type === "task" ? null : (
					<span
						role="img"
						className={taskStyles.typeMark}
						aria-label={t("tasks.row.type", { name: typeName })}
					>
						<TypeIcon type={card.type} />
					</span>
				)}
			</div>
			<p className={styles.cardTitle}>{card.title}</p>
			{card.labels.length > 0 ? (
				<span className={`${taskStyles.labels} ${styles.labels}`}>
					{card.labels.map((label) => (
						<span
							key={label.name}
							className={taskStyles.label}
							style={colorVars(label.color)}
						>
							{label.name}
						</span>
					))}
				</span>
			) : null}
			{card.subtasks.total > 0 || card.dueDate ? (
				<div className={boardStyles.cardMeta}>
					{card.subtasks.total > 0 ? (
						<span className={taskStyles.progress}>
							<span aria-hidden="true">
								{card.subtasks.done}/{card.subtasks.total}
							</span>
							<span className={taskStyles.srOnly}>
								{t("tasks.row.subtasks", {
									done: card.subtasks.done,
									total: card.subtasks.total,
								})}
							</span>
						</span>
					) : null}
					{card.dueDate ? (
						<span
							className={taskStyles.due}
							data-overdue={overdue || undefined}
						>
							{/* Not by colour alone: an overdue date also swaps its icon and says so. */}
							{overdue ? <AlertIcon size={13} /> : <CalendarIcon size={13} />}
							<span className={taskStyles.srOnly}>
								{t("tasks.row.dueDate")}:{" "}
							</span>
							<time dateTime={card.dueDate}>
								{formatCalendarDate(card.dueDate, locale)}
							</time>
							{overdue ? (
								<span className={taskStyles.srOnly}>
									{" "}
									({t("tasks.row.overdue")})
								</span>
							) : null}
						</span>
					) : null}
				</div>
			) : null}
		</li>
	);
}

/** Who runs this (unless the brand hides it) and the other language, as on the sign-in pages. */
function Footer() {
	const t = useT();
	const { locale, setLocale } = useLocale();
	const showPoweredBy = useInstance().data?.branding.showPoweredBy ?? true;
	const other = locale === "es" ? "en" : "es";
	return (
		<footer className={styles.footer}>
			{showPoweredBy ? (
				<p className={styles.poweredBy}>{t("auth.poweredBy")}</p>
			) : null}
			<button
				type="button"
				className={styles.locale}
				lang={other}
				onClick={() => {
					setLocale(other).catch(() => {});
				}}
			>
				{t(other === "es" ? "locale.es" : "locale.en")}
			</button>
		</footer>
	);
}
