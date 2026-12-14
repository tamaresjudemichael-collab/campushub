# Local Docker setup

CampusHub runs in Docker with PostgreSQL. The first startup creates a new, blank schema and all application tables. It does not import `campushub.sql` or connect to XAMPP/MariaDB.

1. Install Docker Desktop and start it.
2. If `.env` does not exist, copy `.env.example` to `.env`. If it already exists, keep it and set `SESSION_SECRET` to a random value of at least 32 characters. Compose uses `PG_DB_USER`, `PG_DB_PASSWORD`, and `PG_DB_NAME` for PostgreSQL; local defaults work, but choose a private password before sharing the machine or deploying.
3. From the project directory, run:

   ```powershell
   docker compose up --build -d
   docker compose logs -f app
   ```

4. When the logs report that CampusHub is running, create the first administrator in an interactive terminal:

   ```powershell
   docker compose exec app npm run create-admin
   ```

5. Open `http://localhost:3000`.

The PostgreSQL data is kept in the `campushub_pgdata` Docker volume and survives container recreation. The application initializes missing tables each time it starts. PostgreSQL is also exposed on `localhost:5432` for local database tools. Backups from the administrator panel use PostgreSQL `pg_dump` and `psql`.

To stop the services while keeping the database, run `docker compose down`. Do not remove the `campushub_pgdata` volume unless you intend to erase the database.

## Before production

- Set private database credentials and a long random `SESSION_SECRET` using a secrets manager or protected environment file.
- Configure HTTPS, a persistent Express session store, shared rate limiting, CSRF protections, monitoring, firewall rules, and protected off-host backups.
- Review the backup and restore process against an isolated PostgreSQL database before relying on it.
- Do not use the development Compose password defaults for a network-accessible installation.

## Deploy to Railway

Railway deploys this project from its Git repository and automatically builds the root `Dockerfile`. Connect the repository to a Railway project; set the service root directory to `/` if Railway asks for it.

1. Add a **PostgreSQL** service to the Railway project. It starts with its own new database. Do not import the old MySQL dump if you want to begin with an empty database.
2. In the CampusHub service's **Variables**, add these values:

   ```text
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   SESSION_SECRET=<a long random secret, at least 32 characters>
   APP_TIME_ZONE=Asia/Manila
   ATTENDANCE_LATE_GRACE_MINUTES=15
   ```

   If your database service has a different name, replace `Postgres` in the reference with that service's exact name. Railway provides the app's `PORT` automatically. The container startup runs the database setup scripts against the blank database before starting the web app.
3. Set the CampusHub service's healthcheck path to `/api/health`, then deploy. After deployment, generate a public domain in the service's **Settings → Networking**.
4. Create the initial administrator from a terminal with the Railway CLI linked to the CampusHub service: `railway ssh -- npm run create-admin`. Use a strong unique password. Railway SSH requires a registered SSH key.
5. If administrators will create database backups in CampusHub, attach a Railway Volume to the app at `/app/private/backups`. Without a volume, backup files in the container filesystem do not persist across deployments. Railway PostgreSQL manages its own data persistence separately.

The deployment guide uses Railway dashboard settings instead of a `railway.toml` file: Railway currently marks Config as Code as deprecated and says new services cannot opt into it. See Railway's [PostgreSQL guide](https://docs.railway.com/databases/postgresql), [service guide](https://docs.railway.com/services), and [Config as Code notice](https://docs.railway.com/config-as-code).
