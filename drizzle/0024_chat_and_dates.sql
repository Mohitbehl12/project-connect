ALTER TABLE `date_plans` ADD `reminded_day_at` integer;--> statement-breakpoint
ALTER TABLE `date_plans` ADD `reminded_hour_at` integer;--> statement-breakpoint
CREATE INDEX `dates_reminders` ON `date_plans` (`status`,`starts_at`);--> statement-breakpoint
ALTER TABLE `preferences` ADD `video_messages` integer DEFAULT true NOT NULL;