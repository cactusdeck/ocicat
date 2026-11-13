import type { ProjectDetailDTO } from "@cactusdeck/pulso-shared";
import { useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { get } from "../../api/queries";
import { fetchTaskByRef } from "../../api/tasks";
import { useT } from "../../i18n";
import { Input } from "../../ui";
import styles from "./TaskDetail.module.css";

/** The few facts a caller needs about the task that was picked. */
export interface PickedTask {
	id: string;
	ref: string;
	title: string;
	projectId: string;
	statusId: string;
}

const REF_LIKE = /^[A-Za-z][A-Za-z0-9]{1,9}-\d{1,9}$/;
const SEARCH_DELAY_MS = 250;
const RESULTS = 8;

/**
 * Finds a task: type a reference (`PUL-12`, any project of the workspace) and press Enter, or type
 * part of a title to search the current project. Choosing a result calls `onPick`.
 */
export function TaskPicker({
	workspaceId,
	project,
	excludeId,
	disabled = false,
	autoFocus = false,
	label,
	onPick,
}: {
	workspaceId: string;
	project: ProjectDetailDTO;
	/** The task being edited: it cannot be its own relation or parent. */
	excludeId?: string;
	disabled?: boolean;
	autoFocus?: boolean;
	label: string;
	onPick(task: PickedTask): void;
}) {
	const t = useT();
	const [text, setText] = useState("");
	const [needle, setNeedle] = useState("");
	const [lookupError, setLookupError] = useState<string | null>(null);
	const [looking, setLooking] = useState(false);
	const list = useRef<HTMLUListElement>(null);
	const clean = text.trim();
	const isRef = REF_LIKE.test(clean);

	useEffect(() => {
		const timer = setTimeout(() => setNeedle(clean), SEARCH_DELAY_MS);
		return () => clearTimeout(timer);
	}, [clean]);

	const search = useQuery({
		queryKey: ["projects", project.id, "tasks", "search", needle],
		enabled: needle !== "" && !REF_LIKE.test(needle),
		queryFn: async ({ signal }) =>
			get<{ items: PickedTask[] }>(
				`/projects/${project.id}/tasks?${new URLSearchParams({ q: needle, limit: String(RESULTS + 1) })}`,
				signal,
			),
	});
	const results = (search.data?.items ?? [])
		.filter((task) => task.id !== excludeId)
		.slice(0, RESULTS);
	const waiting =
		clean !== "" && !isRef && (needle !== clean || search.isFetching);

	async function resolveRef() {
		setLookupError(null);
		setLooking(true);
		try {
			const found = await fetchTaskByRef(workspaceId, clean);
			if (found.id === excludeId) {
				setLookupError(t("task.picker.notFound", { ref: clean.toUpperCase() }));
				return;
			}
			onPick(found);
		} catch (error) {
			setLookupError(
				error instanceof ApiError && error.status === 404
					? t("task.picker.notFound", { ref: clean.toUpperCase() })
					: error instanceof Error
						? error.message
						: t("errors.generic"),
			);
		} finally {
			setLooking(false);
		}
	}

	function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
		if (event.key === "ArrowDown") {
			event.preventDefault();
			list.current?.querySelector<HTMLElement>("button")?.focus();
		}
		if (event.key !== "Enter") return;
		event.preventDefault();
		if (looking || clean === "") return;
		if (isRef) void resolveRef();
		else if (results[0]) onPick(results[0]);
	}

	function onListKeyDown(event: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
		if (step === undefined) return;
		event.preventDefault();
		const buttons = [
			...(list.current?.querySelectorAll<HTMLElement>("button") ?? []),
		];
		const at = buttons.indexOf(document.activeElement as HTMLElement);
		buttons[at + step]?.focus();
	}

	return (
		<div className={styles.picker}>
			<Input
				type="text"
				value={text}
				disabled={disabled || looking}
				autoFocus={autoFocus}
				autoComplete="off"
				aria-label={label}
				placeholder={t("task.picker.placeholder")}
				aria-invalid={lookupError ? true : undefined}
				onChange={(e) => {
					setText(e.target.value);
					setLookupError(null);
				}}
				onKeyDown={onKeyDown}
			/>
			{lookupError ? (
				<p role="alert" className={styles.pickerError}>
					{lookupError}
				</p>
			) : null}
			{clean !== "" && !isRef ? (
				// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys only move focus between the real buttons
				<div onKeyDown={onListKeyDown}>
					{results.length > 0 ? (
						<ul
							ref={list}
							className={styles.pickerList}
							aria-label={t("task.picker.results")}
						>
							{results.map((task) => (
								<li key={task.id}>
									<button
										type="button"
										className={styles.pickerItem}
										onClick={() => onPick(task)}
									>
										<span className={styles.ref}>{task.ref}</span>
										<span className={styles.pickerTitle}>{task.title}</span>
									</button>
								</li>
							))}
						</ul>
					) : waiting ? null : (
						<p className={styles.pickerEmpty}>{t("task.picker.none")}</p>
					)}
				</div>
			) : null}
		</div>
	);
}
