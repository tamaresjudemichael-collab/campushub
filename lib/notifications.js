let notificationsEnabled = true;

function setNotificationsEnabled(enabled) {
  notificationsEnabled = Boolean(enabled);
}

function schoolDate(offsetDays = 0) {
  const zone = process.env.APP_TIME_ZONE || 'Asia/Manila';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date()).map((part) => [part.type, part.value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offsetDays)).toISOString().slice(0, 10);
}

async function addNotification(connection, { userId, title, message, type, eventKey, relatedType = null, relatedId = null, availableAt = null }) {
  if (!notificationsEnabled) return;
  await connection.execute(`INSERT IGNORE INTO notifications
    (user_id, title, message, type, event_key, related_record_type, related_record_id, available_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
  [userId, title, message, type, eventKey, relatedType, relatedId, availableAt]);
}

async function notifyAnnouncement(executor, announcementId) {
  const [dispatched] = await executor.execute(`SELECT d.announcement_id FROM announcement_notification_dispatches d
    JOIN announcements a ON a.id = d.announcement_id WHERE d.announcement_id = ?
      AND d.dispatched_at >= a.publish_at AND d.dispatched_at >= a.updated_at`, [announcementId]);
  if (dispatched[0]) return;
  const [announcements] = await executor.execute('SELECT id, title, audience, publish_at FROM announcements WHERE id = ? AND status = \'published\' AND publish_at <= CURRENT_TIMESTAMP', [announcementId]);
  const announcement = announcements[0];
  if (!announcement) return;
  const roleScope = announcement.audience === 'all' ? "u.role IN ('admin','teacher','student')" : "(u.role = 'admin' OR u.role = ?)";
  const params = announcement.audience === 'all' ? [announcement.id] : [announcement.audience === 'students' ? 'student' : 'teacher', announcement.id];
  const [users] = await executor.execute(`SELECT u.id FROM users u WHERE u.is_active = 1 AND ${roleScope}
    AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.user_id = u.id AND n.event_key = CONCAT('announcement:', ?))`, params);
  for (const user of users) await addNotification(executor, {
    userId: user.id,
    title: 'New announcement',
    message: announcement.title,
    type: 'announcement',
    eventKey: `announcement:${announcement.id}`,
    relatedType: 'announcement',
    relatedId: announcement.id,
    availableAt: announcement.publish_at
  });
  await executor.execute(`INSERT INTO announcement_notification_dispatches (announcement_id) VALUES (?)
    ON DUPLICATE KEY UPDATE dispatched_at = CURRENT_TIMESTAMP`, [announcement.id]);
}

async function notifyEnrollment(executor, enrollment, eventKey = `enrollment:${enrollment.id}`) {
  const [rows] = await executor.execute(`SELECT s.user_id AS studentUserId, s.student_number AS studentNumber,
    sec.section_name AS sectionName, y.year_name AS yearName FROM students s
    JOIN student_enrollments e ON e.student_id = s.id JOIN sections sec ON sec.id = e.section_id
    JOIN academic_years y ON y.id = e.academic_year_id WHERE e.id = ?`, [enrollment.id]);
  const row = rows[0];
  if (!row) return;
  const studentTitle = enrollment.status === 'enrolled' ? 'Enrollment confirmed' : 'Enrollment status updated';
  await addNotification(executor, { userId: row.studentUserId, title: studentTitle, message: `Your enrollment in ${row.sectionName} (${row.yearName}) is ${enrollment.status}.`, type: 'enrollment', eventKey, relatedType: 'enrollment', relatedId: enrollment.id });
  const [teachers] = await executor.execute(`SELECT DISTINCT t.user_id AS userId FROM teacher_subject_assignments a
    JOIN teachers t ON t.id = a.teacher_id JOIN users u ON u.id = t.user_id AND u.is_active = 1
    WHERE a.section_id = ? AND a.academic_year_id = ? AND a.status = 'active'`, [enrollment.sectionId, enrollment.academicYearId]);
  for (const teacher of teachers) await addNotification(executor, { userId: teacher.userId, title: enrollment.status === 'enrolled' ? 'New class enrollment' : 'Class enrollment updated', message: `${row.studentNumber} is ${enrollment.status} in ${row.sectionName} (${row.yearName}).`, type: 'enrollment', eventKey, relatedType: 'enrollment', relatedId: enrollment.id });
  await notifyAdmins(executor, 'Enrollment activity', `${row.studentNumber} enrolled in ${row.sectionName} (${row.yearName}).`, eventKey, 'enrollment', enrollment.id);
}

async function notifyAdmins(executor, title, message, eventKey, relatedType, relatedId) {
  const [admins] = await executor.execute("SELECT id FROM users WHERE role = 'admin' AND is_active = 1");
  for (const admin of admins) await addNotification(executor, { userId: admin.id, title, message, type: relatedType, eventKey, relatedType, relatedId });
}

async function notifySchedule(executor, schedule, eventKey, title = 'Class schedule changed') {
  const [rows] = await executor.execute(`SELECT a.teacher_id, t.user_id AS teacherUserId, tu.is_active AS teacherActive, a.section_id, a.academic_year_id,
    sub.subject_name AS subjectName, sec.section_name AS sectionName, y.year_name AS yearName,
    cs.day_of_week, cs.start_time, cs.end_time, cs.is_active
    FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
    JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id
    JOIN subjects sub ON sub.id = a.subject_id
    JOIN sections sec ON sec.id = a.section_id JOIN academic_years y ON y.id = a.academic_year_id
    WHERE cs.id = ?`, [schedule.id]);
  const row = rows[0];
  if (!row) return;
  const state = row.is_active ? `${row.day_of_week} ${String(row.start_time).slice(0,5)}–${String(row.end_time).slice(0,5)}` : 'inactive';
  const message = `${row.subjectName} · ${row.sectionName} (${row.yearName}): ${state}.`;
  if (row.teacherActive) await addNotification(executor, { userId: row.teacherUserId, title, message, type: 'schedule', eventKey, relatedType: 'schedule', relatedId: schedule.id });
  const [students] = await executor.execute(`SELECT DISTINCT s.user_id AS userId FROM student_enrollments e
    JOIN students s ON s.id = e.student_id JOIN users u ON u.id = s.user_id AND u.is_active = 1
    WHERE e.section_id = ? AND e.academic_year_id = ? AND e.status = 'enrolled'`, [row.section_id, row.academic_year_id]);
  for (const student of students) await addNotification(executor, { userId: student.userId, title, message, type: 'schedule', eventKey, relatedType: 'schedule', relatedId: schedule.id });
}

async function startNotificationJobs(pool) {
  const run = async () => {
    try {
      const today = schoolDate();
      const yesterday = schoolDate(-1);
      const [[setting]] = await pool.execute("SELECT setting_value FROM system_settings WHERE setting_key = 'notifications_enabled'");
      setNotificationsEnabled(setting?.setting_value !== '0');
      if (!notificationsEnabled) return;
      const [announcements] = await pool.execute(`SELECT a.id FROM announcements a LEFT JOIN announcement_notification_dispatches d ON d.announcement_id = a.id
        WHERE a.status = 'published' AND a.publish_at <= CURRENT_TIMESTAMP
          AND (d.announcement_id IS NULL OR d.dispatched_at < a.publish_at OR d.dispatched_at < a.updated_at)`);
      for (const announcement of announcements) await notifyAnnouncement(pool, announcement.id);

      await pool.execute(`INSERT IGNORE INTO notifications (user_id, title, message, type, event_key, related_record_type, related_record_id)
        SELECT u.id, 'Grade submission reminder', CONCAT('Grades are due for ', p.period_name, '.'), 'grade_reminder',
          CONCAT('grade-reminder:', a.id, ':', p.id), 'grading_period', p.id
        FROM grading_periods p JOIN teacher_subject_assignments a ON a.academic_year_id = p.academic_year_id AND a.status = 'active'
        JOIN teachers t ON t.id = a.teacher_id JOIN users u ON u.id = t.user_id AND u.is_active = 1
        WHERE p.status = 'open' AND p.end_date BETWEEN ? AND DATE_ADD(?, INTERVAL 3 DAY)
          AND EXISTS (SELECT 1 FROM student_enrollments e WHERE e.section_id = a.section_id AND e.academic_year_id = a.academic_year_id AND e.status = 'enrolled'
            AND NOT EXISTS (SELECT 1 FROM student_grades g WHERE g.enrollment_id = e.id AND g.teacher_assignment_id = a.id AND g.grading_period_id = p.id AND g.status IN ('submitted','finalized')))` , [today, today]);

      await pool.execute(`INSERT IGNORE INTO notifications (user_id, title, message, type, event_key, related_record_type, related_record_id)
        SELECT u.id, 'Attendance summary', CONCAT('Yesterday: ', COUNT(*), ' attendance scans (', COUNT(*) FILTER (WHERE ar.status = 'present'), ' present, ', COUNT(*) FILTER (WHERE ar.status = 'late'), ' late).'),
          'attendance_summary', CONCAT('attendance-summary:', ar.class_date), 'attendance_date', NULL
        FROM attendance_records ar JOIN users u ON u.role = 'admin' AND u.is_active = 1
        WHERE ar.class_date = ?
        GROUP BY u.id, ar.class_date`, [yesterday]);
    } catch (error) {
      console.error(`Notification job failed: ${error.message}`);
    }
  };
  await run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
}

module.exports = { addNotification, notifyAnnouncement, notifyEnrollment, notifyAdmins, notifySchedule, setNotificationsEnabled, startNotificationJobs };
