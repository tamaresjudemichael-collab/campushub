const { pool } = require('../db');

async function main() {
  try {
    await pool.execute(`CREATE TABLE IF NOT EXISTS audit_logs (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id INT UNSIGNED NULL,
      action VARCHAR(100) NOT NULL,
      record_type VARCHAR(50) NULL,
      record_id INT UNSIGNED NULL,
      details JSON NULL,
      ip_address VARCHAR(45) NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_audit_created (created_at, id),
      KEY idx_audit_actor (user_id, created_at, id),
      KEY idx_audit_target (record_type, record_id, created_at),
      CONSTRAINT fk_audit_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    await pool.execute(`CREATE TABLE IF NOT EXISTS system_settings (
      setting_key VARCHAR(64) NOT NULL,
      setting_value TEXT NOT NULL,
      updated_by_user_id INT UNSIGNED NULL,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (setting_key),
      CONSTRAINT fk_setting_updater FOREIGN KEY (updated_by_user_id) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

    const defaults = [
      ['institution_name', 'CampusHub Institution'], ['system_name', 'CampusHub'],
      ['default_academic_year_id', ''], ['attendance_late_threshold', '15'],
      ['maintenance_mode', '0'], ['notifications_enabled', '1']
    ];
    for (const [key, value] of defaults) await pool.execute('INSERT IGNORE INTO system_settings (setting_key, setting_value) VALUES (?, ?)', [key, value]);
    console.log('Phase 10 audit and settings tables are ready. Existing records were preserved.');
  } catch (error) {
    console.error(`Could not prepare Phase 10 tables: ${error.message}`);
    process.exitCode = 1;
  } finally { await pool.end(); }
}

main();
