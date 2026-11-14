import type { PersonDTO, PresenceScope } from "@cactusdeck/pulso-shared";
import { useEffect, useRef } from "react";
import { useProjectPeople } from "../../api/projects";
import { useT } from "../../i18n";
import { useOthersHere } from "../../realtime/usePresence";
import { Avatar, Popover } from "../../ui";
import { useShell } from "../shell/ShellContext";
import styles from "./PresenceAvatars.module.css";

const SHOWN = 4;

/**
 * The other people looking at the same project or task, as small avatars (four at most, then "+N").
 * It is one button: the full list opens from it, with the keyboard too. Nothing here is announced
 * when it changes: people coming and going are not news. Names and photos come from the project's
 * people (guests cannot read the member list), never from the members list.
 */
export function PresenceAvatars({
	scope,
	projectId,
}: {
	scope: PresenceScope;
	projectId: string;
}) {
	const t = useT();
	const { me } = useShell();
	const ids = useOthersHere(scope, me.user.id);
	const people = useProjectPeople(projectId);
	const directory = people.data;
	// Somebody the list does not have yet (new to the project): ask again, once for each such person.
	const unknown = directory
		? ids.filter((id) => !directory.some((p) => p.id === id))
		: [];
	const asked = useRef(new Set<string>());
	const { refetch } = people;
	const fresh = unknown.filter((id) => !asked.current.has(id)).join(",");
	useEffect(() => {
		if (fresh === "") return;
		for (const id of fresh.split(",")) asked.current.add(id);
		void refetch();
	}, [fresh, refetch]);
	if (ids.length === 0 || !directory) return null;
	const byId = new Map(directory.map((p) => [p.id, p]));
	const here = ids.flatMap((id) => byId.get(id) ?? []);
	if (here.length === 0) return null;
	const names = here.map((p) => p.name).join(", ");
	const label = t("presence.label", { names });
	const rest = here.length - SHOWN;
	return (
		<div className={styles.root}>
			<Popover
				aria-label={t("presence.list")}
				align="end"
				trigger={
					<button
						type="button"
						className={styles.button}
						aria-label={label}
						title={label}
					>
						{here.slice(0, SHOWN).map((p) => (
							<Person key={p.id} person={p} />
						))}
						{rest > 0 ? (
							<span className={styles.more} aria-hidden="true">
								{t("presence.more", { count: rest })}
							</span>
						) : null}
					</button>
				}
			>
				<ul className={styles.list}>
					{here.map((p) => (
						<li key={p.id} className={styles.item}>
							<Avatar name={p.name} src={p.avatarUrl} size="sm" decorative />
							<span>{p.name}</span>
						</li>
					))}
				</ul>
			</Popover>
		</div>
	);
}

function Person({ person }: { person: PersonDTO }) {
	return (
		<span className={styles.person}>
			<Avatar name={person.name} src={person.avatarUrl} size="sm" decorative />
		</span>
	);
}
