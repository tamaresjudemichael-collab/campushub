const { pool } = require('../db');

async function main() {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS student_qr_codes (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        student_id INT UNSIGNED NOT NULL,
        token_hash CHAR(64) NOT NULL,
        status ENUM('active', 'revoked') NOT NULL DEFAULT 'active',
        active_slot TINYINT GENERATED ALWAYS AS (IF(status = 'active', 1, NULL)) PERSISTENT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revoked_at DATETIME NULL,
        PRIMARY KEY (id),
        UNIQUE KEY uq_student_qr_token_hash (token_hash),
        UNIQUE KEY uq_student_qr_one_active (student_id, active_slot),
        KEY idx_student_qr_status (status, student_id),
        CONSTRAINT fk_student_qr_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS attendance_records (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        student_id INT UNSIGNED NOT NULL,
        enrollment_id INT UNSIGNED NOT NULL,
        schedule_id INT UNSIGNED NOT NULL,
        academic_year_id INT UNSIGNED NOT NULL,
        class_date DATE NOT NULL,
        scanned_at DATETIME NOT NULL,
        status ENUM('present', 'late') NOT NULL,
        scan_source ENUM('webcam', 'usb', 'manual', 'esp32cam') NOT NULL DEFAULT 'webcam',
        scanned_by_user_id INT UNSIGNED NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_attendance_student_schedule_date (student_id, schedule_id, class_date),
        KEY idx_attendance_year_date (academic_year_id, class_date),
        KEY idx_attendance_schedule_date (schedule_id, class_date, status),
        KEY idx_attendance_student_date (student_id, class_date),
        CONSTRAINT fk_attendance_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE RESTRICT,
        CONSTRAINT fk_attendance_enrollment FOREIGN KEY (enrollment_id) REFERENCES student_enrollments (id) ON DELETE RESTRICT,
        CONSTRAINT fk_attendance_schedule FOREIGN KEY (schedule_id) REFERENCES class_schedules (id) ON DELETE RESTRICT,
        CONSTRAINT fk_attendance_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT,
        CONSTRAINT fk_attendance_scanner FOREIGN KEY (scanned_by_user_id) REFERENCES users (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('Phase 6 tables are ready. Existing records were preserved.');
  } catch (error) {
    console.error(`Could not prepare Phase 6 tables: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
