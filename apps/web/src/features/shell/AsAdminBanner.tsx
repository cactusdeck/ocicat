import { useClaimWorkspace } from "../../api/admin";
import { useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { describeError } from "../common/validation";
import styles from "./Shell.module.css";

/** Shown over a space the installation admin is only visiting; joining makes them its admin. */
export function AsAdminBanner({ slug }: { slug: string }) {
	const t = useT();
	const toast = useToast();
	const claim = useClaimWorkspace();

	async function join() {
		try {
			await claim.mutateAsync(slug);
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("shell.asAdmin.joinError"),
				tone: "error",
			});
		}
	}

	return (
		<div className={styles.asAdmin} role="status">
			<span>{t("shell.asAdmin.notice")}</span>
			<Button size="sm" loading={claim.isPending} onClick={join}>
				{t("shell.asAdmin.join")}
			</Button>
		</div>
	);
}
