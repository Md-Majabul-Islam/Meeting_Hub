-- Run once as MySQL root ONLY if the portal says "Cannot create password_resets table".
USE meeting_hub;
CREATE TABLE IF NOT EXISTS password_resets (
  id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT NULL, email VARCHAR(255) NOT NULL,
  code_hash VARCHAR(255) NULL, expires_at DATETIME NOT NULL, attempts INT NOT NULL DEFAULT 0,
  used BOOLEAN NOT NULL DEFAULT FALSE, ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_reset_email (email), INDEX idx_reset_ip (ip_address)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
