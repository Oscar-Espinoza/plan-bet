CREATE INDEX `buddy_messages_created_at_idx` ON `buddy_messages` (`created_at`);--> statement-breakpoint
CREATE INDEX `credit_entries_return_created_idx` ON `credit_entries` (`created_at`,`outcome`) WHERE "credit_entries"."kind" = 'return';--> statement-breakpoint
CREATE INDEX `ingestion_runs_started_at_idx` ON `ingestion_runs` (`started_at`,`provider`,`status`);