const { strToU8, zipSync } = require('fflate');
const PDFDocument = require('pdfkit');

const CATEGORIES = new Set(['grades', 'attendance', 'enrollments']);

function validId(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function parseFilters(query) {
  const filters = {};
  for (const name of ['yearId', 'periodId', 'subjectId', 'sectionId', 'studentId', 'teacherId']) {
    if (query[name] == null || query[name] === '') continue;
    filters[name] = validId(query[name]);
    if (!filters[name]) {
      const label = name.replace(/Id$/, '').replace(/[A-Z]/g, (letter) => ` ${letter}`).trim().toLowerCase();
      throw Object.assign(new Error(`Choose a valid ${label}.`), { status: 400 });
    }
  }
  if (query.startDate) {
    if (!validDate(query.startDate)) throw Object.assign(new Error('Choose a valid start date.'), { status: 400 });
    filters.startDate = query.startDate;
  }
  if (query.endDate) {
    if (!validDate(query.endDate)) throw Object.assign(new Error('Choose a valid end date.'), { status: 400 });
    filters.endDate = query.endDate;
  }
  if (filters.startDate && filters.endDate && filters.endDate < filters.startDate) throw Object.assign(new Error('End date must be on or after start date.'), { status: 400 });
  if (query.search != null && query.search !== '') {
    if (typeof query.search !== 'string' || query.search.length > 100) throw Object.assign(new Error('Search text must be 100 characters or fewer.'), { status: 400 });
    filters.search = query.search.trim();
  }
  return filters;
}

function allowed(role, category) {
  if (role === 'student') return ['grades', 'attendance'].includes(category);
  return ['admin', 'teacher'].includes(role) && CATEGORIES.has(category);
}

function buildWhere(category, filters, user) {
  const clauses = [];
  const params = [];
  const add = (clause, value) => { clauses.push(clause); params.push(value); };
  if (category === 'grades') {
    if (user.role === 'student') add("g.student_id = (SELECT s.id FROM students s WHERE s.user_id = ?)", user.id);
    else if (user.role === 'teacher') add('a.teacher_id = (SELECT t.id FROM teachers t WHERE t.user_id = ?)', user.id);
    if (filters.yearId) add('g.academic_year_id = ?', filters.yearId);
    if (filters.periodId) add('g.grading_period_id = ?', filters.periodId);
    if (filters.subjectId) add('g.subject_id = ?', filters.subjectId);
    if (filters.sectionId) add('sec.id = ?', filters.sectionId);
    if (filters.studentId && user.role !== 'student') add('g.student_id = ?', filters.studentId);
    if (filters.search) {
      clauses.push('(s.student_number LIKE ? OR su.full_name LIKE ? OR sub.subject_code LIKE ? OR sub.subject_name LIKE ? OR sec.section_name LIKE ? OR y.year_name LIKE ? OR p.period_name LIKE ?)');
      params.push(...Array(7).fill(`%${filters.search}%`));
    }
    if (user.role === 'student') clauses.push("g.status IN ('submitted', 'finalized')");
  }
  if (category === 'attendance') {
    if (user.role === 'student') add("ar.student_id = (SELECT s.id FROM students s WHERE s.user_id = ?)", user.id);
    else if (user.role === 'teacher') add('a.teacher_id = (SELECT t.id FROM teachers t WHERE t.user_id = ?)', user.id);
    if (filters.yearId) add('ar.academic_year_id = ?', filters.yearId);
    if (filters.subjectId) add('a.subject_id = ?', filters.subjectId);
    if (filters.sectionId) add('a.section_id = ?', filters.sectionId);
    if (filters.teacherId && user.role === 'admin') add('a.teacher_id = ?', filters.teacherId);
    if (filters.startDate) add('ar.class_date >= ?', filters.startDate);
    if (filters.endDate) add('ar.class_date <= ?', filters.endDate);
    if (filters.studentId && user.role !== 'student') add('ar.student_id = ?', filters.studentId);
    if (filters.search) {
      clauses.push('(s.student_number LIKE ? OR su.full_name LIKE ? OR sub.subject_name LIKE ? OR sec.section_name LIKE ? OR y.year_name LIKE ? OR tu.full_name LIKE ? OR ar.status LIKE ?)');
      params.push(...Array(7).fill(`%${filters.search}%`));
    }
  }
  if (category === 'enrollments') {
    if (user.role === 'teacher') add('a.teacher_id = (SELECT t.id FROM teachers t WHERE t.user_id = ?)', user.id);
    if (filters.yearId) add('e.academic_year_id = ?', filters.yearId);
    if (filters.sectionId) add('e.section_id = ?', filters.sectionId);
    if (filters.studentId) add('e.student_id = ?', filters.studentId);
    if (filters.subjectId) add('a.subject_id = ?', filters.subjectId);
    if (filters.startDate) add('DATE(e.enrolled_at) >= ?', filters.startDate);
    if (filters.endDate) add('DATE(e.enrolled_at) <= ?', filters.endDate);
    if (filters.search) {
      clauses.push('(s.student_number LIKE ? OR su.full_name LIKE ? OR sec.section_name LIKE ? OR y.year_name LIKE ? OR e.status LIKE ? OR sub.subject_name LIKE ?)');
      params.push(...Array(6).fill(`%${filters.search}%`));
    }
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function uniqueOptions(items, idKey, labelKey) {
  const values = new Map();
  for (const item of items) if (item[idKey] != null) values.set(item[idKey], { id: item[idKey], label: item[labelKey] });
  return [...values.values()];
}

async function reportOptions(pool, category, user) {
  const from = {
    grades: `SELECT DISTINCT g.academic_year_id AS yearId, y.year_name AS yearName,
      g.grading_period_id AS periodId, p.period_name AS periodName, g.subject_id AS subjectId,
      sub.subject_name AS subjectName, sec.id AS sectionId, sec.section_name AS sectionName,
      s.id AS studentId, su.full_name AS studentName
      FROM student_grades g JOIN students s ON s.id = g.student_id JOIN users su ON su.id = s.user_id
      JOIN subjects sub ON sub.id = g.subject_id JOIN academic_years y ON y.id = g.academic_year_id
      JOIN grading_periods p ON p.id = g.grading_period_id
      JOIN student_enrollments e ON e.id = g.enrollment_id AND e.student_id = g.student_id AND e.academic_year_id = g.academic_year_id
      JOIN sections sec ON sec.id = e.section_id JOIN teacher_subject_assignments a ON a.id = g.teacher_assignment_id
        AND a.subject_id = g.subject_id AND a.academic_year_id = g.academic_year_id AND a.section_id = e.section_id`,
    attendance: `SELECT DISTINCT ar.academic_year_id AS yearId, y.year_name AS yearName,
      a.subject_id AS subjectId, sub.subject_name AS subjectName, a.section_id AS sectionId,
      sec.section_name AS sectionName, s.id AS studentId, su.full_name AS studentName,
      a.teacher_id AS teacherId, tu.full_name AS teacherName
      FROM attendance_records ar JOIN students s ON s.id = ar.student_id JOIN users su ON su.id = s.user_id
      JOIN student_enrollments e ON e.id = ar.enrollment_id AND e.student_id = ar.student_id AND e.academic_year_id = ar.academic_year_id
      JOIN class_schedules cs ON cs.id = ar.schedule_id JOIN teacher_subject_assignments a ON a.id = cs.assignment_id
        AND a.section_id = e.section_id AND a.academic_year_id = ar.academic_year_id
      JOIN subjects sub ON sub.id = a.subject_id JOIN sections sec ON sec.id = a.section_id
      JOIN academic_years y ON y.id = ar.academic_year_id JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id`,
    enrollments: `SELECT DISTINCT e.academic_year_id AS yearId, y.year_name AS yearName,
      e.section_id AS sectionId, sec.section_name AS sectionName, e.student_id AS studentId,
      su.full_name AS studentName, a.subject_id AS subjectId, sub.subject_name AS subjectName
      FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN users su ON su.id = s.user_id
      JOIN sections sec ON sec.id = e.section_id JOIN academic_years y ON y.id = e.academic_year_id
      LEFT JOIN teacher_subject_assignments a ON a.section_id = e.section_id AND a.academic_year_id = e.academic_year_id
      LEFT JOIN subjects sub ON sub.id = a.subject_id`
  }[category];
  let scopeParams = user.role === 'admin' ? [] : [user.id];
  const scope = user.role === 'student'
    ? category === 'grades' ? "WHERE g.student_id = (SELECT id FROM students WHERE user_id = ?) AND g.status IN ('submitted','finalized')" : 'WHERE ar.student_id = (SELECT id FROM students WHERE user_id = ?)'
    : user.role === 'teacher'
      ? category === 'grades' ? 'WHERE a.teacher_id = (SELECT id FROM teachers WHERE user_id = ?)'
        : category === 'attendance' ? 'WHERE a.teacher_id = (SELECT id FROM teachers WHERE user_id = ?)'
          : 'WHERE EXISTS (SELECT 1 FROM teacher_subject_assignments ax WHERE ax.teacher_id = (SELECT id FROM teachers WHERE user_id = ?) AND ax.section_id = e.section_id AND ax.academic_year_id = e.academic_year_id) AND a.teacher_id = (SELECT id FROM teachers WHERE user_id = ?)'
      : '';
  if (user.role === 'teacher' && category === 'enrollments') scopeParams = [user.id, user.id];
  const [items] = await pool.execute(`${from} ${scope} ORDER BY yearName DESC`, scopeParams);
  return {
    years: uniqueOptions(items, 'yearId', 'yearName'),
    periods: uniqueOptions(items, 'periodId', 'periodName'),
    subjects: uniqueOptions(items, 'subjectId', 'subjectName'),
    sections: uniqueOptions(items, 'sectionId', 'sectionName'),
    students: user.role === 'student' ? [] : uniqueOptions(items, 'studentId', 'studentName'),
    teachers: category === 'attendance' && user.role === 'admin' ? uniqueOptions(items, 'teacherId', 'teacherName') : []
  };
}

async function gradeReport(pool, filters, user) {
  const { where, params } = buildWhere('grades', filters, user);
  const from = `FROM student_grades g JOIN students s ON s.id = g.student_id JOIN users su ON su.id = s.user_id
    JOIN student_enrollments e ON e.id = g.enrollment_id AND e.student_id = g.student_id AND e.academic_year_id = g.academic_year_id
    JOIN sections sec ON sec.id = e.section_id
    JOIN subjects sub ON sub.id = g.subject_id JOIN academic_years y ON y.id = g.academic_year_id
    JOIN grading_periods p ON p.id = g.grading_period_id JOIN teacher_subject_assignments a ON a.id = g.teacher_assignment_id
      AND a.subject_id = g.subject_id AND a.academic_year_id = g.academic_year_id AND a.section_id = e.section_id
    JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id`;
  const [items] = await pool.execute(`SELECT g.id, s.student_number AS studentNumber, su.full_name AS studentName,
    sub.subject_code AS subjectCode, sub.subject_name AS subjectName, sec.section_name AS sectionName,
    y.year_name AS academicYear, p.period_name AS gradingPeriod, g.grade_value AS grade,
    g.status, g.remarks ${from} ${where} ORDER BY y.start_date DESC, p.sequence_no, su.full_name LIMIT 5000`, params);
  const [bySubject] = await pool.execute(`SELECT sub.subject_name AS label, COUNT(*) AS gradeCount, ROUND(AVG(g.grade_value), 2) AS average
    ${from} ${where ? `${where} AND` : 'WHERE'} g.status IN ('submitted','finalized') GROUP BY sub.id, sub.subject_name ORDER BY sub.subject_name`, params);
  const [bySection] = await pool.execute(`SELECT CONCAT(y.year_name, ' · ', sec.section_name) AS label, COUNT(*) AS gradeCount, ROUND(AVG(g.grade_value), 2) AS average
    ${from} ${where ? `${where} AND` : 'WHERE'} g.status IN ('submitted','finalized') GROUP BY y.id, y.year_name, sec.id, sec.section_name ORDER BY y.start_date DESC, sec.section_name`, params);
  const [byPeriod] = await pool.execute(`SELECT CONCAT(y.year_name, ' · ', p.period_name) AS label,
    COUNT(*) AS gradeCount, ROUND(AVG(g.grade_value), 2) AS average ${from}
    ${where ? `${where} AND` : 'WHERE'} g.status IN ('submitted','finalized')
    GROUP BY y.id, y.year_name, p.id, p.period_name ORDER BY y.start_date DESC, p.sequence_no`, params);
  const [byYear] = await pool.execute(`SELECT y.year_name AS label, COUNT(*) AS gradeCount, ROUND(AVG(g.grade_value), 2) AS average
    ${from} ${where ? `${where} AND` : 'WHERE'} g.status IN ('submitted','finalized')
    GROUP BY y.id, y.year_name ORDER BY y.start_date DESC`, params);
  return { items, summary: { bySubject, bySection, byPeriod, byYear }, columns: [
    ['Student number', 'studentNumber'], ['Student', 'studentName'], ['Subject', 'subjectName'], ['Section', 'sectionName'],
    ['Academic year', 'academicYear'], ['Grading period', 'gradingPeriod'], ['Grade', 'grade'], ['Status', 'status'], ['Remarks', 'remarks']
  ] };
}

async function attendanceReport(pool, filters, user) {
  const { where, params } = buildWhere('attendance', filters, user);
  const from = `FROM attendance_records ar JOIN students s ON s.id = ar.student_id JOIN users su ON su.id = s.user_id
    JOIN student_enrollments e ON e.id = ar.enrollment_id AND e.student_id = ar.student_id AND e.academic_year_id = ar.academic_year_id
    JOIN class_schedules cs ON cs.id = ar.schedule_id
    JOIN teacher_subject_assignments a ON a.id = cs.assignment_id AND a.section_id = e.section_id AND a.academic_year_id = ar.academic_year_id
    JOIN subjects sub ON sub.id = a.subject_id
    JOIN sections sec ON sec.id = a.section_id JOIN academic_years y ON y.id = ar.academic_year_id
    JOIN teachers t ON t.id = a.teacher_id JOIN users tu ON tu.id = t.user_id`;
  const [items] = await pool.execute(`SELECT ar.id, to_char(ar.class_date, 'YYYY-MM-DD') AS classDate,
    to_char(ar.scanned_at, 'YYYY-MM-DD HH24:MI:SS') AS scannedAt,
    s.student_number AS studentNumber, su.full_name AS studentName, sub.subject_name AS subjectName,
    sec.section_name AS sectionName, y.year_name AS academicYear, tu.full_name AS teacherName,
    ar.status, ar.scan_source AS source ${from} ${where} ORDER BY ar.class_date DESC, ar.scanned_at DESC LIMIT 5000`, params);
  const [summaryRows] = await pool.execute(`SELECT ar.status, COUNT(*) AS total ${from} ${where} GROUP BY ar.status`, params);
  const [byDate] = await pool.execute(`SELECT ar.class_date AS label, COUNT(*) AS total,
    COUNT(*) FILTER (WHERE ar.status='present') AS present, COUNT(*) FILTER (WHERE ar.status='late') AS late ${from} ${where}
    GROUP BY ar.class_date ORDER BY ar.class_date DESC LIMIT 366`, params);
  const [byMonth] = await pool.execute(`SELECT to_char(ar.class_date, 'YYYY-MM') AS label, COUNT(*) AS total,
    COUNT(*) FILTER (WHERE ar.status='present') AS present, COUNT(*) FILTER (WHERE ar.status='late') AS late ${from} ${where}
    GROUP BY to_char(ar.class_date, 'YYYY-MM') ORDER BY label DESC LIMIT 120`, params);
  const [bySubject] = await pool.execute(`SELECT sub.subject_name AS label, COUNT(*) AS total,
    COUNT(*) FILTER (WHERE ar.status='present') AS present, COUNT(*) FILTER (WHERE ar.status='late') AS late ${from} ${where}
    GROUP BY sub.id, sub.subject_name ORDER BY sub.subject_name`, params);
  const [bySection] = await pool.execute(`SELECT CONCAT(y.year_name, ' · ', sec.section_name) AS label, COUNT(*) AS total,
    COUNT(*) FILTER (WHERE ar.status='present') AS present, COUNT(*) FILTER (WHERE ar.status='late') AS late ${from} ${where}
    GROUP BY y.id, y.year_name, sec.id, sec.section_name ORDER BY y.year_name DESC, sec.section_name`, params);
  const summary = { present: 0, late: 0, absent: null };
  for (const row of summaryRows) summary[row.status] = Number(row.total);
  return { items, summary: { ...summary, byDate, byMonth, bySubject, bySection, absenceTracking: 'not available' }, columns: [
    ['Date', 'classDate'], ['Time', 'scannedAt'], ['Student number', 'studentNumber'], ['Student', 'studentName'],
    ['Subject', 'subjectName'], ['Section', 'sectionName'], ['Academic year', 'academicYear'], ['Teacher', 'teacherName'], ['Status', 'status'], ['Source', 'source']
  ] };
}

async function enrollmentReport(pool, filters, user) {
  const { where, params } = buildWhere('enrollments', filters, user);
  const from = `FROM student_enrollments e JOIN students s ON s.id = e.student_id JOIN users su ON su.id = s.user_id
    JOIN sections sec ON sec.id = e.section_id JOIN academic_years y ON y.id = e.academic_year_id
    LEFT JOIN teacher_subject_assignments a ON a.section_id = e.section_id AND a.academic_year_id = e.academic_year_id
    LEFT JOIN subjects sub ON sub.id = a.subject_id`;
  const [items] = await pool.execute(`SELECT e.id, s.student_number AS studentNumber, su.full_name AS studentName,
    sec.section_name AS sectionName, y.year_name AS academicYear, e.status, e.enrolled_at AS enrolledAt,
    STRING_AGG(DISTINCT sub.subject_name, ', ' ORDER BY sub.subject_name) AS subjects ${from} ${where}
    GROUP BY e.id, s.student_number, su.full_name, sec.section_name, y.year_name, e.status, e.enrolled_at
    ORDER BY y.start_date DESC, sec.section_name, su.full_name LIMIT 5000`, params);
  const [byYear] = await pool.execute(`SELECT y.year_name AS label, COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS enrolled,
    COUNT(*) AS enrollmentRecords ${from} ${where} GROUP BY y.id, y.year_name ORDER BY y.start_date DESC`, params);
  const [bySection] = await pool.execute(`SELECT CONCAT(y.year_name, ' · ', sec.section_name) AS label,
    COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS enrolled, COUNT(*) AS enrollmentRecords
    ${from} ${where} GROUP BY y.id, y.year_name, sec.id, sec.section_name ORDER BY y.start_date DESC, sec.section_name`, params);
  const [bySubject] = await pool.execute(`SELECT sub.subject_name AS label,
    COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS enrolled ${from}
    ${where ? `${where} AND` : 'WHERE'} sub.id IS NOT NULL GROUP BY sub.id, sub.subject_name ORDER BY sub.subject_name`, params);
  const [enrolledCount] = await pool.execute(`SELECT COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS total ${from} ${where}`, params);
  return { items, summary: { enrolledStudents: Number(enrolledCount[0].total), byYear, bySection, bySubject }, columns: [
    ['Student number', 'studentNumber'], ['Student', 'studentName'], ['Section', 'sectionName'], ['Academic year', 'academicYear'],
    ['Status', 'status'], ['Enrolled at', 'enrolledAt'], ['Assigned subjects', 'subjects']
  ] };
}

async function reportData(pool, category, filters, user) {
  if (category === 'grades') return gradeReport(pool, filters, user);
  if (category === 'attendance') return attendanceReport(pool, filters, user);
  if (category === 'enrollments') return enrollmentReport(pool, filters, user);
  throw Object.assign(new Error('Choose grades, attendance, or enrollments.'), { status: 404 });
}

async function analytics(pool) {
  const [countRows] = await pool.execute(`SELECT
    (SELECT COUNT(*) FROM students) AS students,
    (SELECT COUNT(*) FROM teachers) AS teachers,
    (SELECT COUNT(*) FROM academic_years WHERE status = 'active') AS activeAcademicYears,
    (SELECT COUNT(*) FROM subjects) AS subjects,
    (SELECT COUNT(*) FROM sections) AS sections,
    (SELECT COUNT(DISTINCT student_id) FROM student_enrollments WHERE status = 'enrolled') AS enrolledStudents,
    (SELECT COUNT(*) FROM student_enrollments WHERE status = 'enrolled') AS activeEnrollments,
    (SELECT ROUND(AVG(grade_value),2) FROM student_grades WHERE status IN ('submitted','finalized')) AS averageGrade,
    (SELECT COUNT(*) FROM student_grades WHERE status IN ('submitted','finalized')) AS publishedGrades`);
  const counts = countRows[0];
  const [[attendance], [enrollmentsByYear], [enrollmentsBySection], [gradesBySubject]] = await Promise.all([
    pool.execute(`SELECT status, COUNT(*) AS total FROM attendance_records GROUP BY status`),
    pool.execute(`SELECT y.year_name AS label, COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS total
      FROM academic_years y LEFT JOIN student_enrollments e ON e.academic_year_id = y.id GROUP BY y.id, y.year_name ORDER BY y.start_date DESC`),
    pool.execute(`SELECT CONCAT(y.year_name, ' · ', s.section_name) AS label,
      COUNT(DISTINCT IF(e.status='enrolled', e.student_id, NULL)) AS total FROM sections s
      JOIN academic_years y ON y.id=s.academic_year_id LEFT JOIN student_enrollments e ON e.section_id=s.id
      AND e.academic_year_id=y.id GROUP BY y.id,y.year_name,s.id,s.section_name ORDER BY y.start_date DESC,s.section_name`),
    pool.execute(`SELECT sub.subject_name AS label, ROUND(AVG(g.grade_value),2) AS average
      FROM subjects sub LEFT JOIN student_grades g ON g.subject_id=sub.id AND g.status IN ('submitted','finalized')
      GROUP BY sub.id,sub.subject_name ORDER BY sub.subject_name`)
  ]);
  return { counts, attendance: Object.fromEntries(attendance.map((row) => [row.status, Number(row.total)])),
    enrollmentsByYear, enrollmentsBySection, gradesBySubject };
}

function safeSpreadsheetValue(value) {
  if (typeof value !== 'string') return value ?? '';
  return /^[\s]*[=+@\-]/.test(value) ? `'${value}` : value;
}

function xmlEscape(value) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function excelColumn(index) {
  let value = index + 1; let column = '';
  while (value > 0) { const remainder = (value - 1) % 26; column = String.fromCharCode(65 + remainder) + column; value = Math.floor((value - 1) / 26); }
  return column;
}

function xlsxBuffer(report) {
  const numericKeys = new Set(['grade', 'average', 'gradeCount', 'total', 'present', 'late', 'enrolled', 'enrollmentRecords']);
  const rows = [report.columns.map(([header]) => header), ...report.items.map((item) => report.columns.map(([, key]) => {
    const value = safeSpreadsheetValue(item[key]);
    if (numericKeys.has(key) && value !== '' && Number.isFinite(Number(value))) return Number(value);
    return value instanceof Date ? value.toISOString() : value;
  }))];
  const sheetRows = rows.map((values, rowIndex) => {
    const cells = values.map((value, columnIndex) => {
      const reference = `${excelColumn(columnIndex)}${rowIndex + 1}`;
      if (typeof value === 'number') return `<c r="${reference}" t="n"><v>${value}</v></c>`;
      if (typeof value === 'boolean') return `<c r="${reference}" t="b"><v>${value ? 1 : 0}</v></c>`;
      return `<c r="${reference}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  const files = {
    '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Report" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${excelColumn(report.columns.length - 1)}${Math.max(1, rows.length)}"/></worksheet>`
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, strToU8(content)])), { level: 6 });
}

function registerReportRoutes(app, pool, requireAuth, requireRole) {
  app.get('/api/reports/analytics', requireAuth, requireRole('admin'), async (_req, res, next) => {
    try { res.json(await analytics(pool)); } catch (error) { next(error); }
  });

  app.get('/api/reports/options/:category', requireAuth, async (req, res, next) => {
    const { category } = req.params;
    if (!CATEGORIES.has(category) || !allowed(req.session.user.role, category)) return res.status(403).json({ error: 'You do not have access to this report.' });
    try { res.json(await reportOptions(pool, category, req.session.user)); } catch (error) { next(error); }
  });

  async function getReport(req) {
    const category = req.params.category;
    if (!CATEGORIES.has(category) || !allowed(req.session.user.role, category)) throw Object.assign(new Error('You do not have access to this report.'), { status: 403 });
    return reportData(pool, category, parseFilters(req.query), req.session.user);
  }

  app.get('/api/reports/:category/export', requireAuth, async (req, res, next) => {
    try {
      const format = req.query.format;
      if (!['xlsx', 'pdf'].includes(format)) return res.status(400).json({ error: 'Choose PDF or Excel export.' });
      const report = await getReport(req);
      const filename = `campushub-${req.params.category}-report.${format}`;
      if (format === 'xlsx') {
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(Buffer.from(xlsxBuffer(report)));
        return;
      }
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 32, bufferPages: true });
      doc.pipe(res);
      doc.fontSize(18).fillColor('#155eef').text(`CampusHub ${req.params.category} report`);
      doc.moveDown(.4).fontSize(9).fillColor('#475467').text(`Generated ${new Date().toISOString()} · ${report.items.length} rows`);
      doc.moveDown();
      const headers = report.columns.map(([label]) => label);
      const cellWidth = (doc.page.width - doc.page.margins.left - doc.page.margins.right) / headers.length;
      function drawRow(values, isHeader = false) {
        const y = doc.y;
        if (isHeader) doc.rect(doc.page.margins.left, y - 3, doc.page.width - doc.page.margins.left - doc.page.margins.right, 18).fill('#eaf1ff');
        values.forEach((value, index) => doc.fontSize(isHeader ? 8 : 7).fillColor(isHeader ? '#172b4d' : '#344054').text(String(value ?? '—').replace(/[\r\n]+/g, ' ').slice(0, 48), doc.page.margins.left + index * cellWidth, y, { width: cellWidth - 5, height: 30, ellipsis: true }));
        doc.y = y + 18;
        if (!isHeader) doc.moveTo(doc.page.margins.left, doc.y).lineTo(doc.page.width - doc.page.margins.right, doc.y).strokeColor('#edf0f5').stroke();
      }
      drawRow(headers, true);
      for (const item of report.items) {
        if (doc.y > doc.page.height - doc.page.margins.bottom - 24) { doc.addPage(); drawRow(headers, true); }
        drawRow(report.columns.map(([, key]) => item[key]));
      }
      doc.end();
    } catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
  });

  app.get('/api/reports/:category', requireAuth, async (req, res, next) => {
    try { res.json(await getReport(req)); }
    catch (error) { if (error.status) return res.status(error.status).json({ error: error.message }); next(error); }
  });
}

module.exports = { registerReportRoutes, reportData, analytics };
