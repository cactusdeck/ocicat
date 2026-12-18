import {
	createContext,
	type MouseEvent,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useRef,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import { focusHeading } from "../common/focusHeading";
import { useShell } from "../shell/ShellContext";
import { registerPeekHost } from "./peekHost";
import { PEEK_PARAM } from "./sheetNavigation";
import { TaskPeek } from "./TaskPeek";
import { ROW_LINK } from "./useRowKeys";

export { PEEK_PARAM };

type OpenPeek = (ref: string, from: HTMLElement) => void;
const PeekContext = createContext<OpenPeek | null>(null);

/** Opens the panel from a row or a card; null where there is no panel (the link then just navigates). */
export const usePeekOpener = () => useContext(PeekContext);

/**
 * Click handler for the link of a row or a card: a plain click opens the panel; Ctrl, Meta, Shift
 * or Alt clicks and the middle button are left to the browser (the full page, in a new tab).
 * Enter on the focused link is a click too.
 */
export function peekClick(
	event: MouseEvent<HTMLAnchorElement>,
	open: OpenPeek | null,
	ref: string,
) {
	if (!open || event.defaultPrevented || event.button !== 0) return;
	if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
	event.preventDefault();
	open(ref, event.currentTarget);
}

interface Opener {
	element: HTMLElement;
	ref: string;
	/** The links of the rows or cards on both sides, for when this one has left the view. */
	neighbours: (HTMLElement | null)[];
}

/**
 * Owns the `?peek=PUL-12` parameter of a list or board and the panel that shows it. Opening adds
 * a history entry (marked, so closing can go Back); a panel that came from a deep link closes by
 * replacing the entry. Closing only takes `peek` out of the query.
 */
export function PeekProvider({ children }: { children: ReactNode }) {
	const [params, setParams] = useSearchParams();
	const location = useLocation();
	const navigate = useNavigate();
	const { workspace } = useShell();
	// An empty `?peek=` is no reference: no panel, nothing waiting for a task that is not coming.
	const reference = params.get(PEEK_PARAM) || null;

	const latest = useRef({ params, setParams });
	latest.current = { params, setParams };
	const opener = useRef<Opener | null>(null);
	const lastReference = useRef<string | null>(null);
	if (reference) lastReference.current = reference;
	const afterDelete = useRef(false);

	const open = useCallback<OpenPeek>((ref, from) => {
		const row = from.closest("li");
		const linkOf = (el: Element | null) =>
			el?.querySelector<HTMLElement>(ROW_LINK) ?? null;
		opener.current = {
			element: from,
			ref,
			neighbours: [
				linkOf(row?.nextElementSibling ?? null),
				linkOf(row?.previousElementSibling ?? null),
			],
		};
		afterDelete.current = false;
		const next = new URLSearchParams(latest.current.params);
		next.set(PEEK_PARAM, ref);
		latest.current.setParams(next, { state: { peeked: true } });
	}, []);

	// Opened from elsewhere (the toast of a new task): no row to go back to; on close the focus
	// goes where it can (the heading, as after a delete).
	const openRef = useCallback((ref: string) => {
		opener.current = null;
		afterDelete.current = false;
		const next = new URLSearchParams(latest.current.params);
		next.set(PEEK_PARAM, ref);
		latest.current.setParams(next, { state: { peeked: true } });
	}, []);
	useEffect(() => registerPeekHost(openRef), [openRef]);

	const close = useCallback(() => {
		if ((location.state as { peeked?: boolean } | null)?.peeked) {
			navigate(-1);
			return;
		}
		const next = new URLSearchParams(latest.current.params);
		next.delete(PEEK_PARAM);
		latest.current.setParams(next, { replace: true });
	}, [location.state, navigate]);

	const rename = useCallback(
		(ref: string) => {
			if (opener.current) opener.current.ref = ref;
			const next = new URLSearchParams(latest.current.params);
			next.set(PEEK_PARAM, ref);
			latest.current.setParams(next, {
				replace: true,
				state: location.state,
			});
		},
		[location.state],
	);

	/** Where the focus goes when the panel has closed. */
	const restoreFocus = useCallback(() => {
		const from = opener.current;
		const done = (el: HTMLElement | null | undefined) => {
			if (!el?.isConnected) return false;
			el.focus();
			return true;
		};
		if (!afterDelete.current) {
			if (done(from?.element)) return;
			// The task may have moved to another column or section: its link is a new element.
			const ref = from?.ref ?? lastReference.current;
			const href = `/w/${workspace?.slug}/t/${ref}`;
			const same = Array.from(
				document.querySelectorAll<HTMLElement>(ROW_LINK),
			).find((el) => el.getAttribute("href") === href);
			if (done(same)) return;
			if (from?.neighbours.some(done)) return;
		}
		focusHeading();
	}, [workspace?.slug]);

	return (
		<PeekContext.Provider value={open}>
			{children}
			<TaskPeek
				reference={reference}
				onClose={close}
				onRename={rename}
				onDeleted={() => {
					afterDelete.current = true;
					close();
				}}
				restoreFocus={restoreFocus}
			/>
		</PeekContext.Provider>
	);
}
