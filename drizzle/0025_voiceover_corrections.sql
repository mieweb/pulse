ALTER TABLE `voiceover_takes` ADD `playback_rate` real DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `transcript_model` text;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `transcript_status` text;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `transcript_words` text;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `caption_edit` text;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `replaced_sequence` integer;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `replaced_trim_end_ms` real;