-- Run as a MySQL administrator. Replace the password with a unique strong password.
CREATE USER IF NOT EXISTS 'meeting_hub_backup'@'localhost'
  IDENTIFIED BY 'REPLACE_WITH_A_UNIQUE_STRONG_BACKUP_PASSWORD';
GRANT SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES
  ON meeting_hub.* TO 'meeting_hub_backup'@'localhost';
FLUSH PRIVILEGES;
