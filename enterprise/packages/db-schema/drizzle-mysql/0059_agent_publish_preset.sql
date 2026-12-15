-- ED-115: tenant-level agent publish approval preset slot.
ALTER TABLE `ecp_approval_settings` ADD COLUMN `agent_publish_preset_slug` varchar(64);
