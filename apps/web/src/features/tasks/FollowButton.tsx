import { Link } from "react-router";
import { type FollowTarget, useFollow } from "../../api/subscriptions";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { NOTIFICATION_SETTINGS } from "../settings/notificationsAnchor";

/**
 * "Seguir" / "Dejar de seguir" a task or a project: a toggle (`aria-pressed`) named for what a
 * press does ("Seguir esta tarea" / "Dejar de seguir esta tarea"), described by its
 * `FollowHint`. It changes at once and goes back, saying why, when the server refuses. Guests
 * and archived projects follow too: following is reading.
 */
export function FollowButton({
	target,
	following,
	describedBy,
}: {
	target: FollowTarget;
	following: boolean;
	/** The id of the `FollowHint` that says what following brings. */
	describedBy: string;
}) {
	const t = useT();
	const toast = useToast();
	const follow = useFollow(target);

	async function toggle() {
		try {
			await follow.mutateAsync(!following);
		} catch (error) {
			toast.show({
				title: error instanceof Error ? error.message : t("errors.generic"),
				tone: "error",
			});
		}
	}

	return (
		<Button
			size="sm"
			aria-pressed={following}
			aria-label={t(
				`follow.${target.type}.${following ? "unfollow" : "follow"}`,
			)}
			aria-describedby={describedBy}
			onClick={() => void toggle()}
		>
			{t(following ? "follow.unfollow" : "follow.follow")}
		</Button>
	);
}

/**
 * One line on what following brings (a task: comments and its close; a project: new tasks and
 * closes), that being assigned or mentioned always notifies, and the way to the preferences.
 */
export function FollowHint({
	id,
	type,
	following,
	className,
}: {
	id: string;
	type: FollowTarget["type"];
	following: boolean;
	className?: string;
}) {
	const t = useT();
	return (
		<p id={id} className={className}>
			{t(`follow.${type}.${following ? "on" : "off"}`)} {t("follow.always")}{" "}
			<Link to={NOTIFICATION_SETTINGS}>{t("follow.preferences")}</Link>
		</p>
	);
}
