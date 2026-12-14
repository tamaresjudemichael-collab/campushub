const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../db');
const { safeDetails } = require('../lib/audit');
const { safeBackupPath, backupDirectory } = require('../lib/backups');
const { registerAdminRoutes } = require('../routes/admin');

async function main() {
  let server;
  try {
    const [tables] = await pool.execute(`SELECT TABLE_NAME FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('audit_logs','system_settings')`);
    assert.deepEqual(new Set(tables.map((row) => row.TABLE_NAME)), new Set(['audit_logs', 'system_settings']));
    const [auditKeys] = await pool.execute(`SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'audit_logs' GROUP BY INDEX_NAME`);
    assert.ok(auditKeys.some((row) => row.INDEX_NAME === 'idx_audit_created'));
    assert.ok(safeDetails({ status: 'submitted', password: 'private', qrToken: 'private', count: 1 }).password === undefined);
    assert.ok(safeDetails({ status: 'submitted', password: 'private', qrToken: 'private', count: 1 }).qrToken === undefined);
    const validName = 'campushub-20261211T100000Z-a1b2c3d4.sql';
    assert.ok(safeBackupPath(validName).startsWith(backupDirectory));
    assert.throws(() => safeBackupPath('../outside.sql'));

    const fakeUser = { id: 1, role: 'admin', isActive: 1 };
    const fakePool = { async execute(sql) {
      if (sql.startsWith('SELECT COUNT(*) AS total FROM users')) return [[{ total: 1 }], []];
      if (sql.startsWith('SELECT id, full_name AS fullName')) return [[{ id: 1, fullName: 'Administrator', email: 'admin@example.test', role: 'admin', isActive: 1, createdAt: new Date() }], []];
      if (sql.startsWith('SELECT id, role, is_active AS isActive FROM users')) return [[fakeUser], []];
      if (sql.startsWith("SELECT id FROM users WHERE role = 'admin'")) return [[{ id: 1 }], []];
      if (sql.startsWith('SELECT id, user_id AS userId, userName')) return [[], []];
      throw new Error(`Unexpected Phase 10 test query: ${sql}`);
    } };
    const app = express(); app.use(express.json());
    app.use((req, _res, next) => { const role = req.get('x-test-role'); req.session = role ? { user: { id: Number(req.get('x-test-user') || 1), role } } : {}; next(); });
    const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Sign in.' });
    const requireRole = (role) => (req, res, next) => req.session.user?.role === role ? next() : res.status(403).json({ error: 'Forbidden.' });
    registerAdminRoutes(app, fakePool, requireAuth, requireRole, (callback) => callback(fakePool));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const adminHeaders = { 'x-test-role': 'admin', 'x-test-user': '1', 'content-type': 'application/json' };
    const teacherHeaders = { 'x-test-role': 'teacher', 'x-test-user': '2' };
    assert.equal((await fetch(`${base}/api/admin/users`, { headers: teacherHeaders })).status, 403, 'teachers cannot manage users');
    assert.equal((await fetch(`${base}/api/admin/users`, { headers: adminHeaders })).status, 200, 'admins can list users');
    assert.equal((await fetch(`${base}/api/admin/audit-logs`, { headers: teacherHeaders })).status, 403, 'audit logs are admin-only');
    const lastAdmin = await fetch(`${base}/api/admin/users/1/status`, { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ isActive: false }) });
    assert.equal(lastAdmin.status, 409, 'last admin cannot be deactivated');
    const demoteAdmin = await fetch(`${base}/api/admin/users/1/role`, { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ role: 'teacher' }) });
    assert.equal(demoteAdmin.status, 409, 'last admin cannot be demoted');
    const restoreWithoutConfirmation = await fetch(`${base}/api/admin/backups/campushub-20261211T100000Z-a1b2c3d4.sql/restore`, { method: 'POST', headers: adminHeaders, body: JSON.stringify({ confirmText: 'yes', password: 'x' }) });
    assert.equal(restoreWithoutConfirmation.status, 400, 'restore requires typed database confirmation and password');
    console.log('Phase 10 safe checks passed: additive schema, secret filtering, backup path validation, admin route permissions, last-admin safeguards, and restore confirmation. No live restore or database mutations were performed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(`Phase 10 check failed: ${error.message}`); process.exitCode = 1; });
