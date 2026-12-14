const bcrypt = require('bcryptjs');
const { writeAudit } = require('../lib/audit');
const { createBackup, listBackups, readManifest, restoreBackup, databaseConfig } = require('../lib/backups');
const { setNotificationsEnabled } = require('../lib/notifications');

function positiveId(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result > 0 ? result : null;
}

function sendFailure(error, res, next) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'This record already exists.' });
  next(error);
}

function registerAdminRoutes(app, pool, requireAuth, requireRole, inTransaction) {
  const admin = [requireAuth, requireRole('admin')];

  app.get('/api/admin/users', ...admin, async (req, res, next) => {
    const page = req.query.page == null ? 1 : Number(req.query.page);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000) return res.status(400).json({ error: 'Choose a valid user page.' });
    const params = [];
    let where = '';
    if (search) { where = 'WHERE full_name LIKE ? OR email LIKE ?'; params.push(`%${search}%`, `%${search}%`); }
    try {
      const [[count]] = await pool.execute(`SELECT COUNT(*) AS total FROM users ${where}`, params);
      const [items] = await pool.execute(`SELECT id, full_name AS fullName, email, role, is_active AS isActive, created_at AS createdAt
        FROM users ${where} ORDER BY id DESC LIMIT 25 OFFSET ?`, [...params, (page - 1) * 25]);
      res.json({ items, page, pageSize: 25, total: Number(count.total) });
    } catch (error) { next(error); }
  });

  app.patch('/api/admin/users/:id/status', ...admin, async (req, res, next) => {
    const userId = positiveId(req.params.id);
    const isActive = req.body?.isActive;
    if (!userId || typeof isActive !== 'boolean') return res.status(400).json({ error: 'Choose a valid account status.' });
    if (userId === req.session.user.id && !isActive) return res.status(409).json({ error: 'You cannot deactivate your own administrator account.' });
    try {
      const changed = await inTransaction(async (connection) => {
        const [users] = await connection.execute('SELECT id, role, is_active AS isActive FROM users WHERE id = ? FOR UPDATE', [userId]);
        const user = users[0];
        if (!user) return false;
        if (user.role === 'admin' && user.isActive && !isActive) {
          const [activeAdmins] = await connection.execute("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 FOR UPDATE");
          if (activeAdmins.length <= 1) throw Object.assign(new Error('The last active administrator cannot be deactivated.'), { status: 409 });
        }
        await connection.execute('UPDATE users SET is_active = ? WHERE id = ?', [isActive, userId]);
        if (Boolean(user.isActive) !== isActive) await writeAudit(connection, { userId: req.session.user.id, action: isActive ? 'user.activated' : 'user.deactivated', recordType: 'user', recordId: userId, details: { role: user.role, isActive }, ipAddress: req.ip });
        return true;
      });
      if (!changed) return res.status(404).json({ error: 'User not found.' });
      res.json({ message: `Account ${isActive ? 'activated' : 'deactivated'}.` });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.patch('/api/admin/users/:id/role', ...admin, async (req, res, next) => {
    const userId = positiveId(req.params.id);
    const role = req.body?.role;
    if (!userId || !['admin', 'teacher', 'student'].includes(role)) return res.status(400).json({ error: 'Choose a valid role.' });
    if (userId === req.session.user.id) return res.status(409).json({ error: 'You cannot change your own role.' });
    try {
      const changed = await inTransaction(async (connection) => {
        const [users] = await connection.execute('SELECT id, role, is_active AS isActive FROM users WHERE id = ? FOR UPDATE', [userId]);
        const user = users[0];
        if (!user) return false;
        if (user.role === role) return true;
        if (user.role === 'admin' && user.isActive && role !== 'admin') {
          const [activeAdmins] = await connection.execute("SELECT id FROM users WHERE role = 'admin' AND is_active = 1 FOR UPDATE");
          if (activeAdmins.length <= 1) throw Object.assign(new Error('The last active administrator cannot be reassigned.'), { status: 409 });
        }
        if (role === 'student' || role === 'teacher') {
          const table = role === 'student' ? 'students' : 'teachers';
          const [profiles] = await connection.execute(`SELECT id FROM ${table} WHERE user_id = ? LIMIT 1`, [userId]);
          if (!profiles[0]) throw Object.assign(new Error(`This user has no ${role} profile. Create the profile before assigning this role.`), { status: 409 });
        }
        await connection.execute('UPDATE users SET role = ? WHERE id = ?', [role, userId]);
        await writeAudit(connection, { userId: req.session.user.id, action: 'user.role_changed', recordType: 'user', recordId: userId, details: { previousRole: user.role, newRole: role }, ipAddress: req.ip });
        return true;
      });
      if (!changed) return res.status(404).json({ error: 'User not found.' });
      res.json({ message: 'User role updated.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.get('/api/admin/audit-logs', ...admin, async (req, res, next) => {
    const rawLimit = req.query.limit == null ? 50 : Number(req.query.limit);
    const beforeId = req.query.beforeId == null ? null : positiveId(req.query.beforeId);
    const userId = req.query.userId == null ? null : positiveId(req.query.userId);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100 || (req.query.beforeId != null && !beforeId) || (req.query.userId != null && !userId)) return res.status(400).json({ error: 'Choose valid audit log filters.' });
    const filters = [];
    const params = [];
    if (beforeId) { filters.push('l.id < ?'); params.push(beforeId); }
    if (userId) { filters.push('l.user_id = ?'); params.push(userId); }
    if (typeof req.query.action === 'string' && req.query.action.trim()) { filters.push('l.action LIKE ?'); params.push(`${req.query.action.trim().slice(0, 80)}%`); }
    const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
    try {
      const [rows] = await pool.execute(`SELECT l.id, l.user_id AS userId, u.full_name AS userName, l.action,
        l.record_type AS recordType, l.record_id AS recordId, l.details, l.ip_address AS ipAddress, l.created_at AS createdAt
        FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id ${where}
        ORDER BY l.id DESC LIMIT ?`, [...params, rawLimit + 1]);
      const hasMore = rows.length > rawLimit;
      const items = rows.slice(0, rawLimit).map((row) => ({ ...row, details: typeof row.details === 'string' ? JSON.parse(row.details) : row.details }));
      res.json({ items, hasMore, nextBeforeId: hasMore ? items.at(-1).id : null });
    } catch (error) { next(error); }
  });

  app.get('/api/admin/system-settings', ...admin, async (_req, res, next) => {
    try {
      const [[rows], [years]] = await Promise.all([
        pool.execute('SELECT setting_key AS settingKey, setting_value AS settingValue, updated_at AS updatedAt FROM system_settings ORDER BY setting_key'),
        pool.execute("SELECT id, year_name AS yearName FROM academic_years WHERE status = 'active' ORDER BY start_date DESC")
      ]);
      const settings = Object.fromEntries(rows.map((row) => [row.settingKey, row.settingValue]));
      res.json({ settings, academicYears: years });
    } catch (error) { next(error); }
  });

  app.get('/api/config/public', async (_req, res, next) => {
    try {
      const [rows] = await pool.execute("SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('institution_name','system_name')");
      const config = Object.fromEntries(rows.map((row) => [row.setting_key, row.setting_value]));
      if (!config.institution_name || config.institution_name === 'CampusHub Institution') config.institution_name = 'Occidental Mindoro State University';
      res.json({ config });
    } catch (error) { next(error); }
  });

  app.put('/api/admin/system-settings', ...admin, async (req, res, next) => {
    const body = req.body || {};
    const institutionName = typeof body.institutionName === 'string' ? body.institutionName.trim() : '';
    const systemName = typeof body.systemName === 'string' ? body.systemName.trim() : '';
    const threshold = Number(body.attendanceLateThreshold);
    const maintenance = body.maintenanceMode;
    const notificationsEnabled = body.notificationsEnabled;
    const yearId = body.defaultAcademicYearId === '' || body.defaultAcademicYearId == null ? null : positiveId(body.defaultAcademicYearId);
    if (institutionName.length < 2 || institutionName.length > 120 || systemName.length < 2 || systemName.length > 80 || !Number.isInteger(threshold) || threshold < 0 || threshold > 180 || typeof maintenance !== 'boolean' || typeof notificationsEnabled !== 'boolean' || (body.defaultAcademicYearId != null && body.defaultAcademicYearId !== '' && !yearId)) return res.status(400).json({ error: 'Check the institution name, system name, active academic year, attendance threshold, and notification settings.' });
    try {
      await inTransaction(async (connection) => {
        if (yearId) {
          const [years] = await connection.execute("SELECT id FROM academic_years WHERE id = ? AND status = 'active' FOR UPDATE", [yearId]);
          if (!years[0]) throw Object.assign(new Error('The default academic year must be active.'), { status: 400 });
        }
        const values = [
          ['institution_name', institutionName], ['system_name', systemName], ['default_academic_year_id', yearId ? String(yearId) : ''],
          ['attendance_late_threshold', String(threshold)], ['maintenance_mode', maintenance ? '1' : '0'], ['notifications_enabled', notificationsEnabled ? '1' : '0']
        ];
        for (const [key, value] of values) await connection.execute(`INSERT INTO system_settings (setting_key, setting_value, updated_by_user_id)
          VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by_user_id = VALUES(updated_by_user_id)`, [key, value, req.session.user.id]);
        await writeAudit(connection, { userId: req.session.user.id, action: 'system.settings_changed', recordType: 'system_settings', details: { keys: values.map(([key]) => key), maintenanceMode: maintenance }, ipAddress: req.ip });
      });
      app.locals.maintenanceMode = maintenance;
      setNotificationsEnabled(notificationsEnabled);
      res.json({ message: 'System settings updated.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.get('/api/admin/backups', ...admin, async (_req, res, next) => {
    try { res.json({ items: await listBackups() }); } catch (error) { next(error); }
  });

  app.post('/api/admin/backups', ...admin, async (req, res, next) => {
    try {
      const manifest = await createBackup(req.session.user.id);
      await writeAudit(pool, { userId: req.session.user.id, action: 'backup.created', recordType: 'backup', details: { fileName: manifest.fileName, byteSize: manifest.byteSize }, ipAddress: req.ip });
      res.status(201).json({ backup: { fileName: manifest.fileName, createdAt: manifest.createdAt, byteSize: manifest.byteSize }, message: 'Backup created.' });
    } catch (error) { sendFailure(error, res, next); }
  });

  app.get('/api/admin/backups/:name/download', ...admin, async (req, res, next) => {
    try {
      const { filePath, manifest } = await readManifest(req.params.name);
      await writeAudit(pool, { userId: req.session.user.id, action: 'backup.downloaded', recordType: 'backup', details: { fileName: manifest.fileName }, ipAddress: req.ip });
      res.download(filePath, manifest.fileName);
    } catch (error) { sendFailure(error, res, next); }
  });

  app.post('/api/admin/backups/:name/restore', ...admin, async (req, res, next) => {
    const config = databaseConfig();
    if (req.body?.confirmText !== `RESTORE ${config.database}` || typeof req.body?.password !== 'string' || !req.body.password || req.body.password.length > 72) return res.status(400).json({ error: `Type RESTORE ${config.database} and enter your current administrator password to continue.` });
    try {
      const [users] = await pool.execute("SELECT password_hash FROM users WHERE id = ? AND role = 'admin' AND is_active = 1", [req.session.user.id]);
      if (!users[0] || !(await bcrypt.compare(req.body.password, users[0].password_hash))) return res.status(403).json({ error: 'Administrator password is incorrect.' });
      const { manifest } = await readManifest(req.params.name);
      await writeAudit(pool, { userId: req.session.user.id, action: 'backup.restore_started', recordType: 'backup', details: { fileName: manifest.fileName, database: manifest.database }, ipAddress: req.ip });
      await restoreBackup(req.params.name);
      await writeAudit(pool, { userId: req.session.user.id, action: 'backup.restored', recordType: 'backup', details: { fileName: manifest.fileName, database: manifest.database }, ipAddress: req.ip });
      res.json({ message: 'Restore completed. Sign in again if your account changed in the backup.' });
    } catch (error) { sendFailure(error, res, next); }
  });
}

module.exports = { registerAdminRoutes };
