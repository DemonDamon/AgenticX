ALTER TABLE `enterprise_runtime_virtual_models` ADD COLUMN `route_rule` varchar(16) NOT NULL DEFAULT 'weight';
--> statement-breakpoint
ALTER TABLE `enterprise_runtime_virtual_models` ADD COLUMN `session_sticky` boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE `enterprise_runtime_virtual_models` ADD COLUMN `session_idle_seconds` int NOT NULL DEFAULT 3600;
--> statement-breakpoint
ALTER TABLE `enterprise_runtime_virtual_models` ADD COLUMN `session_headers` json NOT NULL DEFAULT (JSON_ARRAY());
--> statement-breakpoint
ALTER TABLE `enterprise_runtime_virtual_models` ADD COLUMN `fallback_virtual_name` varchar(128) NOT NULL DEFAULT '';
