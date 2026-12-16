-- ED-084: distinguish desktop device authorization from web QR portal login.
ALTER TABLE `desktop_device_auth` ADD `channel` varchar(16) NOT NULL DEFAULT 'desktop';
