import { useT } from "../i18n";
import { Spinner } from "../ui";
import styles from "./Home.module.css";

/** Placeholder until the real routes land. */
export default function Home() {
	const t = useT();
	return (
		<main className={styles.home}>
			<h1 className={styles.name}>{t("app.name")}</h1>
			<Spinner size={20} />
		</main>
	);
}
