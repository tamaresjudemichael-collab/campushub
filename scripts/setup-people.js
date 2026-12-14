const { pool } = require('../db');

async function main() {
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS students (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id INT UNSIGNED NOT NULL,
        student_number VARCHAR(32) NOT NULL,
        birth_date DATE NULL,
        phone VARCHAR(32) NULL,
        address VARCHAR(255) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_students_user_id (user_id),
        UNIQUE KEY uq_students_student_number (student_number),
        CONSTRAINT fk_students_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.execute(`
      CREATE TABLE IF NOT EXISTS teachers (
        id INT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id INT UNSIGNED NOT NULL,
        employee_number VARCHAR(32) NOT NULL,
        department VARCHAR(120) NULL,
        phone VARCHAR(32) NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_teachers_user_id (user_id),
        UNIQUE KEY uq_teachers_employee_number (employee_number),
        CONSTRAINT fk_teachers_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    console.log('Student and teacher tables are ready. Existing records were not changed.');
  } catch (error) {
    console.error(`Could not prepare student and teacher tables: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
