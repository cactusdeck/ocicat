import type {
	WebhookDeliveryDTO,
	WebhookDeliveryState,
} from "@cactusdeck/pulso-shared";
import { useId, useState } from "react";
import { useSendWebhookNow, useWebhookDeliveries } from "../../api/webhooks";
import { type MessageKey, useLocale, useT } from "../../i18n";
import { Button, useToast } from "../../ui";
import { formatAbsolute } from "../activity/time";
import { Skeleton } from "../common/Skeleton";
import { ErrorState } from "../common/states";
import { describeError } from "../common/validation";
import styles from "./Integrations.module.css";
import { EVENT_LABELS } from "./WebhookDialog";

const STATES: Record<WebhookDeliveryState, MessageKey> = {
	pending: "webhooks.delivery.pending",
	done: "webhooks.delivery.done",
	failed: "webhooks.delivery.failed",
	skipped: "webhooks.delivery.skipped",
};

/**
 * What a delivery sent at once ("Probar", "Reenviar") came back with: a status region when
 * it arrived, an alert when it did not.
 */
export function DeliveryResult({ delivery }: { delivery: WebhookDeliveryDTO }) {
	const t = useT();
	const ok = delivery.state === "done" || delivery.state === "skipped";
	const text =
		delivery.state === "done"
			? t("webhooks.result.done", {
					status: delivery.status ?? 0,
					ms: delivery.durationMs ?? 0,
				})
			: delivery.state === "skipped"
				? t("webhooks.result.skipped")
				: delivery.state === "pending"
					? t("webhooks.result.pending")
					: delivery.status === null || delivery.status === 0
						? t("webhooks.result.noAnswer")
						: t("webhooks.result.failed", { status: delivery.status });
	return (
		<p role={ok ? "status" : "alert"} className={styles.result}>
			{text}
		</p>
	);
}

/** One webhook's latest deliveries (state, code, duration, when), each one sendable again. */
export function WebhookDeliveries({
	workspaceId,
	webhookId,
}: {
	workspaceId: string;
	webhookId: string;
}) {
	const t = useT();
	const { locale } = useLocale();
	const toast = useToast();
	const titleId = useId();
	const deliveries = useWebhookDeliveries(webhookId);
	const send = useSendWebhookNow(workspaceId, webhookId);
	const [result, setResult] = useState<WebhookDeliveryDTO | null>(null);

	async function redeliver(id: string) {
		setResult(null);
		try {
			setResult(await send.mutateAsync({ redeliver: id }));
		} catch (e) {
			toast.show({
				title: describeError(e).form ?? t("errors.generic"),
				tone: "error",
			});
		}
	}

	const list = deliveries.data;
	const sending =
		send.isPending && send.variables && "redeliver" in send.variables
			? send.variables.redeliver
			: null;
	return (
		<div className={styles.history}>
			<h4 id={titleId} className={styles.historyTitle}>
				{t("webhooks.deliveries.title")}
			</h4>
			<p className={styles.note}>{t("webhooks.deliveries.help")}</p>
			<div aria-live="polite">
				{result ? <DeliveryResult delivery={result} /> : null}
			</div>
			{deliveries.isError ? (
				<ErrorState
					message={t("webhooks.deliveries.loadError")}
					onRetry={() => deliveries.refetch()}
				/>
			) : !list ? (
				<Skeleton width="60%" height={20} />
			) : list.length === 0 ? (
				<p className={styles.note}>{t("webhooks.deliveries.empty")}</p>
			) : (
				<ul aria-labelledby={titleId} className={styles.deliveries}>
					{list.map((d) => {
						const event = t(EVENT_LABELS[d.event].label);
						const date = formatAbsolute(d.createdAt, locale);
						return (
							<li key={d.id} className={styles.delivery}>
								<span className={styles.deliveryEvent}>{event}</span>
								<span>{t(STATES[d.state])}</span>
								<span className={styles.deliveryMeta}>
									{[
										d.status === null
											? d.attempt > 0
												? t("webhooks.delivery.noAnswer")
												: null
											: d.status === 0
												? t("webhooks.delivery.noAnswer")
												: t("webhooks.delivery.status", { status: d.status }),
										d.durationMs === null
											? null
											: t("webhooks.delivery.duration", { ms: d.durationMs }),
										date,
									]
										.filter(Boolean)
										.join(" · ")}
								</span>
								{d.state === "pending" ? null : (
									<Button
										size="sm"
										variant="ghost"
										aria-label={t("webhooks.redeliverOf", { event, date })}
										loading={sending === d.id}
										onClick={() => void redeliver(d.id)}
									>
										{t("webhooks.redeliver")}
									</Button>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}
