CREATE DATABASE IF NOT EXISTS meeting_hub CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE meeting_hub;

CREATE TABLE IF NOT EXISTS meetings (
  id VARCHAR(80) PRIMARY KEY,
  name VARCHAR(500) NOT NULL,
  reference_no VARCHAR(150) NULL,
  meeting_date DATE NOT NULL,
  start_time VARCHAR(10) NULL,
  end_time VARCHAR(10) NULL,
  facilitator VARCHAR(255) NULL,
  venue VARCHAR(255) NULL,
  remarks TEXT NULL,
  present_json JSON NOT NULL,
  absent_json JSON NOT NULL,
  recorded_by VARCHAR(255) NULL,
  designation VARCHAR(255) NULL,
  email VARCHAR(255) NULL,
  actions_json JSON NOT NULL,
  record_state ENUM('draft','final') NOT NULL DEFAULT 'final',
  owner_user_id BIGINT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_meeting_date (meeting_date),
  INDEX idx_meeting_reference (reference_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;


CREATE TABLE IF NOT EXISTS users (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(80) NOT NULL UNIQUE,
  email VARCHAR(255) NULL UNIQUE,
  full_name VARCHAR(160) NOT NULL, password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','editor','viewer') NOT NULL DEFAULT 'viewer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE, totp_secret TEXT NULL,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS login_attempts (
  username VARCHAR(80) NOT NULL, ip_address VARCHAR(64) NOT NULL,
  failed_count INT NOT NULL DEFAULT 0, locked_until DATETIME NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY(username, ip_address)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT NULL, username VARCHAR(80) NULL,
  event_type VARCHAR(80) NOT NULL, entity_type VARCHAR(80) NULL, entity_id VARCHAR(100) NULL,
  details JSON NULL, ip_address VARCHAR(64) NULL, user_agent VARCHAR(500) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_created (created_at), INDEX idx_audit_user (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
