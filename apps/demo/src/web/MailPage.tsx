// Replaces Administration → Email in the demo (vite.config.ts): there is no
// mail server to set up, so the page says so instead of pretending to send.

import { Notice } from "@cactusdeck/pulso-web/src/features/common/Notice";
import { SectionHeader } from "@cactusdeck/pulso-web/src/features/common/SectionHeader";
import { useT } from "@cactusdeck/pulso-web/src/i18n";
import { TEXTS } from "../ui/texts";
import { useText } from "../ui/useText";

export default function MailPage() {
	const t = useT();
	const text = useText();
	return (
		<section>
			<SectionHeader title={t("admin.mail.title")} />
			<Notice>{text(TEXTS.mailPage)}</Notice>
		</section>
	);
}
