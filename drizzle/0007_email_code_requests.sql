CREATE TABLE `email_code_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`email_hash` text NOT NULL,
	`ip_hash` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `email_code_requests_email_idx` ON `email_code_requests` (`email_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_code_requests_ip_idx` ON `email_code_requests` (`ip_hash`,`created_at`);--> statement-breakpoint
CREATE INDEX `email_code_requests_created_idx` ON `email_code_requests` (`created_at`);