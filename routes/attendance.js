const crypto = require('crypto');
const { addNotification } = require('../lib/notifications');
const { writeAudit } = require('../lib/audit');
const QRCode = require('qrcode');

const APP_TIME_ZONE = process.env.APP_TIME_ZONE || 'Asia/Manila';
const graceValue = Number(process.env.ATTENDANCE_LATE_GRACE_MINUTES ?? 15);
const LATE_GRACE_MINUTES = Number.isInteger(graceValue) && graceValue >= 0 && graceValue <= 180 ? graceValue : 15;
const SCAN_SOURCES = ['webcam', 'usb', 'esp32cam'];

function positiveId(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function localParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIME_ZONE, weekday: 'long', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    day: values.weekday,
    date: `${values.year}-${values.month}-${values.day}`,
    time: `${values.hour}:${values.minute}:${values.second}`
  };
}

function sendFailure(error, response, next) {
  if (error.status) return response.status(error.status).json({ error: error.message });
  if (error.code === 'ER_DUP_ENTRY') return response.status(409).json({ error: 'Attendance has already been recorded for this student and class today.' });
  if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_ROW_IS_REFERENCED_2') return response.status(409).json({ error: 'A related academic record is no longer available.' });
  next(error);
}

function registerAttendanceRoutes(app, pool, requireAuth, requireRole, inTransaction) {
  const admin = [requireAuth, requireRole('admin')];
  const teacher = [requireAuth, requireRole('teacher')];
  const scanner = [requireAuth, (req, res, next) => ['admin', 'teacher'].includes(req.session.user?.role)
    ? next() : res.status(403).json({ error: 'Only authorized attendance staff can use the scanner.' })];

  async function issueQr(studentId) {
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    const qrDataUrl = await QRCode.toDataURL(token, { errorCorrectionLevel: 'M', margin: 1, width: 280 });
    const credentialId = await inTransaction(async (connection) => {
      const [students] = await connection.execute(`SELECT s.id FROM students s JOIN users u ON u.id = s.user_id
        WHERE s.id = ? AND u.is_active = 1 FOR UPDATE`, [studentId]);
      if (!students[0]) throw Object.assign(new Error('Active student record not found.'), { status: 404 });
      await connection.execute(`UPDATE student_qr_codes SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP
        WHERE student_id = ? AND status = 'active'`, [studentId]);
      const [result] = await connection.execute('INSERT INTO student_qr_codes (student_id, token_hash) VALUES (?, ?)', [studentId, tokenHash]);
      return result.insertId;
    });
    return { credentialId, qrDataUrl };
  }

  app.get('/api/admin/qr-credentials', ...admin, async (_req, res, next) => {
    try {
      const [items] = await pool.execute(`SELECT q.id, s.id AS studentId, s.student_number AS studentNumber,
        u.full_name AS studentName, q.status, q.created_at AS createdAt, q.revoked_at AS revokedAt
        FROM students s JOIN users u ON u.id = s.user_id
        LEFT JOIN student_qr_codes q ON q.id = (SELECT recent.id FROM student_qr_codes recent
          WHERE recent.student_id = s.id ORDER BY (recent.status = 'active') DESC, recent.created_at DESC LIMIT 1)
        ORDER BY u.full_name`);
      res.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/students/:id/qr', ...admin, async (req, res, next) => {
    const studentId = positiveId(req.params.id);
    if (!studentId) return res.status(400).json({ error: 'Choose a valid student.' });
    try {
      const credential = await issueQr(studentId);
      res.status(201).json({ id: credential.credentialId, qrDataUrl: credential.qrDataUrl, message: 'QR credential generated. The previous code, if any, was revoked.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.patch('/api/admin/qr-credentials/:id/revoke', ...admin, async (req, res, next) => {
    const credentialId = positiveId(req.params.id);
    if (!credentialId) return res.status(400).json({ error: 'Choose a valid QR credential.' });
    try {
      const [result] = await pool.execute(`UPDATE student_qr_codes SET status = 'revoked', revoked_at = CURRENT_TIMESTAMP
        WHERE id = ? AND status = 'active'`, [credentialId]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Active QR credential not found.' });
      res.json({ message: 'QR credential revoked.' });
    } catch (error) { next(error); }
  });

  app.get('/api/student/digital-id', ...[requireAuth, requireRole('student')], async (req, res, next) => {
    try {
      const [rows] = await pool.execute(`SELECT s.id AS studentId, s.student_number AS studentNumber, u.full_name AS fullName,
        s.birth_date AS birthDate, s.phone, s.address FROM students s JOIN users u ON u.id = s.user_id WHERE u.id = ? LIMIT 1`, [req.session.user.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Student profile not found.' });
      const [credentials] = await pool.execute("SELECT id FROM student_qr_codes WHERE student_id = ? AND status = 'active' LIMIT 1", [rows[0].studentId]);
      res.json({ profile: rows[0], hasActiveQr: Boolean(credentials[0]) });
    } catch (error) { next(error); }
  });

  app.post('/api/student/digital-id/qr', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const [rows] = await pool.execute('SELECT id FROM students WHERE user_id = ? LIMIT 1', [req.session.user.id]);
      if (!rows[0]) return res.status(404).json({ error: 'Student profile not found.' });
      const credential = await issueQr(rows[0].id);
      res.status(201).json({ id: credential.credentialId, qrDataUrl: credential.qrDataUrl, message: 'Your new QR ID is ready. Your previous QR code was revoked.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.get('/api/attendance/scan-options', ...scanner, async (req, res, next) => {
    const now = localParts();
    const role = req.session.user.role;
    try {
      const [items] = await pool.execute(`SELECT cs.id AS scheduleId, cs.day_of_week AS dayOfWeek, cs.start_time AS startTime,
        cs.end_time AS endTime, cs.room, a.teacher_id AS teacherId, a.section_id AS sectionId,
        a.academic_year_id AS academicYearId, sub.subject_name AS subjectName, sub.subject_code AS subjectCode,
        sec.section_name AS sectionName, y.year_name AS yearName, tu.full_name AS teacherName
        FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id AND a.status = 'active'
        JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id AND tu.is_active = 1
        JOIN subjects sub ON sub.id = a.subject_id AND sub.is_active = 1
        JOIN sections sec ON sec.id = a.section_id AND sec.is_active = 1
        JOIN academic_years y ON y.id = a.academic_year_id AND y.status <> 'archived'
        WHERE cs.is_active = 1 AND cs.day_of_week = ? AND cs.start_time <= ? AND cs.end_time >= ?
        ${role === 'teacher' ? 'AND t.user_id = ?' : ''}
        ORDER BY cs.start_time, sec.section_name, sub.subject_name`, role === 'teacher'
        ? [now.day, now.time, now.time, req.session.user.id] : [now.day, now.time, now.time]);
      res.json({ items, localDate: now.date, timeZone: APP_TIME_ZONE, lateGraceMinutes: LATE_GRACE_MINUTES });
    } catch (error) { next(error); }
  });

  app.get('/api/attendance/filter-options', ...scanner, async (req, res, next) => {
    const teacherOnly = req.session.user.role === 'teacher';
    const scope = teacherOnly ? 'WHERE t.user_id = ?' : '';
    const params = teacherOnly ? [req.session.user.id] : [];
    try {
      const [items] = await pool.execute(`SELECT DISTINCT a.academic_year_id AS yearId, y.year_name AS yearName,
        a.subject_id AS subjectId, sub.subject_name AS subjectName, a.section_id AS sectionId,
        sec.section_name AS sectionName, t.id AS teacherId, tu.full_name AS teacherName
        FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
        JOIN academic_years y ON y.id = a.academic_year_id JOIN subjects sub ON sub.id = a.subject_id
        JOIN sections sec ON sec.id = a.section_id JOIN teachers t ON t.id = a.teacher_id
        JOIN users tu ON tu.id = t.user_id ${scope} ORDER BY y.year_name DESC, sub.subject_name, sec.section_name`, params);
      const options = (key, label) => [...new Map(items.map((item) => [item[key], { id: item[key], label: item[label] }])).values()];
      res.json({ years: options('yearId', 'yearName'), subjects: options('subjectId', 'subjectName'),
        sections: options('sectionId', 'sectionName'), teachers: options('teacherId', 'teacherName') });
    } catch (error) { next(error); }
  });

  app.post('/api/attendance/scan', ...scanner, async (req, res, next) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const scheduleId = positiveId(req.body?.scheduleId);
    const source = req.body?.source ?? 'webcam';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return res.status(400).json({ error: 'The QR code is not a valid CampusHub credential.' });
    if (!scheduleId || !SCAN_SOURCES.includes(source)) return res.status(400).json({ error: 'Choose a current class schedule and valid scan source.' });
    const now = localParts();
    const tokenHash = crypto.createHash('sha256').update(token, 'utf8').digest('hex');
    try {
      const result = await inTransaction(async (connection) => {
        const [credentials] = await connection.execute(`SELECT q.student_id AS studentId, s.user_id AS userId, s.student_number AS studentNumber,
          u.full_name AS studentName FROM student_qr_codes q JOIN students s ON s.id = q.student_id
          JOIN users u ON u.id = s.user_id AND u.is_active = 1
          WHERE q.token_hash = ? AND q.status = 'active' FOR UPDATE`, [tokenHash]);
        const student = credentials[0];
        if (!student) throw Object.assign(new Error('QR credential is invalid or has been revoked.'), { status: 401 });

        const role = req.session.user.role;
        const [schedules] = await connection.execute(`SELECT cs.id AS scheduleId, cs.day_of_week AS dayOfWeek,
          cs.start_time AS startTime, cs.end_time AS endTime, cs.room, a.teacher_id AS teacherId,
          a.section_id AS sectionId, sec.section_name AS sectionName,
          a.academic_year_id AS academicYearId, sub.subject_name AS subjectName
          FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id AND a.status = 'active'
          JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id AND tu.is_active = 1
          JOIN subjects sub ON sub.id = a.subject_id AND sub.is_active = 1
          JOIN sections sec ON sec.id = a.section_id AND sec.is_active = 1
          JOIN academic_years y ON y.id = a.academic_year_id AND y.status <> 'archived'
          WHERE cs.id = ? AND cs.is_active = 1 ${role === 'teacher' ? 'AND t.user_id = ?' : ''} FOR UPDATE`,
        role === 'teacher' ? [scheduleId, req.session.user.id] : [scheduleId]);
        const schedule = schedules[0];
        if (!schedule) throw Object.assign(new Error('You are not authorized for this class schedule.'), { status: 403 });
        if (schedule.dayOfWeek !== now.day || String(schedule.startTime) > now.time || String(schedule.endTime) < now.time) {
          throw Object.assign(new Error('This class is not within its scheduled attendance time.'), { status: 409 });
        }

        const [enrollments] = await connection.execute(`SELECT id FROM student_enrollments WHERE student_id = ?
          AND section_id = ? AND academic_year_id = ? AND status = 'enrolled' FOR UPDATE`, [student.studentId, schedule.sectionId, schedule.academicYearId]);
        if (!enrollments[0]) throw Object.assign(new Error('Student is not enrolled in this class for the current academic year.'), { status: 403 });

        const [existing] = await connection.execute(`SELECT id FROM attendance_records WHERE student_id = ?
          AND schedule_id = ? AND class_date = ? LIMIT 1 FOR UPDATE`, [student.studentId, scheduleId, now.date]);
        if (existing[0]) throw Object.assign(new Error('Attendance has already been recorded for this class today.'), { status: 409 });

        const start = String(schedule.startTime).slice(0, 8);
        const [hour, minute, second] = start.split(':').map(Number);
        const [[lateRule]] = await connection.execute("SELECT setting_value FROM system_settings WHERE setting_key = 'attendance_late_threshold'");
        const configuredGrace = Number(lateRule?.setting_value);
        const graceMinutes = Number.isInteger(configuredGrace) && configuredGrace >= 0 && configuredGrace <= 180 ? configuredGrace : LATE_GRACE_MINUTES;
        const graceEndSeconds = hour * 3600 + minute * 60 + second + graceMinutes * 60;
        const [currentHour, currentMinute, currentSecond] = now.time.split(':').map(Number);
        const status = currentHour * 3600 + currentMinute * 60 + currentSecond <= graceEndSeconds ? 'present' : 'late';
        const scannedAt = `${now.date} ${now.time}`;
        const [insert] = await connection.execute(`INSERT INTO attendance_records
          (student_id, enrollment_id, schedule_id, academic_year_id, class_date, scanned_at, status, scan_source, scanned_by_user_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [student.studentId, enrollments[0].id, scheduleId, schedule.academicYearId, now.date, scannedAt, status, source, req.session.user.id]);
        await addNotification(connection, { userId: student.userId, title: 'Attendance recorded',
          message: `${schedule.subjectName} · ${schedule.sectionName}: ${status} on ${now.date}.`, type: 'attendance',
          eventKey: `attendance:${insert.insertId}`, relatedType: 'attendance', relatedId: insert.insertId });
        await writeAudit(connection, { userId: req.session.user.id, action: 'attendance.created', recordType: 'attendance', recordId: insert.insertId, details: { status, source }, ipAddress: req.ip });
        return { id: insert.insertId, studentNumber: student.studentNumber, studentName: student.studentName,
          subjectName: schedule.subjectName, sectionName: schedule.sectionName, status, scannedAt, source };
      });
      res.status(201).json({ attendance: result, message: `${result.studentName} marked ${result.status}.` });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.patch('/api/admin/attendance/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
    const recordId = positiveId(req.params.id);
    const status = req.body?.status;
    const reason = req.body?.reason;
    if (!recordId || !['present', 'late'].includes(status) || !['data_entry_error', 'approved_exception', 'duplicate_scan'].includes(reason)) return res.status(400).json({ error: 'Choose a valid attendance status and correction reason.' });
    try {
      const changed = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT status FROM attendance_records WHERE id = ? FOR UPDATE', [recordId]);
        if (!rows[0]) return false;
        if (rows[0].status === status) return true;
        await connection.execute('UPDATE attendance_records SET status = ? WHERE id = ?', [status, recordId]);
        await writeAudit(connection, { userId: req.session.user.id, action: 'attendance.corrected', recordType: 'attendance', recordId, details: { previousStatus: rows[0].status, newStatus: status, reason }, ipAddress: req.ip });
        return true;
      });
      if (!changed) return res.status(404).json({ error: 'Attendance record not found.' });
      res.json({ message: 'Attendance record corrected.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.get('/api/attendance/records', ...scanner, async (req, res, next) => {
    const filters = [];
    const values = [];
    const numericFilters = [['yearId', 'a.academic_year_id'], ['subjectId', 'a.subject_id'], ['sectionId', 'a.section_id'], ['teacherId', 'a.teacher_id'], ['studentId', 'ar.student_id']];
    for (const [queryName, column] of numericFilters) {
      if (req.query[queryName] == null || req.query[queryName] === '') continue;
      const filterId = positiveId(req.query[queryName]);
      if (!filterId) return res.status(400).json({ error: 'Choose valid attendance filters.' });
      filters.push(`${column} = ?`); values.push(filterId);
    }
    if (req.query.date) {
      const dateValue = req.query.date;
      const parsedDate = typeof dateValue === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateValue) ? new Date(`${dateValue}T00:00:00Z`) : null;
      if (!parsedDate || Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== dateValue) return res.status(400).json({ error: 'Choose a valid attendance date.' });
      filters.push('ar.class_date = ?'); values.push(req.query.date);
    }
    if (req.session.user.role === 'teacher') { filters.push('t.user_id = ?'); values.push(req.session.user.id); }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    try {
      const [items] = await pool.execute(`SELECT ar.id, ar.student_id AS studentId, s.student_number AS studentNumber,
        su.full_name AS studentName, ar.enrollment_id AS enrollmentId, ar.schedule_id AS scheduleId,
        ar.academic_year_id AS academicYearId, y.year_name AS yearName, ar.class_date AS classDate,
        ar.scanned_at AS scannedAt, ar.status, ar.scan_source AS scanSource,
        sub.subject_name AS subjectName, sec.section_name AS sectionName,
        t.id AS teacherId, tu.full_name AS teacherName, cs.room
        FROM attendance_records ar JOIN students s ON s.id = ar.student_id JOIN users su ON su.id = s.user_id
        JOIN student_enrollments e ON e.id = ar.enrollment_id
        JOIN class_schedules cs ON cs.id = ar.schedule_id
        JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
        JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id
        JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
        JOIN academic_years y ON y.id = ar.academic_year_id ${where}
        ORDER BY ar.class_date DESC, ar.scanned_at DESC LIMIT 500`, values);
      const summary = items.reduce((totals, row) => { totals[row.status] += 1; return totals; }, { present: 0, late: 0 });
      res.json({ items, summary });
    } catch (error) { next(error); }
  });

  app.get('/api/student/attendance', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const [items] = await pool.execute(`SELECT ar.id, ar.class_date AS classDate, ar.scanned_at AS scannedAt, ar.status,
        ar.scan_source AS scanSource, sub.subject_code AS subjectCode, sub.subject_name AS subjectName,
        sec.section_name AS sectionName, y.year_name AS yearName, cs.room
        FROM students s JOIN attendance_records ar ON ar.student_id = s.id
        JOIN class_schedules cs ON cs.id = ar.schedule_id JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
        JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
        JOIN academic_years y ON y.id = ar.academic_year_id WHERE s.user_id = ?
        ORDER BY ar.class_date DESC, ar.scanned_at DESC LIMIT 300`, [req.session.user.id]);
      res.json({ items });
    } catch (error) { next(error); }
  });
}

module.exports = { registerAttendanceRoutes };
