const { notifyEnrollment, notifySchedule } = require('../lib/notifications');
const { writeAudit } = require('../lib/audit');

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const YEAR_STATUSES = ['active', 'inactive', 'archived'];
const ENROLLMENT_STATUSES = ['enrolled', 'withdrawn', 'completed'];

function positiveId(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function sendError(error, response, next, message = 'Could not save this academic record.') {
  if (error.status) return response.status(error.status).json({ error: error.message });
  if (error.code === 'ER_DUP_ENTRY') return response.status(409).json({ error: 'A matching academic record already exists.' });
  if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_ROW_IS_REFERENCED_2') {
    return response.status(409).json({ error: 'This record is in use or one of its related records is no longer available.' });
  }
  if (error.code === 'ER_CHECK_CONSTRAINT_VIOLATED') return response.status(400).json({ error: 'One or more values are outside the allowed range.' });
  if (error.code === 'ER_DATA_OUT_OF_RANGE' || error.code === 'ER_TRUNCATED_WRONG_VALUE') return response.status(400).json({ error: 'Enter valid dates, times, and numeric values.' });
  next(Object.assign(error, { message: `${message} ${error.message}` }));
}

function text(value, max, required = true) {
  if (typeof value !== 'string') return null;
  const result = value.trim();
  if ((!result && required) || result.length > max) return null;
  return result || null;
}

function yearInput(body = {}) {
  const yearName = text(body.yearName, 30);
  const startDate = body.startDate;
  const endDate = body.endDate;
  if (!yearName || yearName.length < 4 || !validDate(startDate) || !validDate(endDate) || endDate <= startDate) return null;
  return { yearName, startDate, endDate };
}

function subjectInput(body = {}) {
  const subjectCode = typeof body.subjectCode === 'string' ? body.subjectCode.trim().toUpperCase() : '';
  const subjectName = text(body.subjectName, 120);
  const description = text(body.description ?? '', 500, false);
  const units = Number(body.units);
  if (!/^[A-Z0-9_-]{2,32}$/.test(subjectCode) || !subjectName || subjectName.length < 2 || !Number.isFinite(units) || units <= 0 || units > 99 || Math.round(units * 10) !== units * 10) return null;
  return { subjectCode, subjectName, description, units };
}

function sectionInput(body = {}) {
  const academicYearId = positiveId(body.academicYearId);
  const sectionName = text(body.sectionName, 100);
  if (!academicYearId || !sectionName || sectionName.length < 2) return null;
  return { academicYearId, sectionName };
}

function enrollmentInput(body = {}) {
  const studentId = positiveId(body.studentId);
  const sectionId = positiveId(body.sectionId);
  const academicYearId = positiveId(body.academicYearId);
  const status = body.status ?? 'enrolled';
  if (!studentId || !sectionId || !academicYearId || !ENROLLMENT_STATUSES.includes(status)) return null;
  return { studentId, sectionId, academicYearId, status };
}

function assignmentInput(body = {}) {
  const teacherId = positiveId(body.teacherId);
  const subjectId = positiveId(body.subjectId);
  const sectionId = positiveId(body.sectionId);
  const academicYearId = positiveId(body.academicYearId);
  const status = body.status ?? 'active';
  if (!teacherId || !subjectId || !sectionId || !academicYearId || !['active', 'inactive'].includes(status)) return null;
  return { teacherId, subjectId, sectionId, academicYearId, status };
}

function scheduleInput(body = {}) {
  const assignmentId = positiveId(body.assignmentId);
  const dayOfWeek = body.dayOfWeek;
  const startTime = typeof body.startTime === 'string' ? body.startTime : '';
  const endTime = typeof body.endTime === 'string' ? body.endTime : '';
  const room = text(body.room, 80);
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;
  if (!assignmentId || !DAYS.includes(dayOfWeek) || !timePattern.test(startTime) || !timePattern.test(endTime) || endTime <= startTime || !room) return null;
  return {
    assignmentId,
    dayOfWeek,
    startTime: startTime.length === 5 ? `${startTime}:00` : startTime,
    endTime: endTime.length === 5 ? `${endTime}:00` : endTime,
    room
  };
}

function registerAcademicRoutes(app, pool, requireAuth, requireRole, inTransaction) {
  const admin = [requireAuth, requireRole('admin')];

  app.get('/api/admin/academic-years', ...admin, async (_request, response, next) => {
    try {
      const [items] = await pool.execute('SELECT id, year_name AS yearName, start_date AS startDate, end_date AS endDate, status FROM academic_years ORDER BY start_date DESC');
      response.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/academic-years', ...admin, async (request, response, next) => {
    const data = yearInput(request.body);
    if (!data) return response.status(400).json({ error: 'Enter a year name and a valid start/end date range.' });
    try {
      const [result] = await pool.execute('INSERT INTO academic_years (year_name, start_date, end_date) VALUES (?, ?, ?)', [data.yearName, data.startDate, data.endDate]);
      response.status(201).json({ id: result.insertId, message: 'Academic year added.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.put('/api/admin/academic-years/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = yearInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Enter a valid year name and date range.' });
    try {
      const [result] = await pool.execute('UPDATE academic_years SET year_name = ?, start_date = ?, end_date = ? WHERE id = ?', [data.yearName, data.startDate, data.endDate, id]);
      if (!result.affectedRows) return response.status(404).json({ error: 'Academic year not found.' });
      response.json({ message: 'Academic year updated.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.patch('/api/admin/academic-years/:id/status', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const status = request.body?.status;
    if (!id || !YEAR_STATUSES.includes(status)) return response.status(400).json({ error: 'Choose active, inactive, or archived.' });
    try {
      const found = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT id, status FROM academic_years WHERE id = ? FOR UPDATE', [id]);
        if (!rows[0]) return false;
        if (status === 'archived' && rows[0].status === 'active') throw Object.assign(new Error('Set this academic year to inactive before archiving it.'), { status: 400 });
        if (status === 'active') {
          await connection.query('SELECT id FROM academic_years ORDER BY id FOR UPDATE');
          await connection.execute("UPDATE academic_years SET status = 'inactive' WHERE status = 'active' AND id <> ?", [id]);
        }
        await connection.execute('UPDATE academic_years SET status = ? WHERE id = ?', [status, id]);
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Academic year not found.' });
      response.json({ message: `Academic year set to ${status}.` });
    } catch (error) { sendError(error, response, next); }
  });

  app.get('/api/admin/subjects', ...admin, async (_request, response, next) => {
    try {
      const [items] = await pool.execute('SELECT id, subject_code AS subjectCode, subject_name AS subjectName, description, units, is_active AS isActive FROM subjects ORDER BY subject_name');
      response.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/subjects', ...admin, async (request, response, next) => {
    const data = subjectInput(request.body);
    if (!data) return response.status(400).json({ error: 'Enter a subject code, name, and units greater than 0.' });
    try {
      const [result] = await pool.execute('INSERT INTO subjects (subject_code, subject_name, description, units) VALUES (?, ?, ?, ?)', [data.subjectCode, data.subjectName, data.description, data.units]);
      response.status(201).json({ id: result.insertId, message: 'Subject added.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.put('/api/admin/subjects/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = subjectInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Enter a valid subject code, name, and units.' });
    try {
      const [result] = await pool.execute('UPDATE subjects SET subject_code = ?, subject_name = ?, description = ?, units = ? WHERE id = ?', [data.subjectCode, data.subjectName, data.description, data.units, id]);
      if (!result.affectedRows) return response.status(404).json({ error: 'Subject not found.' });
      response.json({ message: 'Subject updated.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.patch('/api/admin/subjects/:id/status', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    if (!id || typeof request.body?.isActive !== 'boolean') return response.status(400).json({ error: 'Choose an active status.' });
    try {
      const [result] = await pool.execute('UPDATE subjects SET is_active = ? WHERE id = ?', [request.body.isActive, id]);
      if (!result.affectedRows) return response.status(404).json({ error: 'Subject not found.' });
      response.json({ message: 'Subject status updated.' });
    } catch (error) { next(error); }
  });

  app.get('/api/admin/sections', ...admin, async (request, response, next) => {
    const yearId = request.query.yearId == null ? null : positiveId(request.query.yearId);
    if (request.query.yearId != null && !yearId) return response.status(400).json({ error: 'Choose a valid academic year.' });
    try {
      const [items] = await pool.execute(
        `SELECT s.id, s.section_name AS sectionName, s.academic_year_id AS academicYearId, y.year_name AS yearName, s.is_active AS isActive
         FROM sections s JOIN academic_years y ON y.id = s.academic_year_id
         ${yearId ? 'WHERE s.academic_year_id = ?' : ''} ORDER BY y.start_date DESC, s.section_name`,
        yearId ? [yearId] : []
      );
      response.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/sections', ...admin, async (request, response, next) => {
    const data = sectionInput(request.body);
    if (!data) return response.status(400).json({ error: 'Enter a section name and academic year.' });
    try {
      const [years] = await pool.execute("SELECT id FROM academic_years WHERE id = ? AND status <> 'archived'", [data.academicYearId]);
      if (!years[0]) return response.status(400).json({ error: 'Choose an existing, non-archived academic year.' });
      const [result] = await pool.execute('INSERT INTO sections (academic_year_id, section_name) VALUES (?, ?)', [data.academicYearId, data.sectionName]);
      response.status(201).json({ id: result.insertId, message: 'Section added.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.put('/api/admin/sections/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = sectionInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Enter a valid section name and academic year.' });
    try {
      const [years] = await pool.execute("SELECT id FROM academic_years WHERE id = ? AND status <> 'archived'", [data.academicYearId]);
      if (!years[0]) return response.status(400).json({ error: 'Choose an existing, non-archived academic year.' });
      const [result] = await pool.execute('UPDATE sections SET academic_year_id = ?, section_name = ? WHERE id = ?', [data.academicYearId, data.sectionName, id]);
      if (!result.affectedRows) return response.status(404).json({ error: 'Section not found.' });
      response.json({ message: 'Section updated.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.patch('/api/admin/sections/:id/status', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    if (!id || typeof request.body?.isActive !== 'boolean') return response.status(400).json({ error: 'Choose an active status.' });
    try {
      const [result] = await pool.execute('UPDATE sections SET is_active = ? WHERE id = ?', [request.body.isActive, id]);
      if (!result.affectedRows) return response.status(404).json({ error: 'Section not found.' });
      response.json({ message: 'Section status updated.' });
    } catch (error) { next(error); }
  });

  app.get('/api/admin/enrollments', ...admin, async (request, response, next) => {
    const yearId = request.query.yearId == null ? null : positiveId(request.query.yearId);
    const sectionId = request.query.sectionId == null ? null : positiveId(request.query.sectionId);
    if ((request.query.yearId != null && !yearId) || (request.query.sectionId != null && !sectionId)) return response.status(400).json({ error: 'Choose valid enrollment filters.' });
    const filters = [];
    const params = [];
    if (yearId) { filters.push('e.academic_year_id = ?'); params.push(yearId); }
    if (sectionId) { filters.push('e.section_id = ?'); params.push(sectionId); }
    try {
      const [items] = await pool.execute(
        `SELECT e.id, e.student_id AS studentId, e.section_id AS sectionId, e.academic_year_id AS academicYearId,
                e.status, s.student_number AS studentNumber, u.full_name AS studentName,
                sec.section_name AS sectionName, y.year_name AS yearName
         FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN users u ON u.id = s.user_id
         JOIN sections sec ON sec.id = e.section_id JOIN academic_years y ON y.id = e.academic_year_id
         ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
         ORDER BY y.start_date DESC, sec.section_name, u.full_name`, params
      );
      response.json({ items });
    } catch (error) { next(error); }
  });

  app.post('/api/admin/enrollments', ...admin, async (request, response, next) => {
    const data = enrollmentInput(request.body);
    if (!data) return response.status(400).json({ error: 'Choose a student, section, year, and valid enrollment status.' });
    try {
      const id = await inTransaction(async (connection) => {
        const [student] = await connection.execute('SELECT s.id FROM students s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.is_active = 1 FOR UPDATE', [data.studentId]);
        if (!student[0]) throw Object.assign(new Error('Choose an active existing student.'), { status: 400 });
        const [section] = await connection.execute("SELECT s.id FROM sections s JOIN academic_years y ON y.id = s.academic_year_id WHERE s.id = ? AND s.academic_year_id = ? AND s.is_active = 1 AND y.status <> 'archived' FOR UPDATE", [data.sectionId, data.academicYearId]);
        if (!section[0]) throw Object.assign(new Error('Choose an active section from the selected, non-archived academic year.'), { status: 400 });
        const [result] = await connection.execute('INSERT INTO student_enrollments (student_id, section_id, academic_year_id, status) VALUES (?, ?, ?, ?)', [data.studentId, data.sectionId, data.academicYearId, data.status]);
        await notifyEnrollment(connection, { id: result.insertId, sectionId: data.sectionId, academicYearId: data.academicYearId, status: data.status });
        await writeAudit(connection, { userId: request.session.user.id, action: 'enrollment.created', recordType: 'enrollment', recordId: result.insertId, details: { sectionId: data.sectionId, academicYearId: data.academicYearId, status: data.status }, ipAddress: request.ip });
        return result.insertId;
      });
      response.status(201).json({ id, message: 'Student enrolled.' });
    } catch (error) { sendError(error, response, next, 'Could not enroll student.'); }
  });

  app.put('/api/admin/enrollments/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = enrollmentInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Choose a student, section, year, and valid enrollment status.' });
    try {
      const found = await inTransaction(async (connection) => {
        const [existing] = await connection.execute('SELECT id, student_id AS studentId, section_id AS sectionId, academic_year_id AS academicYearId, status FROM student_enrollments WHERE id = ? FOR UPDATE', [id]);
        if (!existing[0]) return false;
        const [student] = await connection.execute('SELECT s.id FROM students s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.is_active = 1 FOR UPDATE', [data.studentId]);
        const [section] = await connection.execute("SELECT s.id FROM sections s JOIN academic_years y ON y.id = s.academic_year_id WHERE s.id = ? AND s.academic_year_id = ? AND s.is_active = 1 AND y.status <> 'archived' FOR UPDATE", [data.sectionId, data.academicYearId]);
        if (!student[0] || !section[0]) throw Object.assign(new Error('Choose an active student and a matching section/year.'), { status: 400 });
        await connection.execute('UPDATE student_enrollments SET student_id = ?, section_id = ?, academic_year_id = ?, status = ? WHERE id = ?', [data.studentId, data.sectionId, data.academicYearId, data.status, id]);
        const changed = existing[0].studentId !== data.studentId || existing[0].sectionId !== data.sectionId || existing[0].academicYearId !== data.academicYearId || existing[0].status !== data.status;
        if (changed) {
          await notifyEnrollment(connection, { id, sectionId: data.sectionId, academicYearId: data.academicYearId, status: data.status }, `enrollment:${id}:updated:${Date.now()}`);
          await writeAudit(connection, { userId: request.session.user.id, action: 'enrollment.updated', recordType: 'enrollment', recordId: id, details: { sectionId: data.sectionId, academicYearId: data.academicYearId, status: data.status }, ipAddress: request.ip });
        }
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Enrollment not found.' });
      response.json({ message: 'Enrollment updated.' });
    } catch (error) { sendError(error, response, next, 'Could not update enrollment.'); }
  });

  app.get('/api/admin/teacher-assignments', ...admin, async (_request, response, next) => {
    try {
      const [items] = await pool.execute(
        `SELECT a.id, a.teacher_id AS teacherId, a.subject_id AS subjectId, a.section_id AS sectionId,
                a.academic_year_id AS academicYearId, a.status, t.employee_number AS employeeNumber,
                tu.full_name AS teacherName, sub.subject_code AS subjectCode, sub.subject_name AS subjectName,
                sec.section_name AS sectionName, y.year_name AS yearName
         FROM teacher_subject_assignments a JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id
         JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
         JOIN academic_years y ON y.id = a.academic_year_id ORDER BY y.start_date DESC, sec.section_name, sub.subject_code`
      );
      response.json({ items });
    } catch (error) { next(error); }
  });

  async function validateAssignment(connection, data) {
    const [rows] = await connection.execute(
      `SELECT t.id FROM teachers t JOIN users u ON u.id = t.user_id
       JOIN subjects sub ON sub.id = ? AND sub.is_active = 1
       JOIN sections sec ON sec.id = ? AND sec.academic_year_id = ? AND sec.is_active = 1
       JOIN academic_years y ON y.id = ? AND y.status <> 'archived'
       WHERE t.id = ? AND u.is_active = 1 FOR UPDATE`,
      [data.subjectId, data.sectionId, data.academicYearId, data.academicYearId, data.teacherId]
    );
    if (!rows[0]) throw Object.assign(new Error('Choose an active teacher, subject, section, and non-archived matching academic year.'), { status: 400 });
  }

  app.post('/api/admin/teacher-assignments', ...admin, async (request, response, next) => {
    const data = assignmentInput(request.body);
    if (!data) return response.status(400).json({ error: 'Choose a teacher, subject, section, and academic year.' });
    try {
      const id = await inTransaction(async (connection) => {
        await validateAssignment(connection, data);
        const [result] = await connection.execute('INSERT INTO teacher_subject_assignments (teacher_id, subject_id, section_id, academic_year_id, status) VALUES (?, ?, ?, ?, ?)', [data.teacherId, data.subjectId, data.sectionId, data.academicYearId, data.status]);
        await writeAudit(connection, { userId: request.session.user.id, action: 'teacher_assignment.created', recordType: 'teacher_assignment', recordId: result.insertId, details: { teacherId: data.teacherId, subjectId: data.subjectId, sectionId: data.sectionId, academicYearId: data.academicYearId }, ipAddress: request.ip });
        return result.insertId;
      });
      response.status(201).json({ id, message: 'Teacher assigned to subject and section.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.put('/api/admin/teacher-assignments/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = assignmentInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Choose a teacher, subject, section, academic year, and status.' });
    try {
      const found = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT id, teacher_id AS teacherId, subject_id AS subjectId, section_id AS sectionId, academic_year_id AS academicYearId FROM teacher_subject_assignments WHERE id = ? FOR UPDATE', [id]);
        if (!rows[0]) return false;
        const old = rows[0];
        await validateAssignment(connection, data);
        await connection.execute('UPDATE teacher_subject_assignments SET teacher_id = ?, subject_id = ?, section_id = ?, academic_year_id = ?, status = ? WHERE id = ?', [data.teacherId, data.subjectId, data.sectionId, data.academicYearId, data.status, id]);
        await writeAudit(connection, { userId: request.session.user.id, action: 'teacher_assignment.updated', recordType: 'teacher_assignment', recordId: id, details: { teacherChanged: old.teacherId !== data.teacherId, subjectChanged: old.subjectId !== data.subjectId, sectionChanged: old.sectionId !== data.sectionId, academicYearChanged: old.academicYearId !== data.academicYearId }, ipAddress: request.ip });
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Assignment not found.' });
      response.json({ message: 'Teacher assignment updated.' });
    } catch (error) { sendError(error, response, next); }
  });

  app.patch('/api/admin/teacher-assignments/:id/status', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const status = request.body?.status;
    if (!id || !['active', 'inactive'].includes(status)) return response.status(400).json({ error: 'Choose active or inactive.' });
    try {
      const result = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT id FROM teacher_subject_assignments WHERE id = ? FOR UPDATE', [id]);
        if (!rows[0]) return false;
        if (status === 'inactive') {
          const [schedules] = await connection.execute('SELECT id FROM class_schedules WHERE assignment_id = ? AND is_active = 1 LIMIT 1', [id]);
          if (schedules[0]) throw Object.assign(new Error('Deactivate this assignment’s schedules first.'), { status: 409 });
        }
        await connection.execute('UPDATE teacher_subject_assignments SET status = ? WHERE id = ?', [status, id]);
        await writeAudit(connection, { userId: request.session.user.id, action: `teacher_assignment.${status}`, recordType: 'teacher_assignment', recordId: id, details: { status }, ipAddress: request.ip });
        return true;
      });
      if (!result) return response.status(404).json({ error: 'Assignment not found.' });
      response.json({ message: `Assignment set to ${status}.` });
    } catch (error) { sendError(error, response, next); }
  });

  app.get('/api/admin/schedules', ...admin, async (request, response, next) => {
    const yearId = request.query.yearId == null ? null : positiveId(request.query.yearId);
    const teacherId = request.query.teacherId == null ? null : positiveId(request.query.teacherId);
    const sectionId = request.query.sectionId == null ? null : positiveId(request.query.sectionId);
    if ((request.query.yearId != null && !yearId) || (request.query.teacherId != null && !teacherId) || (request.query.sectionId != null && !sectionId)) return response.status(400).json({ error: 'Choose valid schedule filters.' });
    const filters = [];
    const params = [];
    if (yearId) { filters.push('a.academic_year_id = ?'); params.push(yearId); }
    if (teacherId) { filters.push('a.teacher_id = ?'); params.push(teacherId); }
    if (sectionId) { filters.push('a.section_id = ?'); params.push(sectionId); }
    try {
      const [items] = await pool.execute(
        `SELECT cs.id, cs.assignment_id AS assignmentId, cs.day_of_week AS dayOfWeek, cs.start_time AS startTime,
                cs.end_time AS endTime, cs.room, cs.is_active AS isActive, a.teacher_id AS teacherId,
                a.section_id AS sectionId, a.academic_year_id AS academicYearId, t.employee_number AS employeeNumber,
                tu.full_name AS teacherName, sub.subject_code AS subjectCode, sub.subject_name AS subjectName,
                sec.section_name AS sectionName, y.year_name AS yearName
         FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
         JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id
         JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
         JOIN academic_years y ON y.id = a.academic_year_id
         ${filters.length ? `WHERE ${filters.join(' AND ')}` : ''}
         ORDER BY y.start_date DESC, cs.day_of_week, cs.start_time`, params
      );
      response.json({ items });
    } catch (error) { next(error); }
  });

  async function scheduleContext(connection, assignmentId) {
    const [rows] = await connection.execute(
      `SELECT a.id, a.teacher_id AS teacherId, a.section_id AS sectionId, a.academic_year_id AS academicYearId
       FROM teacher_subject_assignments a JOIN teachers t ON t.id = a.teacher_id JOIN users u ON u.id = t.user_id
       JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
       JOIN academic_years y ON y.id = a.academic_year_id
       WHERE a.id = ? AND a.status = 'active' AND u.is_active = 1 AND sub.is_active = 1
         AND sec.is_active = 1 AND y.status <> 'archived' FOR UPDATE`,
      [assignmentId]
    );
    if (!rows[0]) throw Object.assign(new Error('Choose an active teacher assignment in a non-archived year.'), { status: 400 });
    const context = rows[0];
    await connection.execute('SELECT id FROM teachers WHERE id = ? FOR UPDATE', [context.teacherId]);
    await connection.execute('SELECT id FROM sections WHERE id = ? FOR UPDATE', [context.sectionId]);
    return context;
  }

  async function ensureNoScheduleConflict(connection, data, context, excludeId = null) {
    const exclude = excludeId ? 'AND cs.id <> ?' : '';
    const params = [data.dayOfWeek, data.endTime, data.startTime, context.academicYearId, context.teacherId, context.sectionId];
    if (excludeId) params.push(excludeId);
    const [conflicts] = await connection.execute(
      `SELECT a.teacher_id AS teacherId, a.section_id AS sectionId
       FROM class_schedules cs JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
       WHERE cs.is_active = 1 AND cs.day_of_week = ? AND cs.start_time < ? AND cs.end_time > ?
         AND a.academic_year_id = ? AND (a.teacher_id = ? OR a.section_id = ?) ${exclude} LIMIT 10`,
      params
    );
    const teacherConflict = conflicts.some((row) => row.teacherId === context.teacherId);
    const sectionConflict = conflicts.some((row) => row.sectionId === context.sectionId);
    if (teacherConflict && sectionConflict) throw Object.assign(new Error('This time conflicts with another class for both the teacher and section.'), { status: 409 });
    if (teacherConflict) throw Object.assign(new Error('This teacher already has a class during that time.'), { status: 409 });
    if (sectionConflict) throw Object.assign(new Error('This section already has a class during that time.'), { status: 409 });
  }

  app.post('/api/admin/schedules', ...admin, async (request, response, next) => {
    const data = scheduleInput(request.body);
    if (!data) return response.status(400).json({ error: 'Enter an assignment, day, valid start/end time, and room. End time must be later.' });
    try {
      const id = await inTransaction(async (connection) => {
        const context = await scheduleContext(connection, data.assignmentId);
        await ensureNoScheduleConflict(connection, data, context);
        const [result] = await connection.execute('INSERT INTO class_schedules (assignment_id, day_of_week, start_time, end_time, room) VALUES (?, ?, ?, ?, ?)', [data.assignmentId, data.dayOfWeek, data.startTime, data.endTime, data.room]);
        await notifySchedule(connection, { id: result.insertId }, `schedule:${result.insertId}:created`, 'Class schedule added');
        await writeAudit(connection, { userId: request.session.user.id, action: 'schedule.created', recordType: 'schedule', recordId: result.insertId, details: { assignmentId: data.assignmentId, dayOfWeek: data.dayOfWeek, room: data.room }, ipAddress: request.ip });
        return result.insertId;
      });
      response.status(201).json({ id, message: 'Class schedule added.' });
    } catch (error) { sendError(error, response, next, 'Could not add class schedule.'); }
  });

  app.put('/api/admin/schedules/:id', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const data = scheduleInput(request.body);
    if (!id || !data) return response.status(400).json({ error: 'Enter an assignment, day, valid start/end time, and room. End time must be later.' });
    try {
      const found = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT id, assignment_id AS assignmentId, day_of_week AS dayOfWeek, start_time AS startTime, end_time AS endTime, room FROM class_schedules WHERE id = ? FOR UPDATE', [id]);
        if (!rows[0]) return false;
        const old = rows[0];
        const context = await scheduleContext(connection, data.assignmentId);
        await ensureNoScheduleConflict(connection, data, context, id);
        await connection.execute('UPDATE class_schedules SET assignment_id = ?, day_of_week = ?, start_time = ?, end_time = ?, room = ? WHERE id = ?', [data.assignmentId, data.dayOfWeek, data.startTime, data.endTime, data.room, id]);
        const changed = old.assignmentId !== data.assignmentId || old.dayOfWeek !== data.dayOfWeek || String(old.startTime).slice(0, 5) !== data.startTime.slice(0, 5) || String(old.endTime).slice(0, 5) !== data.endTime.slice(0, 5) || old.room !== data.room;
        if (changed) {
          await notifySchedule(connection, { id }, `schedule:${id}:change:${Date.now()}`);
          await writeAudit(connection, { userId: request.session.user.id, action: 'schedule.updated', recordType: 'schedule', recordId: id, details: { assignmentId: data.assignmentId, dayOfWeek: data.dayOfWeek, room: data.room }, ipAddress: request.ip });
        }
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Schedule not found.' });
      response.json({ message: 'Class schedule updated.' });
    } catch (error) { sendError(error, response, next, 'Could not update class schedule.'); }
  });

  app.patch('/api/admin/schedules/:id/status', ...admin, async (request, response, next) => {
    const id = positiveId(request.params.id);
    const isActive = request.body?.isActive;
    if (!id || typeof isActive !== 'boolean') return response.status(400).json({ error: 'Choose an active status.' });
    try {
      const found = await inTransaction(async (connection) => {
        const [rows] = await connection.execute('SELECT id, assignment_id AS assignmentId, day_of_week AS dayOfWeek, start_time AS startTime, end_time AS endTime, is_active AS isActive FROM class_schedules WHERE id = ? FOR UPDATE', [id]);
        if (!rows[0]) return false;
        const changed = Boolean(rows[0].isActive) !== isActive;
        if (isActive) {
          const context = await scheduleContext(connection, rows[0].assignmentId);
          await ensureNoScheduleConflict(connection, rows[0], context, id);
        }
        await connection.execute('UPDATE class_schedules SET is_active = ? WHERE id = ?', [isActive, id]);
        if (changed) {
          await notifySchedule(connection, { id }, `schedule:${id}:status:${Date.now()}`, 'Class schedule status changed');
          await writeAudit(connection, { userId: request.session.user.id, action: 'schedule.status_changed', recordType: 'schedule', recordId: id, details: { isActive }, ipAddress: request.ip });
        }
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Schedule not found.' });
      response.json({ message: `Schedule ${isActive ? 'activated' : 'deactivated'}.` });
    } catch (error) { sendError(error, response, next, 'Could not update class schedule.'); }
  });

  app.get('/api/admin/academic-options', ...admin, async (_request, response, next) => {
    try {
      const [[years], [subjects], [sections], [students], [teachers], [assignments], [defaults]] = await Promise.all([
        pool.execute('SELECT id, year_name AS label, status FROM academic_years ORDER BY start_date DESC'),
        pool.execute('SELECT id, CONCAT(subject_code, " — ", subject_name) AS label, is_active AS isActive FROM subjects ORDER BY subject_name'),
        pool.execute('SELECT sections.id, CONCAT(section_name, " — ", year_name) AS label, sections.academic_year_id AS academicYearId, sections.is_active AS isActive, academic_years.status AS yearStatus FROM sections JOIN academic_years ON academic_years.id = sections.academic_year_id ORDER BY year_name, section_name'),
        pool.execute('SELECT s.id, CONCAT(s.student_number, " — ", u.full_name) AS label, u.is_active AS isActive FROM students s JOIN users u ON u.id = s.user_id ORDER BY u.full_name'),
        pool.execute('SELECT t.id, CONCAT(t.employee_number, " — ", u.full_name) AS label, u.is_active AS isActive FROM teachers t JOIN users u ON u.id = t.user_id ORDER BY u.full_name'),
        pool.execute("SELECT a.id, CONCAT(t.employee_number, ' — ', sub.subject_code, ' — ', sec.section_name, ' — ', y.year_name) AS label, a.status FROM teacher_subject_assignments a JOIN teachers t ON t.id=a.teacher_id JOIN subjects sub ON sub.id=a.subject_id JOIN sections sec ON sec.id=a.section_id JOIN academic_years y ON y.id=a.academic_year_id ORDER BY label"),
        pool.execute("SELECT setting_value FROM system_settings WHERE setting_key = 'default_academic_year_id'")
      ]);
      response.json({ years, subjects, sections, students, teachers, assignments, defaultAcademicYearId: defaults[0]?.setting_value || '' });
    } catch (error) { next(error); }
  });
}

module.exports = { registerAcademicRoutes };

