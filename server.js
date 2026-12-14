const express = require('express');
const path = require('path');
const crypto = require('crypto');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const { pool, checkDatabaseConnection } = require('./db');
const { registerAcademicRoutes } = require('./routes/academic');
const { registerPhase5Routes } = require('./routes/phase5');
const { registerAttendanceRoutes } = require('./routes/attendance');
const { registerReportRoutes } = require('./routes/reports');
const { registerNotificationRoutes } = require('./routes/notifications');
const { registerAdminRoutes } = require('./routes/admin');
const { startNotificationJobs, setNotificationsEnabled } = require('./lib/notifications');
const { writeAudit } = require('./lib/audit');
require('dotenv').config();

const app = express();
app.locals.maintenanceMode = false;
const port = Number(process.env.PORT) || 3000;
const sessionSecret = process.env.SESSION_SECRET;

// Railway terminates HTTPS at its proxy and forwards HTTP to the container.
// Trust the single proxy hop so secure session cookies work in production.
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1);

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error('Set SESSION_SECRET to a random value with at least 32 characters in .env.');
}

app.use(express.json());
app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

async function requireAuth(request, response, next) {
  if (!request.session.user) {
    return response.status(401).json({ error: 'Please sign in to continue.' });
  }

  try {
    const [users] = await pool.execute('SELECT is_active AS isActive, role FROM users WHERE id = ? LIMIT 1', [request.session.user.id]);
    if (!users[0] || !users[0].isActive) {
      return request.session.destroy(() => {
        response.clearCookie('connect.sid', { httpOnly: true, sameSite: 'strict' });
        response.status(401).json({ error: 'This account is inactive. Please contact an administrator.' });
      });
    }
    request.session.user.role = users[0].role;
    if (app.locals.maintenanceMode && users[0].role !== 'admin') return response.status(503).json({ error: 'CampusHub is in maintenance mode. Please try again later.' });
    next();
  } catch (error) {
    next(error);
  }
}

const failedLoginAttempts = new Map();
const LOGIN_ATTEMPT_LIMIT = 5;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function loginAttemptKey(request, email) {
  const identifierHash = crypto.createHash('sha256').update(email).digest('hex');
  return `${request.ip}:${identifierHash}`;
}

function attemptBucket(key) {
  const now = Date.now();
  let bucket = failedLoginAttempts.get(key);
  if (!bucket || bucket.resetAt <= now) { bucket = { count: 0, resetAt: now + LOGIN_WINDOW_MS }; failedLoginAttempts.set(key, bucket); }
  if (failedLoginAttempts.size > 10000) for (const [entry, value] of failedLoginAttempts) if (value.resetAt <= now) failedLoginAttempts.delete(entry);
  return bucket;
}

function requireRole(role) {
  return (request, response, next) => {
    if (request.session.user?.role !== role) {
      return response.status(403).json({ error: 'You do not have access to this page.' });
    }

    next();
  };
}

function validatePerson(body = {}, type, requirePassword) {
  const data = {
    fullName: typeof body.fullName === 'string' ? body.fullName.trim() : '',
    email: typeof body.email === 'string' ? body.email.trim().toLowerCase() : '',
    password: typeof body.password === 'string' ? body.password : '',
    identifier: typeof body.identifier === 'string' ? body.identifier.trim() : '',
    birthDate: typeof body.birthDate === 'string' ? body.birthDate.trim() : '',
    phone: typeof body.phone === 'string' ? body.phone.trim() : '',
    address: typeof body.address === 'string' ? body.address.trim() : '',
    department: typeof body.department === 'string' ? body.department.trim() : ''
  };

  if (data.fullName.length < 2 || data.fullName.length > 120) return { error: 'Enter a name between 2 and 120 characters.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email) || data.email.length > 254) return { error: 'Enter a valid email address.' };
  if (requirePassword && (data.password.length < 10 || Buffer.byteLength(data.password, 'utf8') > 72)) return { error: 'Password must be 10–72 bytes long.' };
  if (!/^[A-Za-z0-9_-]{2,32}$/.test(data.identifier)) return { error: type === 'student' ? 'Student number must be 2–32 letters, numbers, dashes, or underscores.' : 'Employee number must be 2–32 letters, numbers, dashes, or underscores.' };
  if (data.phone.length > 32) return { error: 'Phone number must be 32 characters or fewer.' };
  if (type === 'student' && data.address.length > 255) return { error: 'Address must be 255 characters or fewer.' };
  if (type === 'teacher' && data.department.length > 120) return { error: 'Department must be 120 characters or fewer.' };

  if (data.birthDate) {
    const date = new Date(`${data.birthDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.birthDate) || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== data.birthDate) {
      return { error: 'Enter a valid date of birth.' };
    }
  }

  return { data };
}

async function inTransaction(callback) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await callback(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

function handlePeopleError(error, response, next) {
  if (error.code === 'ER_DUP_ENTRY') {
    return response.status(409).json({ error: 'That email or identification number is already in use.' });
  }
  next(error);
}

function addPeopleRoutes(type) {
  const table = type === 'student' ? 'students' : 'teachers';
  const numberColumn = type === 'student' ? 'student_number' : 'employee_number';
  const profileColumns = type === 'student'
    ? 'p.student_number AS identifier, p.birth_date AS birthDate, p.phone, p.address'
    : 'p.employee_number AS identifier, p.department, p.phone';

  app.get(`/api/admin/${table}`, requireAuth, requireRole('admin'), async (request, response, next) => {
    const search = typeof request.query.search === 'string' ? request.query.search.trim().slice(0, 100) : '';
    const like = `%${search}%`;
    try {
      const [rows] = await pool.execute(
        `SELECT p.id, p.${numberColumn} AS identifier, u.full_name AS fullName, u.email, u.is_active AS isActive
         FROM ${table} p JOIN users u ON u.id = p.user_id
         WHERE u.full_name LIKE ? OR u.email LIKE ? OR p.${numberColumn} LIKE ?
         ORDER BY u.full_name`,
        [like, like, like]
      );
      response.json({ people: rows });
    } catch (error) {
      next(error);
    }
  });

  app.get(`/api/admin/${table}/:id`, requireAuth, requireRole('admin'), async (request, response, next) => {
    try {
      const [rows] = await pool.execute(
        `SELECT p.id, u.full_name AS fullName, u.email, u.is_active AS isActive, ${profileColumns}
         FROM ${table} p JOIN users u ON u.id = p.user_id WHERE p.id = ? LIMIT 1`,
        [request.params.id]
      );
      if (!rows[0]) return response.status(404).json({ error: 'Record not found.' });
      response.json({ person: rows[0] });
    } catch (error) {
      next(error);
    }
  });

  app.post(`/api/admin/${table}`, requireAuth, requireRole('admin'), async (request, response, next) => {
    const validation = validatePerson(request.body, type, true);
    if (validation.error) return response.status(400).json({ error: validation.error });
    const { data } = validation;
    const passwordHash = await bcrypt.hash(data.password, 12);

    try {
      const id = await inTransaction(async (connection) => {
        const [userResult] = await connection.execute(
          'INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)',
          [data.fullName, data.email, passwordHash, type]
        );
        if (type === 'student') {
          await connection.execute(
            'INSERT INTO students (user_id, student_number, birth_date, phone, address) VALUES (?, ?, ?, ?, ?)',
            [userResult.insertId, data.identifier, data.birthDate || null, data.phone || null, data.address || null]
          );
        } else {
          await connection.execute(
            'INSERT INTO teachers (user_id, employee_number, department, phone) VALUES (?, ?, ?, ?)',
            [userResult.insertId, data.identifier, data.department || null, data.phone || null]
          );
        }
        await writeAudit(connection, { userId: request.session.user.id, action: `${type}.created`, recordType: 'user', recordId: userResult.insertId, details: { role: type }, ipAddress: request.ip });
        return userResult.insertId;
      });
      response.status(201).json({ id, message: `${type === 'student' ? 'Student' : 'Teacher'} added.` });
    } catch (error) {
      handlePeopleError(error, response, next);
    }
  });

  app.put(`/api/admin/${table}/:id`, requireAuth, requireRole('admin'), async (request, response, next) => {
    const validation = validatePerson(request.body, type, false);
    if (validation.error) return response.status(400).json({ error: validation.error });
    const { data } = validation;

    try {
      const found = await inTransaction(async (connection) => {
        const [records] = await connection.execute(`SELECT user_id FROM ${table} WHERE id = ? FOR UPDATE`, [request.params.id]);
        if (!records[0]) return false;
        await connection.execute('UPDATE users SET full_name = ?, email = ? WHERE id = ? AND role = ?', [data.fullName, data.email, records[0].user_id, type]);
        if (type === 'student') {
          await connection.execute(
            'UPDATE students SET student_number = ?, birth_date = ?, phone = ?, address = ? WHERE id = ?',
            [data.identifier, data.birthDate || null, data.phone || null, data.address || null, request.params.id]
          );
        } else {
          await connection.execute(
            'UPDATE teachers SET employee_number = ?, department = ?, phone = ? WHERE id = ?',
            [data.identifier, data.department || null, data.phone || null, request.params.id]
          );
        }
        await writeAudit(connection, { userId: request.session.user.id, action: `${type}.updated`, recordType: type, recordId: Number(request.params.id), details: { profileUpdated: true }, ipAddress: request.ip });
        return true;
      });
      if (!found) return response.status(404).json({ error: 'Record not found.' });
      response.json({ message: `${type === 'student' ? 'Student' : 'Teacher'} updated.` });
    } catch (error) {
      handlePeopleError(error, response, next);
    }
  });

  app.patch(`/api/admin/${table}/:id/status`, requireAuth, requireRole('admin'), async (request, response, next) => {
    if (typeof request.body?.isActive !== 'boolean') return response.status(400).json({ error: 'Choose an active status.' });
    try {
      const changed = await inTransaction(async (connection) => {
        const [records] = await connection.execute(`SELECT user_id, is_active AS isActive FROM ${table} JOIN users ON users.id = ${table}.user_id WHERE ${table}.id = ? AND users.role = ? FOR UPDATE`, [request.params.id, type]);
        if (!records[0]) return false;
        await connection.execute('UPDATE users SET is_active = ? WHERE id = ? AND role = ?', [request.body.isActive, records[0].user_id, type]);
        if (Boolean(records[0].isActive) !== request.body.isActive) await writeAudit(connection, { userId: request.session.user.id, action: `${type}.${request.body.isActive ? 'activated' : 'deactivated'}`, recordType: type, recordId: Number(request.params.id), details: { isActive: request.body.isActive }, ipAddress: request.ip });
        return true;
      });
      if (!changed) return response.status(404).json({ error: 'Record not found.' });
      response.json({ message: `${type === 'student' ? 'Student' : 'Teacher'} status updated.` });
    } catch (error) {
      next(error);
    }
  });
}

addPeopleRoutes('student');
addPeopleRoutes('teacher');
registerAcademicRoutes(app, pool, requireAuth, requireRole, inTransaction);
registerPhase5Routes(app, pool, requireAuth, requireRole, inTransaction);
registerAttendanceRoutes(app, pool, requireAuth, requireRole, inTransaction);
registerReportRoutes(app, pool, requireAuth, requireRole);
registerNotificationRoutes(app, pool, requireAuth);
registerAdminRoutes(app, pool, requireAuth, requireRole, inTransaction);

app.get('/api/teacher/profile', requireAuth, requireRole('teacher'), async (request, response, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT u.full_name AS fullName, u.email, u.is_active AS isActive, t.employee_number AS employeeNumber, t.department, t.phone
       FROM teachers t JOIN users u ON u.id = t.user_id WHERE u.id = ? LIMIT 1`,
      [request.session.user.id]
    );
    if (!rows[0]) return response.status(404).json({ error: 'Teacher profile not found.' });
    response.json({ profile: rows[0] });
  } catch (error) {
    next(error);
  }
});

app.get('/api/teacher/students', requireAuth, requireRole('teacher'), async (request, response, next) => {
  try {
    const [students] = await pool.execute(
      `SELECT DISTINCT s.id, s.student_number AS studentNumber, u.full_name AS fullName,
              sec.section_name AS sectionName, sub.subject_name AS subjectName, y.year_name AS yearName
       FROM teachers t JOIN teacher_subject_assignments a ON a.teacher_id = t.id AND a.status = 'active'
       JOIN sections sec ON sec.id = a.section_id JOIN subjects sub ON sub.id = a.subject_id
       JOIN academic_years y ON y.id = a.academic_year_id
       JOIN student_enrollments e ON e.section_id = sec.id AND e.academic_year_id = a.academic_year_id AND e.status = 'enrolled'
       JOIN students s ON s.id = e.student_id JOIN users u ON u.id = s.user_id AND u.is_active = 1
       WHERE t.user_id = ? ORDER BY sec.section_name, u.full_name`,
      [request.session.user.id]
    );
    response.json({ available: true, students, message: students.length ? '' : 'No students are assigned to your classes yet.' });
  } catch (error) {
    next(error);
  }
});

app.get('/api/student/profile', requireAuth, requireRole('student'), async (request, response, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT u.full_name AS fullName, u.email, u.is_active AS isActive, s.student_number AS studentNumber,
              s.birth_date AS birthDate, s.phone, s.address
       FROM students s JOIN users u ON u.id = s.user_id WHERE u.id = ? LIMIT 1`,
      [request.session.user.id]
    );
    if (!rows[0]) return response.status(404).json({ error: 'Student profile not found.' });
    response.json({ profile: rows[0] });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (request, response, next) => {
  const body = request.body || {};
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !password || Buffer.byteLength(password, 'utf8') > 72) {
    return response.status(400).json({ error: 'Enter a valid email and password.' });
  }

  const attemptKey = loginAttemptKey(request, email);
  const bucket = attemptBucket(attemptKey);
  if (bucket.count >= LOGIN_ATTEMPT_LIMIT) return response.status(429).json({ error: 'Too many sign-in attempts. Please wait 15 minutes and try again.' });

  try {
    const [users] = await pool.execute(
      'SELECT id, full_name, email, password_hash, role FROM users WHERE email = ? AND is_active = 1 LIMIT 1',
      [email]
    );
    const user = users[0];

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      bucket.count += 1;
      await writeAudit(pool, { action: 'auth.login.failed', ipAddress: request.ip });
      return response.status(401).json({ error: 'Email or password is incorrect.' });
    }

    await new Promise((resolve, reject) => {
      request.session.regenerate((error) => error ? reject(error) : resolve());
    });

    request.session.user = {
      id: user.id,
      fullName: user.full_name,
      email: user.email,
      role: user.role
    };

    await new Promise((resolve, reject) => {
      request.session.save((error) => error ? reject(error) : resolve());
    });

    failedLoginAttempts.delete(attemptKey);
    await writeAudit(pool, { userId: user.id, action: 'auth.login.succeeded', recordType: 'user', recordId: user.id, ipAddress: request.ip });

    response.json({ user: request.session.user });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/logout', requireAuth, (request, response, next) => {
  const userId = request.session.user.id;
  writeAudit(pool, { userId, action: 'auth.logout', recordType: 'user', recordId: userId, ipAddress: request.ip })
    .then(() => request.session.destroy((error) => {
      if (error) return next(error);
      response.clearCookie('connect.sid', { httpOnly: true, sameSite: 'strict' });
      response.json({ message: 'You have signed out.' });
    })).catch(next);
});

app.get('/api/auth/me', requireAuth, (request, response) => {
  response.json({ user: request.session.user });
});

const dashboardContent = {
  admin: {
    message: 'Manage the school information and accounts from one place.',
    sections: ['Students', 'Teachers', 'Sections and subjects', 'Announcements']
  },
  teacher: {
    message: 'Your teaching tools and assigned class information.',
    sections: ['My classes', 'Attendance', 'Student grades', 'Announcements']
  },
  student: {
    message: 'Your personal academic information at a glance.',
    sections: ['My profile', 'My grades', 'Class schedule', 'Attendance', 'Announcements']
  }
};

for (const role of ['admin', 'teacher', 'student']) {
  app.get(`/api/dashboard/${role}`, requireAuth, requireRole(role), (request, response) => {
    response.json(dashboardContent[role]);
  });
}

app.get('/dashboard', requireAuth, (_request, response) => {
  response.redirect(`/dashboard/${_request.session.user.role}`);
});

for (const role of ['admin', 'teacher', 'student']) {
  app.get(`/dashboard/${role}`, requireAuth, requireRole(role), (_request, response) => {
    response.sendFile(path.join(__dirname, 'views', 'dashboard.html'));
  });
}

app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', etag: true, lastModified: true }));
app.use('/vendor/html5-qrcode', express.static(path.join(__dirname, 'node_modules', 'html5-qrcode'), { maxAge: '7d', immutable: true }));

app.get('/api/health', (_request, response) => {
  response.json({ status: 'ok', application: 'CampusHub' });
});

async function startServer() {
  try {
    const databaseName = await checkDatabaseConnection();
    console.log(`Connected to PostgreSQL database: ${databaseName}`);
    const [settings] = await pool.execute("SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('maintenance_mode','notifications_enabled')");
    const config = Object.fromEntries(settings.map((row) => [row.setting_key, row.setting_value]));
    app.locals.maintenanceMode = config.maintenance_mode === '1';
    setNotificationsEnabled(config.notifications_enabled !== '0');
    startNotificationJobs(pool);

    app.listen(port, () => {
      console.log(`CampusHub is running at http://localhost:${port}`);
    });
  } catch (error) {
    console.error(`Could not connect to PostgreSQL: ${error.message}`);
    process.exitCode = 1;
  }
}

app.use((error, _request, response, _next) => {
  console.error(`Request failed: ${error.message}`);
  response.status(500).json({ error: 'Something went wrong. Please try again.' });
});

startServer();
