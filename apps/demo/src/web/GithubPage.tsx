// Replaces Settings → Integrations → GitHub in the demo (vite.config.ts).

import { Notice } from "@cactusdeck/pulso-web/src/features/common/Notice";
import { SectionHeader } from "@cactusdeck/pulso-web/src/features/common/SectionHeader";
import { useT } from "@cactusdeck/pulso-web/src/i18n";
import { TEXTS } from "../ui/texts";
import { useText } from "../ui/useText";

export default function GithubPage() {
	const t = useT();
	const text = useText();
	return (
		<section>
			<SectionHeader title={t("integrations.github")} />
			<Notice>{text(TEXTS.githubPage)}</Notice>
		</section>
	);
}
