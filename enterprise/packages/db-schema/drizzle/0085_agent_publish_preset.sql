-- ED-115: tenant-level agent publish approval preset slot.
ALTER TABLE "ecp_approval_settings" ADD COLUMN IF NOT EXISTS "agent_publish_preset_slug" varchar(64);
