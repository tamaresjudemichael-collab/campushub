const { pool } = require('../db');

async function main() {
  try {
    const [[dispatchTable]] = await pool.execute(`SELECT COUNT(*) AS total FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'announcement_notification_dispatches'`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS notifications (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id INT UNSIGNED NOT NULL,
      title VARCHAR(160) NOT NULL,
      message VARCHAR(1000) NOT NULL,
      type VARCHAR(40) NOT NULL,
      event_key VARCHAR(190) NOT NULL,
      related_record_type VARCHAR(40) NULL,
      related_record_id INT UNSIGNED NULL,
      available_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      is_read TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      read_at DATETIME NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_notification_user_event (user_id, event_key),
      KEY idx_notification_user_unread (user_id, is_read, available_at, id),
      KEY idx_notification_related (related_record_type, related_record_id),
      CONSTRAINT fk_notification_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    await pool.execute(`CREATE TABLE IF NOT EXISTS announcement_notification_dispatches (
      announcement_id INT UNSIGNED NOT NULL,
      dispatched_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (announcement_id),
      CONSTRAINT fk_notification_dispatch_announcement FOREIGN KEY (announcement_id) REFERENCES announcements (id) ON DELETE RESTRICT
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    if (Number(dispatchTable.total) === 0) {
      await pool.execute(`INSERT IGNORE INTO announcement_notification_dispatches (announcement_id)
        SELECT id FROM announcements WHERE status <> 'published' OR publish_at <= CURRENT_TIMESTAMP`);
    }
    console.log('Phase 9 notifications table is ready. Existing records were preserved.');
  } catch (error) {
    console.error(`Could not prepare Phase 9 table: ${error.message}`);
    process.exitCode = 1;
  } finally { await pool.end(); }
}

main();
