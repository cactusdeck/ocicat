import { useEffect, useState } from "react";

// The visual editor (TipTap and its Markdown codec) is a chunk of its own, fetched when a
// description is first edited (or when the pointer reaches «Editar»), never at startup.

export type EditorModule = typeof import("./RichEditor");

let loading: Promise<EditorModule> | null = null;
let loaded: EditorModule | null = null;

export function loadEditor(): Promise<EditorModule> {
	loading ??= import("./RichEditor").then(
		(module) => {
			loaded = module;
			return module;
		},
		(error: unknown) => {
			// Another try later (the network may come back).
			loading = null;
			throw error;
		},
	);
	return loading;
}

/** Starts fetching the editor without waiting for it. */
export function preloadEditor(): void {
	loadEditor().catch(() => {});
}

export interface EditorModuleState {
	module: EditorModule | null;
	/** The chunk could not be fetched: the description is edited as Markdown. */
	failed: boolean;
}

/** The editor's module once fetched (at once when an earlier edit fetched it already). */
export function useEditorModule(): EditorModuleState {
	const [state, setState] = useState<EditorModuleState>(() => ({
		module: loaded,
		failed: false,
	}));
	useEffect(() => {
		if (state.module) return;
		let live = true;
		loadEditor().then(
			(module) => {
				if (live) setState({ module, failed: false });
			},
			() => {
				if (live) setState({ module: null, failed: true });
			},
		);
		return () => {
			live = false;
		};
	}, [state.module]);
	return state;
}
