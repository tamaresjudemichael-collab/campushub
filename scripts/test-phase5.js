const express = require('express');
const { pool } = require('../db');
const { registerPhase5Routes } = require('../routes/phase5');

async function main() {
  const [users] = await pool.execute("SELECT id, role FROM users WHERE role IN ('admin', 'teacher', 'student') ORDER BY id");
  const userByRole = Object.fromEntries(users.map((user) => [user.role, user]));
  for (const role of ['admin', 'teacher', 'student']) if (!userByRole[role]) throw new Error(`An existing ${role} account is required for the read-only check.`);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const user = userByRole[req.get('x-test-role')]; req.session = { user }; next(); });
  const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Sign in.' });
  const requireRole = (role) => (req, res, next) => req.session.user?.role === role ? next() : res.status(403).json({ error: 'Forbidden.' });
  const inTransaction = async (callback) => callback(pool);
  registerPhase5Routes(app, pool, requireAuth, requireRole, inTransaction);

  let server;
  try {
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    async function get(path, role, expectedStatus = 200) {
      const response = await fetch(`${base}${path}`, { headers: { 'x-test-role': role } });
      const body = await response.json();
      if (response.status !== expectedStatus) throw new Error(`${role} GET ${path}: expected ${expectedStatus}, got ${response.status}.`);
      return body;
    }
    const [periods, adminAnnouncements, teacherOptions, studentGrades, studentAnnouncements] = await Promise.all([
      get('/api/admin/grading-periods', 'admin'), get('/api/admin/announcements', 'admin'),
      get('/api/teacher/gradebook/options', 'teacher'), get('/api/student/grades', 'student'),
      get('/api/student/announcements', 'student')
    ]);
    for (const [name, result] of Object.entries({ periods, adminAnnouncements, studentGrades, studentAnnouncements })) {
      if (!Array.isArray(result.items)) throw new Error(`${name} did not return an items list.`);
    }
    if (!Array.isArray(teacherOptions.assignments) || !Array.isArray(teacherOptions.periods)) throw new Error('Teacher gradebook options did not return lists.');
    await get('/api/admin/announcements', 'teacher', 403);
    await get('/api/teacher/gradebook/options', 'student', 403);
    console.log('Phase 5 read-only checks passed: new tables/routes, admin and student feeds, teacher gradebook options, and role restrictions. No database rows were changed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(`Phase 5 check failed: ${error.message}`); process.exitCode = 1; });
