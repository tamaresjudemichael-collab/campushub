const { pool } = require('../db');

async function main() {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS grading_periods (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        academic_year_id INT UNSIGNED NOT NULL,
        period_code VARCHAR(32) NOT NULL,
        period_name VARCHAR(80) NOT NULL,
        sequence_no TINYINT UNSIGNED NOT NULL,
        start_date DATE NOT NULL,
        end_date DATE NOT NULL,
        status ENUM('open', 'closed') NOT NULL DEFAULT 'open',
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_grading_period_year_code (academic_year_id, period_code),
        UNIQUE KEY uq_grading_period_year_sequence (academic_year_id, sequence_no),
        UNIQUE KEY uq_grading_period_id_year (id, academic_year_id),
        CONSTRAINT fk_grading_period_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT,
        CONSTRAINT chk_grading_period_dates CHECK (end_date >= start_date)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS student_grades (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        enrollment_id INT UNSIGNED NOT NULL,
        student_id INT UNSIGNED NOT NULL,
        subject_id INT UNSIGNED NOT NULL,
        teacher_assignment_id INT UNSIGNED NOT NULL,
        academic_year_id INT UNSIGNED NOT NULL,
        grading_period_id INT UNSIGNED NOT NULL,
        grade_value DECIMAL(5,2) NOT NULL,
        remarks VARCHAR(500) NULL,
        status ENUM('draft', 'submitted', 'finalized') NOT NULL DEFAULT 'draft',
        submitted_at DATETIME NULL,
        finalized_at DATETIME NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_student_grade_student_subject_year_period (student_id, subject_id, academic_year_id, grading_period_id),
        KEY idx_student_grades_student_year_period (student_id, academic_year_id, grading_period_id),
        KEY idx_student_grades_assignment (teacher_assignment_id, grading_period_id),
        CONSTRAINT fk_grade_enrollment FOREIGN KEY (enrollment_id) REFERENCES student_enrollments (id) ON DELETE RESTRICT,
        CONSTRAINT fk_grade_student FOREIGN KEY (student_id) REFERENCES students (id) ON DELETE RESTRICT,
        CONSTRAINT fk_grade_subject FOREIGN KEY (subject_id) REFERENCES subjects (id) ON DELETE RESTRICT,
        CONSTRAINT fk_grade_assignment FOREIGN KEY (teacher_assignment_id) REFERENCES teacher_subject_assignments (id) ON DELETE RESTRICT,
        CONSTRAINT fk_grade_period_year FOREIGN KEY (grading_period_id, academic_year_id) REFERENCES grading_periods (id, academic_year_id) ON DELETE RESTRICT,
        CONSTRAINT fk_grade_year FOREIGN KEY (academic_year_id) REFERENCES academic_years (id) ON DELETE RESTRICT,
        CONSTRAINT chk_grade_value CHECK (grade_value >= 0 AND grade_value <= 100)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS announcements (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        title VARCHAR(160) NOT NULL,
        content TEXT NOT NULL,
        audience ENUM('all', 'students', 'teachers') NOT NULL DEFAULT 'all',
        status ENUM('draft', 'published', 'archived') NOT NULL DEFAULT 'draft',
        publish_at DATETIME NOT NULL,
        author_user_id INT UNSIGNED NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_announcements_feed (status, publish_at, audience),
        CONSTRAINT fk_announcement_author FOREIGN KEY (author_user_id) REFERENCES users (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('Phase 5 tables are ready. Existing records were preserved.');
  } catch (error) {
    console.error(`Could not prepare Phase 5 tables: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
