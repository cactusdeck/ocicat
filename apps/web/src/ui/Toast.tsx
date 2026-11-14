import * as RadixToast from "@radix-ui/react-toast";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useT } from "../i18n";
import { AlertIcon, CheckCircleIcon, CloseIcon, InfoIcon } from "./icons";
import styles from "./Toast.module.css";

/** A toast with a button needs time to be read and reached (WCAG 2.2.1). */
const ACTION_MS = 10_000;

export type ToastTone = "success" | "error" | "info";

export interface ToastInput {
	title: string;
	description?: string;
	tone?: ToastTone;
	/** Milliseconds before it closes by itself (default 5000, 10000 with an action so \"Undo\" can be reached; errors stay until dismissed). */
	duration?: number;
	/** One button next to the text, such as "Abrir"; using it closes the toast. */
	action?: { label: string; onSelect(): void };
}

interface ToastItem extends ToastInput {
	id: number;
	open: boolean;
}

interface ToastApi {
	show(toast: ToastInput): number;
	dismiss(id: number): void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
	const api = useContext(ToastContext);
	if (!api) throw new Error("useToast must be used inside <ToastProvider>");
	return api;
}

const ICONS = {
	success: CheckCircleIcon,
	error: AlertIcon,
	info: InfoIcon,
} as const;
const EXIT_MS = 200;

export function ToastProvider({ children }: { children: ReactNode }) {
	const t = useT();
	const [items, setItems] = useState<ToastItem[]>([]);
	const nextId = useRef(1);

	const removals = useRef(new Set<ReturnType<typeof setTimeout>>());
	useEffect(() => {
		const pending = removals.current;
		return () => {
			for (const timer of pending) clearTimeout(timer);
			pending.clear();
		};
	}, []);

	const dismiss = useCallback((id: number) => {
		setItems((list) =>
			list.map((x) => (x.id === id ? { ...x, open: false } : x)),
		);
		const timer = setTimeout(() => {
			removals.current.delete(timer);
			setItems((list) => list.filter((x) => x.id !== id));
		}, EXIT_MS);
		removals.current.add(timer);
	}, []);

	const show = useCallback((toast: ToastInput) => {
		const id = nextId.current++;
		setItems((list) => [...list, { ...toast, id, open: true }]);
		return id;
	}, []);

	const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

	return (
		<ToastContext.Provider value={api}>
			<RadixToast.Provider
				duration={5000}
				label={t("ui.toast.region")}
				swipeDirection="right"
			>
				{children}
				{items.map((item) => {
					const tone = item.tone ?? "info";
					const ToneIcon = ICONS[tone];
					return (
						<RadixToast.Root
							key={item.id}
							className={styles.toast}
							data-tone={tone}
							type={tone === "error" ? "foreground" : "background"}
							// Errors stay until dismissed; the rest close by themselves.
							duration={
								item.duration ??
								(tone === "error"
									? Number.POSITIVE_INFINITY
									: item.action
										? ACTION_MS
										: undefined)
							}
							open={item.open}
							onOpenChange={(open) => {
								if (!open) dismiss(item.id);
							}}
						>
							<span className={styles.icon}>
								<ToneIcon size={16} />
							</span>
							<div className={styles.text}>
								<RadixToast.Title className={styles.title}>
									{item.title}
								</RadixToast.Title>
								{item.description ? (
									<RadixToast.Description className={styles.description}>
										{item.description}
									</RadixToast.Description>
								) : null}
							</div>
							{item.action ? (
								<RadixToast.Action
									altText={item.action.label}
									className={styles.action}
									onClick={item.action.onSelect}
								>
									{item.action.label}
								</RadixToast.Action>
							) : null}
							<RadixToast.Close
								className={styles.close}
								aria-label={t("ui.toast.close")}
							>
								<CloseIcon size={14} />
							</RadixToast.Close>
						</RadixToast.Root>
					);
				})}
				<RadixToast.Viewport className={styles.viewport} />
			</RadixToast.Provider>
		</ToastContext.Provider>
	);
}
