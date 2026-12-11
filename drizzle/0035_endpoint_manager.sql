-- The endpoint preview already created these tables and may have live grants and pending operations.
CREATE TABLE IF NOT EXISTS `endpoint_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`authority` text NOT NULL,
	`owner_id` text NOT NULL,
	`remote_grant_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `endpoint_grants_remote` ON `endpoint_grants` (`provider_id`,`authority`,`owner_id`,`remote_grant_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `endpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`provider_id` text NOT NULL,
	`service_url` text NOT NULL,
	`authority` text NOT NULL,
	`owner_id` text NOT NULL,
	`resource_id` text NOT NULL,
	`display_name` text NOT NULL,
	`nickname` text,
	`enabled` integer DEFAULT true NOT NULL,
	`status` text NOT NULL,
	`permissions` text NOT NULL,
	`last_checked_at` integer,
	`grant_id` text,
	FOREIGN KEY (`grant_id`) REFERENCES `endpoint_grants`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `endpoints_resource` ON `endpoints` (`provider_id`,`service_url`,`authority`,`owner_id`,`resource_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `pending_endpoint_detaches` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text DEFAULT 'detach' NOT NULL,
	`provider_id` text NOT NULL,
	`service_url` text NOT NULL,
	`authority` text NOT NULL,
	`owner_id` text NOT NULL,
	`resource_id` text NOT NULL,
	`remote_grant_id` text NOT NULL
);
