ALTER TABLE `drafts` ADD `description` text;--> statement-breakpoint
ALTER TABLE `drafts` ADD `description_generated` integer DEFAULT false NOT NULL;
