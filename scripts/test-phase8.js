const assert = require('node:assert/strict');
const express = require('express');
const { unzipSync } = require('fflate');
const { pool } = require('../db');
const { registerReportRoutes } = require('../routes/reports');

async function main() {
  let server;
  try {
    const [users] = await pool.execute("SELECT id, role FROM users WHERE role IN ('admin', 'teacher', 'student') ORDER BY id");
    const userByRole = Object.fromEntries(users.map((user) => [user.role, user]));
    for (const role of ['admin', 'teacher', 'student']) assert.ok(userByRole[role], `Requires an existing ${role} account`);

    const app = express();
    app.use((req, _res, next) => { req.session = { user: userByRole[req.get('x-test-role')] }; next(); });
    const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Sign in.' });
    const requireRole = (role) => (req, res, next) => req.session.user?.role === role ? next() : res.status(403).json({ error: 'Forbidden.' });
    registerReportRoutes(app, pool, requireAuth, requireRole);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function request(route, role) {
      const response = await fetch(`${base}${route}`, { headers: { 'x-test-role': role } });
      const type = response.headers.get('content-type') || '';
      return { status: response.status, type, body: type.includes('json') ? await response.json() : new Uint8Array(await response.arrayBuffer()) };
    }

    const analytics = await request('/api/reports/analytics', 'admin');
    assert.equal(analytics.status, 200);
    const [[studentCount]] = await pool.execute('SELECT COUNT(*) AS total FROM students');
    assert.equal(Number(analytics.body.counts.students), Number(studentCount.total), 'student total comes from the database');
    const [[enrolledCount]] = await pool.execute("SELECT COUNT(DISTINCT student_id) AS total FROM student_enrollments WHERE status = 'enrolled'");
    assert.equal(Number(analytics.body.counts.enrolledStudents), Number(enrolledCount.total), 'enrollment summary comes from the database');
    assert.equal((await request('/api/reports/analytics', 'teacher')).status, 403);

    for (const category of ['grades', 'attendance', 'enrollments']) {
      const role = category === 'enrollments' ? 'admin' : 'student';
      const result = await request(`/api/reports/${category}`, role);
      assert.equal(result.status, 200, `${role} ${category} report`);
      assert.ok(Array.isArray(result.body.items));
      const searched = await request(`/api/reports/${category}?search=phase8-no-match`, role);
      assert.equal(searched.status, 200, `${role} ${category} search`);
      assert.deepEqual(searched.body.items, []);
      if (category === 'grades') assert.ok(Array.isArray(result.body.summary.byYear));
      if (category === 'attendance') { assert.ok(Array.isArray(result.body.summary.byMonth)); assert.equal(result.body.summary.absent, null); }
      if (category === 'enrollments') assert.equal(Number(result.body.summary.enrolledStudents), Number(enrolledCount.total));
      const options = await request(`/api/reports/options/${category}`, role);
      assert.equal(options.status, 200, `${role} ${category} options`);
      assert.ok(Array.isArray(options.body.years));
    }
    for (const category of ['grades', 'attendance', 'enrollments']) {
      const teacherReport = await request(`/api/reports/${category}`, 'teacher');
      assert.equal(teacherReport.status, 200, `teacher ${category} report`);
      assert.ok(Array.isArray(teacherReport.body.items));
      const teacherOptions = await request(`/api/reports/options/${category}`, 'teacher');
      assert.equal(teacherOptions.status, 200, `teacher ${category} options`);
    }
    const studentGrades = await request('/api/reports/grades?studentId=999999', 'student');
    assert.equal(studentGrades.status, 200);
    assert.ok(studentGrades.body.items.every((item) => ['submitted', 'finalized'].includes(item.status)), 'student results never include drafts');
    assert.equal((await request('/api/reports/enrollments', 'student')).status, 403);
    assert.equal((await request('/api/reports/grades?startDate=2026-02-31', 'admin')).status, 400);

    const xlsx = await request('/api/reports/attendance/export?format=xlsx', 'admin');
    assert.equal(xlsx.status, 200); assert.equal(xlsx.body[0], 0x50); assert.equal(xlsx.body[1], 0x4b);
    const archive = unzipSync(xlsx.body);
    assert.ok(archive['xl/workbook.xml']); assert.ok(archive['xl/worksheets/sheet1.xml']);
    assert.match(new TextDecoder().decode(archive['xl/worksheets/sheet1.xml']), /sheetData/);
    const pdf = await request('/api/reports/grades/export?format=pdf', 'admin');
    assert.equal(pdf.status, 200); assert.equal(String.fromCharCode(...pdf.body.slice(0, 4)), '%PDF');
    assert.equal((await request('/api/reports/grades/export?format=xlsx', 'student')).status, 200);
    console.log('Phase 8 checks passed: database-backed analytics, report role scopes, draft exclusion for students, filter validation, PDF/XLSX exports, and teacher/admin access controls. No database rows were changed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(`Phase 8 report check failed: ${error.message}`); process.exitCode = 1; });
