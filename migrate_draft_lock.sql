-- Run ONCE in MySQL Workbench as an admin (root). Existing MOMs become 'final' (locked).
-- (The meeting_hub_app user has no ALTER permission, so the app cannot do this itself.)
USE meeting_hub;

ALTER TABLE meetings
  ADD COLUMN record_state ENUM('draft','final') NOT NULL DEFAULT 'final',
  ADD COLUMN owner_user_id BIGINT NULL;
