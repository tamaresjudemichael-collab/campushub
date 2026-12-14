const PERIOD_STATUSES = ['open', 'closed'];
const ANNOUNCEMENT_AUDIENCES = ['all', 'students', 'teachers'];
const ANNOUNCEMENT_STATUSES = ['draft', 'published', 'archived'];
const { addNotification, notifyAnnouncement } = require('../lib/notifications');
const { writeAudit } = require('../lib/audit');

function id(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function fail(error, response, next) {
  if (error.status) return response.status(error.status).json({ error: error.message });
  if (error.code === 'ER_DUP_ENTRY') return response.status(409).json({ error: 'A matching record already exists.' });
  if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_ROW_IS_REFERENCED_2') return response.status(409).json({ error: 'A related academic record is unavailable or in use.' });
  next(error);
}

function registerPhase5Routes(app, pool, requireAuth, requireRole, inTransaction) {
  const admin = [requireAuth, requireRole('admin')];
  const teacher = [requireAuth, requireRole('teacher')];
  const student = [requireAuth, requireRole('student')];

  app.get('/api/admin/grading-periods', ...admin, async (_req, res, next) => {
    try {
      const [items] = await pool.execute(`SELECT p.id, p.academic_year_id AS academicYearId, y.year_name AS yearName,
        p.period_code AS periodCode, p.period_name AS periodName, p.sequence_no AS sequenceNo,
        p.start_date AS startDate, p.end_date AS endDate, p.status FROM grading_periods p
        JOIN academic_years y ON y.id = p.academic_year_id ORDER BY y.start_date DESC, p.sequence_no`);
      res.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/grading-periods', ...admin, async (req, res, next) => {
    const yearId = id(req.body?.academicYearId);
    const code = typeof req.body?.periodCode === 'string' ? req.body.periodCode.trim().toUpperCase() : '';
    const name = typeof req.body?.periodName === 'string' ? req.body.periodName.trim() : '';
    const sequence = Number(req.body?.sequenceNo);
    const startDate = req.body?.startDate;
    const endDate = req.body?.endDate;
    if (!yearId || !/^[A-Z0-9_-]{1,32}$/.test(code) || name.length < 2 || name.length > 80 || !Number.isInteger(sequence) || sequence < 1 || sequence > 12 || !date(startDate) || !date(endDate) || endDate < startDate) {
      return res.status(400).json({ error: 'Enter a valid period name, code, order, academic year, and date range.' });
    }
    try {
      const [year] = await pool.execute("SELECT id FROM academic_years WHERE id = ? AND status <> 'archived'", [yearId]);
      if (!year[0]) return res.status(400).json({ error: 'Choose an existing, non-archived academic year.' });
      const [result] = await pool.execute(`INSERT INTO grading_periods
        (academic_year_id, period_code, period_name, sequence_no, start_date, end_date)
        VALUES (?, ?, ?, ?, ?, ?)`, [yearId, code, name, sequence, startDate, endDate]);
      res.status(201).json({ id: result.insertId, message: 'Grading period added.' });
    } catch (error) { fail(error, res, next); }
  });

  app.put('/api/admin/grading-periods/:id', ...admin, async (req, res, next) => {
    const periodId = id(req.params.id);
    const yearId = id(req.body?.academicYearId);
    const code = typeof req.body?.periodCode === 'string' ? req.body.periodCode.trim().toUpperCase() : '';
    const name = typeof req.body?.periodName === 'string' ? req.body.periodName.trim() : '';
    const sequence = Number(req.body?.sequenceNo);
    const startDate = req.body?.startDate;
    const endDate = req.body?.endDate;
    if (!periodId || !yearId || !/^[A-Z0-9_-]{1,32}$/.test(code) || name.length < 2 || name.length > 80 || !Number.isInteger(sequence) || sequence < 1 || sequence > 12 || !date(startDate) || !date(endDate) || endDate < startDate) return res.status(400).json({ error: 'Enter valid grading period details.' });
    try {
      const [result] = await pool.execute(`UPDATE grading_periods SET academic_year_id = ?, period_code = ?, period_name = ?,
        sequence_no = ?, start_date = ?, end_date = ? WHERE id = ?`, [yearId, code, name, sequence, startDate, endDate, periodId]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Grading period not found.' });
      res.json({ message: 'Grading period updated.' });
    } catch (error) { fail(error, res, next); }
  });

  app.patch('/api/admin/grading-periods/:id/status', ...admin, async (req, res, next) => {
    const periodId = id(req.params.id);
    if (!periodId || !PERIOD_STATUSES.includes(req.body?.status)) return res.status(400).json({ error: 'Choose open or closed.' });
    try {
      const [result] = await pool.execute('UPDATE grading_periods SET status = ? WHERE id = ?', [req.body.status, periodId]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Grading period not found.' });
      res.json({ message: `Grading period ${req.body.status}.` });
    } catch (error) { next(error); }
  });

  app.get('/api/teacher/gradebook/options', ...teacher, async (req, res, next) => {
    try {
      const [assignments] = await pool.execute(`SELECT a.id AS assignmentId, a.academic_year_id AS academicYearId,
        y.year_name AS yearName, a.section_id AS sectionId, sec.section_name AS sectionName,
        a.subject_id AS subjectId, sub.subject_code AS subjectCode, sub.subject_name AS subjectName
        FROM teachers t JOIN teacher_subject_assignments a ON a.teacher_id = t.id AND a.status = 'active'
        JOIN academic_years y ON y.id = a.academic_year_id
        JOIN sections sec ON sec.id = a.section_id JOIN subjects sub ON sub.id = a.subject_id
        WHERE t.user_id = ? ORDER BY y.start_date DESC, sec.section_name, sub.subject_name`, [req.session.user.id]);
      const [periods] = await pool.execute(`SELECT p.id, p.academic_year_id AS academicYearId,
        p.period_name AS periodName, p.status FROM grading_periods p JOIN teacher_subject_assignments a
        ON a.academic_year_id = p.academic_year_id AND a.status = 'active'
        JOIN teachers t ON t.id = a.teacher_id WHERE t.user_id = ? GROUP BY p.id ORDER BY p.sequence_no`, [req.session.user.id]);
      res.json({ assignments, periods });
    } catch (error) { next(error); }
  });

  app.get('/api/teacher/gradebook', ...teacher, async (req, res, next) => {
    const assignmentId = id(req.query.assignmentId);
    const periodId = id(req.query.periodId);
    if (!assignmentId || !periodId) return res.status(400).json({ error: 'Choose an assigned class and grading period.' });
    try {
      const [rows] = await pool.execute(`SELECT e.id AS enrollmentId, s.id AS studentId, s.student_number AS studentNumber,
        u.full_name AS studentName, g.id AS gradeId, g.grade_value AS gradeValue, g.remarks, g.status
        FROM teachers t JOIN teacher_subject_assignments a ON a.teacher_id = t.id AND a.status = 'active'
        JOIN student_enrollments e ON e.section_id = a.section_id AND e.academic_year_id = a.academic_year_id AND e.status = 'enrolled'
        JOIN students s ON s.id = e.student_id JOIN users u ON u.id = s.user_id AND u.is_active = 1
        JOIN grading_periods p ON p.id = ? AND p.academic_year_id = a.academic_year_id
        LEFT JOIN student_grades g ON g.enrollment_id = e.id AND g.subject_id = a.subject_id AND g.grading_period_id = p.id AND g.teacher_assignment_id = a.id
        WHERE t.user_id = ? AND a.id = ? ORDER BY u.full_name`, [periodId, req.session.user.id, assignmentId]);
      if (!rows.length) {
        const [valid] = await pool.execute(`SELECT a.id FROM teachers t JOIN teacher_subject_assignments a ON a.teacher_id = t.id
          JOIN grading_periods p ON p.id = ? AND p.academic_year_id = a.academic_year_id
          WHERE t.user_id = ? AND a.id = ? AND a.status = 'active'`, [periodId, req.session.user.id, assignmentId]);
        if (!valid[0]) return res.status(403).json({ error: 'That class or grading period is not assigned to you.' });
      }
      res.json({ items: rows });
    } catch (error) { next(error); }
  });

  app.put('/api/teacher/grades', ...teacher, async (req, res, next) => {
    const enrollmentId = id(req.body?.enrollmentId);
    const assignmentId = id(req.body?.assignmentId);
    const periodId = id(req.body?.periodId);
    const grade = Number(req.body?.gradeValue);
    const remarks = typeof req.body?.remarks === 'string' ? req.body.remarks.trim() : '';
    if (!enrollmentId || !assignmentId || !periodId || !Number.isFinite(grade) || grade < 0 || grade > 100 || Math.round(grade * 100) !== grade * 100 || remarks.length > 500) return res.status(400).json({ error: 'Enter a grade from 0 to 100 and remarks up to 500 characters.' });
    try {
      const result = await inTransaction(async (connection) => {
        const [eligible] = await connection.execute(`SELECT e.id, e.student_id, e.academic_year_id, a.subject_id, p.id AS period_id, p.status AS period_status
          FROM teachers t JOIN teacher_subject_assignments a ON a.teacher_id = t.id AND a.status = 'active'
          JOIN student_enrollments e ON e.section_id = a.section_id AND e.academic_year_id = a.academic_year_id AND e.status = 'enrolled'
          JOIN grading_periods p ON p.id = ? AND p.academic_year_id = a.academic_year_id
          WHERE t.user_id = ? AND a.id = ? AND e.id = ? FOR UPDATE`, [periodId, req.session.user.id, assignmentId, enrollmentId]);
        const row = eligible[0];
        if (!row) throw Object.assign(new Error('You can only enter grades for students in your assigned classes.'), { status: 403 });
        if (row.period_status !== 'open') throw Object.assign(new Error('This grading period is closed.'), { status: 409 });
        const [existing] = await connection.execute(`SELECT id, status FROM student_grades WHERE student_id = ? AND subject_id = ? AND academic_year_id = ? AND grading_period_id = ? FOR UPDATE`, [row.student_id, row.subject_id, row.academic_year_id, periodId]);
        if (existing[0] && existing[0].status !== 'draft') throw Object.assign(new Error('Only draft grades can be edited.'), { status: 409 });
        if (existing[0]) {
          await connection.execute('UPDATE student_grades SET grade_value = ?, remarks = ? WHERE id = ?', [grade, remarks || null, existing[0].id]);
          await writeAudit(connection, { userId: req.session.user.id, action: 'grade.draft_updated', recordType: 'grade', recordId: existing[0].id, details: { status: 'draft' }, ipAddress: req.ip });
          return existing[0].id;
        }
        const [insert] = await connection.execute(`INSERT INTO student_grades
          (enrollment_id, student_id, subject_id, teacher_assignment_id, academic_year_id, grading_period_id, grade_value, remarks)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [row.id, row.student_id, row.subject_id, assignmentId, row.academic_year_id, periodId, grade, remarks || null]);
        await writeAudit(connection, { userId: req.session.user.id, action: 'grade.created', recordType: 'grade', recordId: insert.insertId, details: { status: 'draft' }, ipAddress: req.ip });
        return insert.insertId;
      });
      res.json({ id: result, message: 'Draft grade saved.' });
    } catch (error) { fail(error, res, next); }
  });

  async function changeGradeStatus(req, res, next, status) {
    const gradeId = id(req.params.id);
    if (!gradeId) return res.status(400).json({ error: 'Choose a valid grade.' });
    try {
      await inTransaction(async (connection) => {
        const expectedStatus = status === 'submitted' ? 'draft' : 'submitted';
        const [grades] = await connection.execute(`SELECT g.id, g.student_id AS studentId, s.user_id AS userId,
          sub.subject_name AS subjectName, p.period_name AS periodName, y.year_name AS yearName
          FROM student_grades g JOIN teacher_subject_assignments a ON a.id = g.teacher_assignment_id
          JOIN teachers t ON t.id = a.teacher_id JOIN students s ON s.id = g.student_id
          JOIN users u ON u.id = s.user_id AND u.is_active = 1 JOIN subjects sub ON sub.id = g.subject_id
          JOIN academic_years y ON y.id = g.academic_year_id JOIN grading_periods p ON p.id = g.grading_period_id
          WHERE g.id = ? AND t.user_id = ? AND a.status = 'active' AND p.status = 'open' AND g.status = ? FOR UPDATE`,
        [gradeId, req.session.user.id, expectedStatus]);
        const grade = grades[0];
        if (!grade) throw Object.assign(new Error('Grade not found, already changed, or its grading period is closed.'), { status: 409 });
        await connection.execute(`UPDATE student_grades SET status = ?,
          submitted_at = IF(? = 'submitted', CURRENT_TIMESTAMP, submitted_at),
          finalized_at = IF(? = 'finalized', CURRENT_TIMESTAMP, finalized_at) WHERE id = ?`, [status, status, status, gradeId]);
        await addNotification(connection, { userId: grade.userId, title: status === 'finalized' ? 'Grade finalized' : 'Grade submitted',
          message: `${grade.subjectName} · ${grade.periodName} (${grade.yearName}).`, type: 'grade',
          eventKey: `grade:${gradeId}:${status}`, relatedType: 'grade', relatedId: gradeId });
        await writeAudit(connection, { userId: req.session.user.id, action: `grade.${status}`, recordType: 'grade', recordId: gradeId, details: { status }, ipAddress: req.ip });
      });
      res.json({ message: `Grade ${status}.` });
    } catch (error) { next(error); }
  }

  app.post('/api/teacher/grades/:id/submit', ...teacher, (req, res, next) => changeGradeStatus(req, res, next, 'submitted'));
  app.post('/api/teacher/grades/:id/finalize', ...teacher, (req, res, next) => changeGradeStatus(req, res, next, 'finalized'));

  app.get('/api/student/grades', ...student, async (req, res, next) => {
    try {
      const [items] = await pool.execute(`SELECT g.id, sub.subject_code AS subjectCode, sub.subject_name AS subjectName,
        y.year_name AS yearName, p.period_name AS periodName, IF(g.status = 'draft', NULL, g.grade_value) AS gradeValue, g.remarks, g.status,
        g.submitted_at AS submittedAt, g.finalized_at AS finalizedAt
        FROM students s JOIN student_grades g ON g.student_id = s.id
        JOIN subjects sub ON sub.id = g.subject_id JOIN academic_years y ON y.id = g.academic_year_id
        JOIN grading_periods p ON p.id = g.grading_period_id WHERE s.user_id = ?
        ORDER BY y.start_date DESC, p.sequence_no, sub.subject_name`, [req.session.user.id]);
      res.json({ items });
    } catch (error) { next(error); }
  });

  app.get('/api/admin/announcements', ...admin, async (_req, res, next) => {
    try {
      const [items] = await pool.execute(`SELECT a.id, a.title, a.content, a.audience, a.status, a.publish_at AS publishAt,
        u.full_name AS author FROM announcements a JOIN users u ON u.id = a.author_user_id
        ORDER BY a.publish_at DESC, a.created_at DESC`);
      res.json({ items });
    } catch (error) { next(error); }
  });

  function announcementInput(body = {}) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const content = typeof body.content === 'string' ? body.content.trim() : '';
    const audience = body.audience;
    const status = body.status;
    const publishAt = typeof body.publishAt === 'string' ? body.publishAt : '';
    const parsed = new Date(publishAt);
    if (title.length < 2 || title.length > 160 || content.length < 2 || content.length > 10000 || !ANNOUNCEMENT_AUDIENCES.includes(audience) || !ANNOUNCEMENT_STATUSES.includes(status) || Number.isNaN(parsed.valueOf()) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(publishAt)) return null;
    return { title, content, audience, status, publishAt: publishAt.replace('T', ' ') + ':00' };
  }

  app.post('/api/admin/announcements', ...admin, async (req, res, next) => {
    const data = announcementInput(req.body);
    if (!data) return res.status(400).json({ error: 'Enter a title, content, audience, status, and valid publication date.' });
    try {
      const [result] = await pool.execute(`INSERT INTO announcements (title, content, audience, status, publish_at, author_user_id)
        VALUES (?, ?, ?, ?, ?, ?)`, [data.title, data.content, data.audience, data.status, data.publishAt, req.session.user.id]);
      await writeAudit(pool, { userId: req.session.user.id, action: 'announcement.created', recordType: 'announcement', recordId: result.insertId, details: { audience: data.audience, status: data.status }, ipAddress: req.ip });
      await notifyAnnouncement(pool, result.insertId);
      res.status(201).json({ id: result.insertId, message: 'Announcement created.' });
    } catch (error) { next(error); }
  });

  app.put('/api/admin/announcements/:id', ...admin, async (req, res, next) => {
    const announcementId = id(req.params.id);
    const data = announcementInput(req.body);
    if (!announcementId || !data) return res.status(400).json({ error: 'Enter valid announcement details.' });
    try {
      const [result] = await pool.execute(`UPDATE announcements SET title = ?, content = ?, audience = ?, status = ?, publish_at = ? WHERE id = ?`,
        [data.title, data.content, data.audience, data.status, data.publishAt, announcementId]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Announcement not found.' });
      await writeAudit(pool, { userId: req.session.user.id, action: 'announcement.updated', recordType: 'announcement', recordId: announcementId, details: { audience: data.audience, status: data.status }, ipAddress: req.ip });
      await notifyAnnouncement(pool, announcementId);
      res.json({ message: 'Announcement updated.' });
    } catch (error) { next(error); }
  });

  app.patch('/api/admin/announcements/:id/status', ...admin, async (req, res, next) => {
    const announcementId = id(req.params.id);
    if (!announcementId || !ANNOUNCEMENT_STATUSES.includes(req.body?.status)) return res.status(400).json({ error: 'Choose draft, published, or archived.' });
    try {
      const [result] = await pool.execute('UPDATE announcements SET status = ? WHERE id = ?', [req.body.status, announcementId]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Announcement not found.' });
      await writeAudit(pool, { userId: req.session.user.id, action: `announcement.${req.body.status}`, recordType: 'announcement', recordId: announcementId, details: { status: req.body.status }, ipAddress: req.ip });
      await notifyAnnouncement(pool, announcementId);
      res.json({ message: `Announcement ${req.body.status}.` });
    } catch (error) { next(error); }
  });

  for (const role of ['student', 'teacher']) {
    app.get(`/api/${role}/announcements`, requireAuth, requireRole(role), async (_req, res, next) => {
      try {
        const [items] = await pool.execute(`SELECT id, title, content, audience, publish_at AS publishAt FROM announcements
          WHERE status = 'published' AND publish_at <= CURRENT_TIMESTAMP AND audience IN ('all', ?)
          ORDER BY publish_at DESC LIMIT 20`, [role === 'student' ? 'students' : 'teachers']);
        res.json({ items });
      } catch (error) { next(error); }
    });
  }
}

module.exports = { registerPhase5Routes };
