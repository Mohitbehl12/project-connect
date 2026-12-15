CREATE TABLE `ai_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_usage_user_time` ON `ai_usage` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `compatibility_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`report_id` text NOT NULL,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`source` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`report_id`) REFERENCES `compatibility_reports`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `cq_report` ON `compatibility_questions` (`report_id`);--> statement-breakpoint
CREATE TABLE `compatibility_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`viewer_id` text NOT NULL,
	`subject_id` text NOT NULL,
	`score` integer NOT NULL,
	`content` text NOT NULL,
	`source` text NOT NULL,
	`model` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`viewer_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subject_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cr_pair` ON `compatibility_reports` (`viewer_id`,`subject_id`);--> statement-breakpoint
CREATE INDEX `cr_subject` ON `compatibility_reports` (`subject_id`);--> statement-breakpoint
ALTER TABLE `preferences` ADD `ai_compatibility` integer DEFAULT true NOT NULL;