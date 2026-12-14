const SENSITIVE_KEY = /password|session|token|secret|credential|hash|api.?key/i;

function safeDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) continue;
    if (entry == null || ['string', 'number', 'boolean'].includes(typeof entry)) result[key] = entry;
  }
  return JSON.stringify(result).length <= 2000 ? result : { truncated: true };
}

async function writeAudit(connection, { userId = null, action, recordType = null, recordId = null, details = null, ipAddress = null }) {
  await connection.execute(`INSERT INTO audit_logs (user_id, action, record_type, record_id, details, ip_address)
    VALUES (?, ?, ?, ?, ?, ?)`, [userId, action, recordType, recordId, details ? JSON.stringify(safeDetails(details)) : null,
    typeof ipAddress === 'string' ? ipAddress.slice(0, 45) : null]);
}

module.exports = { writeAudit, safeDetails };
