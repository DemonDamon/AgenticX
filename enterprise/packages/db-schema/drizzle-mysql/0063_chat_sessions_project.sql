-- ED-080: workspace (collab project) isolation key for ordinary chat sessions (nullable; null = personal).
ALTER TABLE `chat_sessions` ADD COLUMN `project_id` varchar(64) NULL;
--> statement-breakpoint
CREATE INDEX `chat_sessions_tenant_user_project_idx` ON `chat_sessions` (`tenant_id`, `user_id`, `project_id`);
