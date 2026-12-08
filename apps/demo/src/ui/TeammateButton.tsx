import { Button } from "@cactusdeck/pulso-web/src/ui";
import { useEffect, useState } from "react";
import { TEAMMATE_PATH } from "../paths";
import type { TeammateDone } from "../sim/teammate";
import { projectKeyIn, send } from "./api";
import { TEXTS } from "./texts";
import { useText } from "./useText";

/** How long what the teammate did stays on screen. */
const SAID_MS = 8000;

export function TeammateButton() {
	const text = useText();
	const [busy, setBusy] = useState(false);
	const [done, setDone] = useState<TeammateDone | "failed" | "none" | null>(
		null,
	);

	useEffect(() => {
		if (!done) return;
		const timer = setTimeout(() => setDone(null), SAID_MS);
		return () => clearTimeout(timer);
	}, [done]);

	const act = async () => {
		setBusy(true);
		setDone(null);
		try {
			const did = await send<TeammateDone | null>("POST", TEAMMATE_PATH, {
				projectKey: projectKeyIn(location.pathname),
			});
			setDone(did ?? "none");
		} catch {
			setDone("failed");
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			<Button size="sm" variant="ghost" loading={busy} onClick={act}>
				{text(TEXTS.teammate)}
			</Button>
			<p className="demo-said" role="status">
				{busy
					? text(TEXTS.teammateBusy)
					: done === "failed"
						? text(TEXTS.failed)
						: done === "none"
							? text(TEXTS.teammateNone)
							: done
								? text(TEXTS.teammateDone, done)
								: ""}
			</p>
		</>
	);
}
