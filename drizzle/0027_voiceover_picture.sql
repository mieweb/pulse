ALTER TABLE `drafts` ADD `voiceover_layout` text;--> statement-breakpoint
ALTER TABLE `segments` ADD `voiceover_lineage` text;--> statement-breakpoint
ALTER TABLE `voiceover_takes` ADD `picture_anchor` text;--> statement-breakpoint
INSERT INTO `settings` (`key`, `value`) SELECT 'migration.voiceoverPicture.pending', '1' WHERE EXISTS (SELECT 1 FROM drafts WHERE undo_history IS NOT NULL) OR EXISTS (SELECT 1 FROM voiceover_takes) ON CONFLICT (`key`) DO UPDATE SET `value` = '1';
