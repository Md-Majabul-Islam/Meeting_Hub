-- Run once as MySQL root ONLY if the portal says "Cannot add users.email".
-- Adds the email column used for employee email login.
USE meeting_hub;
ALTER TABLE users ADD COLUMN email VARCHAR(255) NULL UNIQUE AFTER username;
