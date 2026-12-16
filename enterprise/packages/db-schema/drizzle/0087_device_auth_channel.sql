-- ED-084: distinguish desktop device authorization from web QR portal login.
ALTER TABLE "desktop_device_auth" ADD COLUMN IF NOT EXISTS "channel" varchar(16) DEFAULT 'desktop' NOT NULL;
