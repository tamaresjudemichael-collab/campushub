const fs = require('fs');
const path = require('path');
const express = require('express');
const QRCode = require('qrcode');
const { pool } = require('../db');
const { registerAttendanceRoutes } = require('../routes/attendance');

async function main() {
  let server;
  try {
    const [users] = await pool.execute("SELECT id, role FROM users WHERE role IN ('admin', 'teacher', 'student') ORDER BY id");
    const userByRole = Object.fromEntries(users.map((user) => [user.role, user]));
    for (const role of ['admin', 'teacher', 'student']) if (!userByRole[role]) throw new Error(`An existing ${role} account is required.`);

    for (const table of ['student_qr_codes', 'attendance_records']) {
      const [exists] = await pool.execute('SELECT COUNT(*) AS total FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]);
      if (exists[0].total !== 1) throw new Error(`Missing ${table}; run npm run setup-phase6 first.`);
    }
    const [uniqueKey] = await pool.execute(`SELECT COUNT(*) AS total FROM (
      SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'attendance_records' AND INDEX_NAME = 'uq_attendance_student_schedule_date'
      AND NON_UNIQUE = 0 GROUP BY INDEX_NAME HAVING GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'student_id,schedule_id,class_date'
    ) AS attendance_unique_key`);
    if (uniqueKey[0].total !== 1) throw new Error('The attendance duplicate-prevention key is missing.');
    const qrImage = await QRCode.toDataURL('test-credential-only');
    if (!qrImage.startsWith('data:image/png;base64,')) throw new Error('The QR generator did not create a PNG data URL.');
    if (!fs.existsSync(path.join(__dirname, '..', 'node_modules', 'html5-qrcode', 'html5-qrcode.min.js'))) throw new Error('The browser QR scanner library is not installed.');

    const app = express();
    app.use(express.json());
    app.use('/vendor/html5-qrcode', express.static(path.join(__dirname, '..', 'node_modules', 'html5-qrcode')));
    app.use((req, _res, next) => { req.session = { user: userByRole[req.get('x-test-role')] }; next(); });
    const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Sign in.' });
    const requireRole = (role) => (req, res, next) => req.session.user?.role === role ? next() : res.status(403).json({ error: 'Forbidden.' });
    const inTransaction = async (callback) => callback(pool);
    registerAttendanceRoutes(app, pool, requireAuth, requireRole, inTransaction);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const scannerAsset = await fetch(`${base}/vendor/html5-qrcode/html5-qrcode.min.js`);
    if (!scannerAsset.ok || !(await scannerAsset.text()).includes('Html5Qrcode')) throw new Error('The browser scanner asset is not being served correctly.');
    async function request(route, role, method = 'GET', body) {
      const response = await fetch(`${base}${route}`, { method, headers: { 'x-test-role': role, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      return { status: response.status, body: await response.json() };
    }
    for (const [route, role, key] of [
      ['/api/admin/qr-credentials', 'admin', 'items'], ['/api/attendance/records', 'admin', 'items'],
      ['/api/attendance/filter-options', 'teacher', 'years'], ['/api/attendance/records', 'teacher', 'items'],
      ['/api/attendance/scan-options', 'teacher', 'items']
    ]) {
      const result = await request(route, role);
      if (result.status !== 200 || !Array.isArray(result.body[key])) throw new Error(`${role} ${route} read check failed.`);
    }
    const profile = await request('/api/student/digital-id', 'student');
    const history = await request('/api/student/attendance', 'student');
    if (profile.status !== 200 || history.status !== 200 || !Array.isArray(history.body.items)) throw new Error('Student ID or attendance history read check failed.');
    if ((await request('/api/admin/qr-credentials', 'teacher')).status !== 403) throw new Error('Teacher accessed admin QR management.');
    if ((await request('/api/attendance/scan', 'student', 'POST', { token: 'x', scheduleId: 1 })).status !== 403) throw new Error('Student scan restriction failed.');
    const invalid = await request('/api/attendance/scan', 'admin', 'POST', { token: 'not-a-token', scheduleId: 1 });
    if (invalid.status !== 400) throw new Error('Invalid QR credentials were not rejected.');
    console.log('Phase 6 safe checks passed: QR libraries, schema and unique key, read endpoints, role restrictions, and invalid-token rejection. These checks changed no database rows.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(`Phase 6 check failed: ${error.message}`); process.exitCode = 1; });
