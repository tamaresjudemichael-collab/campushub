function positiveId(value) {
  if (!/^\d+$/.test(String(value ?? ''))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function registerNotificationRoutes(app, pool, requireAuth) {
  app.get('/api/notifications/unread-count', requireAuth, async (req, res, next) => {
    try {
      const [[row]] = await pool.execute('SELECT COUNT(*) AS unreadCount FROM notifications WHERE user_id = ? AND is_read = 0 AND available_at <= CURRENT_TIMESTAMP', [req.session.user.id]);
      res.json({ unreadCount: Number(row.unreadCount) });
    } catch (error) { next(error); }
  });

  app.get('/api/notifications', requireAuth, async (req, res, next) => {
    const rawLimit = req.query.limit == null ? 20 : Number(req.query.limit);
    const beforeId = req.query.beforeId == null ? null : positiveId(req.query.beforeId);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100 || (req.query.beforeId != null && !beforeId)) return res.status(400).json({ error: 'Choose a valid notification page.' });
    try {
      const params = [req.session.user.id];
      const cursor = beforeId ? 'AND id < ?' : '';
      if (beforeId) params.push(beforeId);
      params.push(rawLimit + 1);
      const [rows] = await pool.execute(`SELECT id, title, message, type, related_record_type AS relatedRecordType,
        related_record_id AS relatedRecordId, is_read AS isRead, created_at AS createdAt, read_at AS readAt
        FROM notifications WHERE user_id = ? AND available_at <= CURRENT_TIMESTAMP ${cursor}
        ORDER BY id DESC LIMIT ?`, params);
      const hasMore = rows.length > rawLimit;
      const items = rows.slice(0, rawLimit);
      res.json({ items, hasMore, nextBeforeId: hasMore ? items.at(-1).id : null });
    } catch (error) { next(error); }
  });

  app.post('/api/notifications/:id/read', requireAuth, async (req, res, next) => {
    const notificationId = positiveId(req.params.id);
    if (!notificationId) return res.status(400).json({ error: 'Choose a valid notification.' });
    try {
      const [result] = await pool.execute(`UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
        WHERE id = ? AND user_id = ? AND available_at <= CURRENT_TIMESTAMP`, [notificationId, req.session.user.id]);
      if (!result.affectedRows) {
        const [rows] = await pool.execute('SELECT id FROM notifications WHERE id = ? AND user_id = ? AND available_at <= CURRENT_TIMESTAMP', [notificationId, req.session.user.id]);
        if (!rows[0]) return res.status(404).json({ error: 'Notification not found.' });
      }
      res.json({ message: 'Notification marked as read.' });
    } catch (error) { next(error); }
  });

  app.post('/api/notifications/read-all', requireAuth, async (req, res, next) => {
    try {
      const [result] = await pool.execute(`UPDATE notifications SET is_read = 1, read_at = COALESCE(read_at, CURRENT_TIMESTAMP)
        WHERE user_id = ? AND is_read = 0 AND available_at <= CURRENT_TIMESTAMP`, [req.session.user.id]);
      res.json({ updated: result.affectedRows });
    } catch (error) { next(error); }
  });
}

module.exports = { registerNotificationRoutes };
