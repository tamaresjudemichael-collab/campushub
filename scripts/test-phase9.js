const assert = require('node:assert/strict');
const express = require('express');
const { pool } = require('../db');
const { registerNotificationRoutes } = require('../routes/notifications');
const { addNotification, notifyAnnouncement, notifyEnrollment, notifySchedule } = require('../lib/notifications');

async function main() {
  let server;
  try {
    const [columns] = await pool.execute(`SELECT COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications'`);
    const columnNames = new Set(columns.map((row) => row.COLUMN_NAME));
    for (const name of ['user_id', 'title', 'message', 'type', 'event_key', 'is_read', 'created_at', 'read_at']) assert.ok(columnNames.has(name), `missing notifications.${name}`);
    const [unique] = await pool.execute(`SELECT COUNT(*) AS total FROM (SELECT INDEX_NAME FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND INDEX_NAME = 'uq_notification_user_event' AND NON_UNIQUE = 0
      GROUP BY INDEX_NAME HAVING GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) = 'user_id,event_key') AS indexes_found`);
    assert.equal(Number(unique[0].total), 1, 'recipient/event duplicate prevention index exists');
    const [foreignKey] = await pool.execute(`SELECT COUNT(*) AS total FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'notifications' AND COLUMN_NAME = 'user_id' AND REFERENCED_TABLE_NAME = 'users'`);
    assert.equal(Number(foreignKey[0].total), 1, 'notification recipient references users');
    const [dispatchTable] = await pool.execute(`SELECT COUNT(*) AS total FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'announcement_notification_dispatches'`);
    assert.equal(Number(dispatchTable[0].total), 1, 'scheduled announcement delivery is tracked once');

    const inserted = new Map();
    const fakeExecutor = { async execute(sql, params) {
      assert.match(sql, /INSERT IGNORE INTO notifications/);
      const [userId, title, message, type, eventKey, relatedRecordType, relatedRecordId] = params;
      const key = `${userId}:${eventKey}`;
      if (!inserted.has(key)) inserted.set(key, { id: inserted.size + 1, user_id: userId, title, message, type, event_key: eventKey, related_record_type: relatedRecordType, related_record_id: relatedRecordId, is_read: 0, created_at: new Date(), read_at: null });
      return [{ affectedRows: inserted.has(key) ? 1 : 0 }, []];
    } };
    const notification = { userId: 7, title: 'Grade submitted', message: 'Mathematics · Period 1.', type: 'grade', eventKey: 'grade:91:submitted', relatedType: 'grade', relatedId: 91 };
    await addNotification(fakeExecutor, notification);
    await addNotification(fakeExecutor, notification);
    assert.equal(inserted.size, 1, 'repeat events are idempotent per user');

    const eventRows = new Map();
    const dispatchedAnnouncements = new Set();
    const eventExecutor = { async execute(sql, params) {
      if (sql.startsWith('SELECT d.announcement_id')) return [dispatchedAnnouncements.has(params[0]) ? [{ announcement_id: params[0] }] : [], []];
      if (sql.startsWith('SELECT id, title, audience')) return [[{ id: 50, title: 'Term update', audience: 'students', publish_at: new Date() }], []];
      if (sql.startsWith('SELECT u.id FROM users u')) return [[{ id: 1 }, { id: 2 }], []];
      if (sql.startsWith('SELECT s.user_id AS studentUserId')) return [[{ studentUserId: 21, studentNumber: 'ST-21', sectionName: 'Blue', yearName: '2026–2027' }], []];
      if (sql.startsWith('SELECT DISTINCT t.user_id')) return [[{ userId: 31 }], []];
      if (sql.startsWith("SELECT id FROM users WHERE role = 'admin'")) return [[{ id: 1 }], []];
      if (sql.startsWith('SELECT a.teacher_id')) return [[{ teacherUserId: 31, teacherActive: 1, section_id: 4, academic_year_id: 2,
        subjectName: 'Science', sectionName: 'Blue', yearName: '2026–2027', day_of_week: 'Monday', start_time: '09:00:00', end_time: '10:00:00', is_active: 1 }], []];
      if (sql.startsWith('SELECT DISTINCT s.user_id')) return [[{ userId: 21 }], []];
      if (sql.startsWith('INSERT IGNORE INTO notifications')) {
        const [userId, title, message, type, eventKey] = params;
        eventRows.set(`${userId}:${eventKey}`, { userId, title, message, type, eventKey });
        return [{ affectedRows: 1 }, []];
      }
      if (sql.startsWith('INSERT INTO announcement_notification_dispatches')) { dispatchedAnnouncements.add(params[0]); return [{ affectedRows: 1 }, []]; }
      throw new Error(`Unhandled event test query: ${sql}`);
    } };
    await notifyAnnouncement(eventExecutor, 50);
    await notifyAnnouncement(eventExecutor, 50);
    assert.deepEqual([...eventRows.values()].filter((row) => row.type === 'announcement').map((row) => row.userId), [1, 2], 'published student announcements notify admins and students only, once');
    await notifyEnrollment(eventExecutor, { id: 61, sectionId: 4, academicYearId: 2, status: 'enrolled' });
    assert.ok(eventRows.has('21:enrollment:61'), 'student enrollment event is created');
    assert.ok(eventRows.has('31:enrollment:61'), 'assigned teacher enrollment event is created');
    assert.ok(eventRows.has('1:enrollment:61'), 'admin enrollment activity is created');
    await notifySchedule(eventExecutor, { id: 71 }, 'schedule:71:change:1');
    assert.ok(eventRows.has('31:schedule:71:change:1'), 'assigned teacher schedule event is created');
    assert.ok(eventRows.has('21:schedule:71:change:1'), 'enrolled student schedule event is created');

    const rows = [
      { id: 15, user_id: 1, title: 'Newest', message: 'Latest event', type: 'grade', is_read: 0, created_at: new Date(), read_at: null },
      { id: 14, user_id: 1, title: 'Older', message: 'Earlier event', type: 'announcement', is_read: 0, created_at: new Date(), read_at: null },
      { id: 13, user_id: 2, title: 'Private', message: 'Another user', type: 'grade', is_read: 0, created_at: new Date(), read_at: null }
    ];
    const fakePool = { async execute(sql, params) {
      if (sql.includes('COUNT(*) AS unreadCount')) return [[{ unreadCount: rows.filter((r) => r.user_id === params[0] && !r.is_read).length }], []];
      if (sql.startsWith('SELECT id, title, message')) {
        const [userId, maybeCursor, limit] = params.length === 3 ? params : [params[0], null, params[1]];
        const matches = rows.filter((r) => r.user_id === userId && (maybeCursor == null || r.id < maybeCursor)).sort((a,b) => b.id-a.id).slice(0, limit);
        return [matches, []];
      }
      if (sql.startsWith('UPDATE notifications SET is_read = 1') && sql.includes('WHERE id = ? AND user_id = ?')) {
        const row = rows.find((r) => r.id === params[0] && r.user_id === params[1]);
        if (row) { row.is_read = 1; row.read_at = new Date(); }
        return [{ affectedRows: row ? 1 : 0 }, []];
      }
      if (sql.startsWith('SELECT id FROM notifications WHERE id = ? AND user_id = ?')) return [rows.filter((r) => r.id === params[0] && r.user_id === params[1]), []];
      if (sql.startsWith('UPDATE notifications SET is_read = 1')) {
        let affectedRows = 0;
        for (const row of rows) if (row.user_id === params[0] && !row.is_read) { row.is_read = 1; row.read_at = new Date(); affectedRows++; }
        return [{ affectedRows }, []];
      }
      throw new Error(`Unhandled test query: ${sql}`);
    } };

    const app = express();
    app.use((req, _res, next) => { const raw = req.get('x-test-user'); req.session = raw ? { user: { id: Number(raw), role: req.get('x-test-role') || 'student' } } : {}; next(); });
    const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Sign in.' });
    registerNotificationRoutes(app, fakePool, requireAuth);
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const get = (path, user) => fetch(`${base}${path}`, { headers: user ? { 'x-test-user': String(user) } : {} });
    const page = await get('/api/notifications?limit=1', 1);
    assert.equal(page.status, 200);
    const pageBody = await page.json();
    assert.equal(pageBody.items.length, 1);
    assert.equal(pageBody.items[0].id, 15);
    assert.equal(pageBody.hasMore, true);
    const older = await (await get(`/api/notifications?limit=1&beforeId=${pageBody.nextBeforeId}`, 1)).json();
    assert.equal(older.items[0].id, 14, 'pagination returns older notifications');
    const hidden = await get('/api/notifications', 2);
    assert.deepEqual((await hidden.json()).items.map((row) => row.id), [13], 'each user sees only their own notifications');
    const denied = await get('/api/notifications');
    assert.equal(denied.status, 401, 'notification routes require authentication');
    const crossUserRead = await fetch(`${base}/api/notifications/13/read`, { method: 'POST', headers: { 'x-test-user': '1' } });
    assert.equal(crossUserRead.status, 404, 'users cannot mark another user notification as read');
    const singleRead = await fetch(`${base}/api/notifications/15/read`, { method: 'POST', headers: { 'x-test-user': '1' } });
    assert.equal(singleRead.status, 200);
    const count = await (await get('/api/notifications/unread-count', 1)).json();
    assert.equal(count.unreadCount, 1, 'unread count is scoped and refreshed');
    const allRead = await fetch(`${base}/api/notifications/read-all`, { method: 'POST', headers: { 'x-test-user': '1' } });
    assert.equal((await allRead.json()).updated, 1, 'mark all affects only the signed-in user unread rows');
    assert.equal((await (await get('/api/notifications/unread-count', 1)).json()).unreadCount, 0);
    console.log('Phase 9 checks passed: schema metadata, announcement/enrollment/schedule event delivery, idempotent creation, pagination, unread counts, mark-read actions, authentication, and ownership. Existing database records were not changed.');
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
  }
}

main().catch((error) => { console.error(`Phase 9 check failed: ${error.message}`); process.exitCode = 1; });
