import { Link } from "react-router";
import { useT } from "../../i18n";
import { EmptyState } from "../common/states";
import { useDocumentTitle } from "../common/useDocumentTitle";
import styles from "./Shell.module.css";

export default function NotFound() {
	const t = useT();
	useDocumentTitle(t("shell.notFound.title"));
	return (
		<div className={styles.page}>
			<h1 className={styles.srOnly}>{t("shell.notFound.title")}</h1>
			<EmptyState
				title={t("shell.notFound.title")}
				description={t("shell.notFound.description")}
				action={
					<Link className={styles.textLink} to="/">
						{t("shell.notFound.back")}
					</Link>
				}
			/>
		</div>
	);
}
