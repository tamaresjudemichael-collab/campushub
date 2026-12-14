const { pool } = require('../db');

async function main() {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS academic_years (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        year_name VARCHAR(30) NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        status ENUM('active', 'inactive', 'archived') NOT NULL DEFAULT 'inactive',
        active_slot TINYINT GENERATED ALWAYS AS (IF(status = 'active', 1, NULL)) PERSISTENT,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_academic_years_name (year_name),
        UNIQUE KEY uq_academic_years_active (active_slot),
        CONSTRAINT chk_academic_year_dates CHECK (end_date > start_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS subjects (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        subject_code VARCHAR(32) NOT NULL,
        subject_name VARCHAR(120) NOT NULL,
        description VARCHAR(500) NULL,
        units DECIMAL(3,1) NOT NULL DEFAULT 3.0,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_subjects_code (subject_code),
        KEY idx_subjects_active_name (is_active, subject_name),
        CONSTRAINT chk_subjects_units CHECK (units > 0 AND units <= 99)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS sections (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        academic_year_id INT UNSIGNED NOT NULL,
        section_name VARCHAR(100) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_sections_year_name (academic_year_id, section_name),
        UNIQUE KEY uq_sections_id_year (id, academic_year_id),
        KEY idx_sections_active_name (is_active, section_name),
        CONSTRAINT fk_sections_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS student_enrollments (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        student_id INT UNSIGNED NOT NULL,
        section_id INT UNSIGNED NOT NULL,
        academic_year_id INT UNSIGNED NOT NULL,
        status ENUM('enrolled', 'withdrawn', 'completed') NOT NULL DEFAULT 'enrolled',
        enrolled_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_enrollment_student_section_year (student_id, section_id, academic_year_id),
        KEY idx_enrollments_section_year (section_id, academic_year_id, status),
        CONSTRAINT fk_enrollment_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE RESTRICT,
        CONSTRAINT fk_enrollment_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT,
        CONSTRAINT fk_enrollment_section_year FOREIGN KEY (section_id, academic_year_id) REFERENCES sections (id, academic_year_id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS teacher_subject_assignments (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        teacher_id INT UNSIGNED NOT NULL,
        subject_id INT UNSIGNED NOT NULL,
        section_id INT UNSIGNED NOT NULL,
        academic_year_id INT UNSIGNED NOT NULL,
        status ENUM('active', 'inactive') NOT NULL DEFAULT 'active',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_teacher_subject_section_year (teacher_id, subject_id, section_id, academic_year_id),
        KEY idx_assignments_section_year (section_id, academic_year_id, status),
        CONSTRAINT fk_assignment_teacher FOREIGN KEY (teacher_id) REFERENCES teachers (id) ON DELETE RESTRICT,
        CONSTRAINT fk_assignment_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE RESTRICT,
        CONSTRAINT fk_assignment_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT,
        CONSTRAINT fk_assignment_section_year FOREIGN KEY (section_id, academic_year_id) REFERENCES sections (id, academic_year_id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS class_schedules (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        assignment_id INT UNSIGNED NOT NULL,
        day_of_week ENUM('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday') NOT NULL,
        start_time TIME NOT NULL,
        end_time TIME NOT NULL,
        room VARCHAR(80) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_schedules_assignment_day_time (assignment_id, day_of_week, start_time, end_time, is_active),
        CONSTRAINT fk_schedule_assignment FOREIGN KEY (assignment_id) REFERENCES teacher_subject_assignments (id) ON DELETE RESTRICT,
        CONSTRAINT chk_schedule_time CHECK (end_time > start_time)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    console.log('Phase 4 academic tables are ready. Existing records were not changed.');
  } catch (error) {
    console.error(`Could not prepare academic tables: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
