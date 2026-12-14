# Deployment Preparation

This document prepares a deployment; it does not deploy CampusHub. Obtain approval before publishing or connecting this project to a live school database.

## Local XAMPP run

1. Start Apache/MySQL in XAMPP (CampusHub itself uses Node for HTTP).
2. In PowerShell, from the project directory:

   ```powershell
   Copy-Item .env.example .env   # only if .env does not already exist
   npm install
   ```

3. Edit `.env` with the local database connection and set a random session secret (at least 32 characters). Do not share `.env` or commit it.
4. Run additive setup scripts only when preparing a database that needs those tables. Setup scripts preserve existing rows:

   ```powershell
   npm run setup-phase9
   npm run setup-phase10
   ```

5. Run the application with `npm start`, then open `http://localhost:3000`.
6. Run automated checks with `npm run test-phase11`. Database checks need the local XAMPP MySQL service running.

## Production checklist

- Use a supported Node.js release and a production MySQL/MariaDB instance. Confirm the database name, schema version, backups, and restore plan before startup.
- Set `NODE_ENV=production`, a long random `SESSION_SECRET`, and least-privilege database credentials in the host's secret manager or environment. Never place secrets in frontend files or source control.
- Configure HTTPS before enabling camera use. Production cookies use the `secure` flag when `NODE_ENV=production`; configure trusted proxy behavior if TLS terminates at a reverse proxy.
- Set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME`. Configure `MYSQLDUMP_PATH` and `MYSQL_PATH` if the host does not use XAMPP defaults.
- Store `private/backups` on protected storage outside the public web root, restrict filesystem access, and define an off-host backup retention policy. Verify backups and practice restoration on an isolated database first.
- Configure process supervision, log rotation, monitoring, firewall rules, database network access, and an HTTPS certificate. Review reverse proxy headers and request size limits.
- The current sign-in rate limiter is in-memory and per application process; replace it with shared rate limiting before running multiple instances. The session store is also the default Express MemoryStore; configure a persistent production session store before deployment.
- SameSite session cookies are enabled, but there is no dedicated CSRF token/origin validation middleware. Add and test a production CSRF defense before exposing state-changing routes to the public Internet.
- Run `npm run test-phase11`, then perform browser checks with admin, teacher, and student accounts on desktop and mobile. Verify built-in and external cameras and HTTPS on the actual target host.
- Do not deploy until the system owner approves the target host, database, credentials, backup, and release window.

## Backup and restore

Create backups from the administrator **Backups** panel. The generated SQL and checksum manifest are stored under `private/backups`, which is excluded from Git and is not served by Express. Keep this directory access-controlled. The restore API requires an administrator, their current password, the exact `RESTORE <database>` phrase, and a browser confirmation. Test restoration only against an isolated database such as `campushub_test`; do not use the development or production database for destructive restore testing.
