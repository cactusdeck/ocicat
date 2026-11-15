ALTER TABLE `agent_webhooks` ADD `paused_reason` text;--> statement-breakpoint
CREATE INDEX `webhook_deliveries_user_id_task_id_idx` ON `webhook_deliveries` (`user_id`,`task_id`);