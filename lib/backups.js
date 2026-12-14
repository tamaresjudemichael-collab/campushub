const crypto = require('crypto');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { spawn } = require('child_process');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const backupDirectory = path.resolve(__dirname, '..', 'private', 'backups');
const BACKUP_NAME = /^campushub-\d{8}T\d{6}Z-[a-f0-9]{8}\.sql$/;

function safeBackupPath(name) {
  if (typeof name !== 'string' || !BACKUP_NAME.test(name) || path.basename(name) !== name) throw Object.assign(new Error('Choose a valid backup file.'), { status: 400 });
  const filePath = path.resolve(backupDirectory, name);
  if (!filePath.startsWith(`${backupDirectory}${path.sep}`)) throw Object.assign(new Error('Choose a valid backup file.'), { status: 400 });
  return filePath;
}

function databaseConfig() {
  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'campushub'
  };
}

function clientEnvironment(config) {
  const env = { ...process.env };
  delete env.MYSQL_PWD;
  if (config.password) env.MYSQL_PWD = config.password;
  return env;
}

function commandArgs(config, dump) {
  const common = [`--host=${config.host}`, `--port=${config.port}`, `--user=${config.user}`];
  return dump ? [...common, '--single-transaction', '--routines', '--triggers', '--hex-blob', '--databases', config.database]
    : [...common, `--database=${config.database}`];
}

function fileName() {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return `campushub-${stamp}-${crypto.randomBytes(4).toString('hex')}.sql`;
}

async function createBackup(createdBy) {
  const config = databaseConfig();
  const tool = process.env.MYSQLDUMP_PATH || 'C:\\xampp\\mysql\\bin\\mysqldump.exe';
  await fsp.mkdir(backupDirectory, { recursive: true });
  const name = fileName();
  const filePath = safeBackupPath(name);
  const child = spawn(tool, commandArgs(config, true), { env: clientEnvironment(config), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const hash = crypto.createHash('sha256');
  let stderr = '';
  child.stderr.on('data', (chunk) => { if (stderr.length < 4000) stderr += chunk.toString('utf8'); });
  const hashing = new Transform({ transform(chunk, _encoding, callback) { hash.update(chunk); callback(null, chunk); } });
  const output = fs.createWriteStream(filePath, { flags: 'wx', mode: 0o600 });
  try {
    const exitCode = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    const [, code] = await Promise.all([pipeline(child.stdout, hashing, output), exitCode]);
    if (code !== 0) throw new Error(stderr.trim() || `mysqldump exited with code ${code}.`);
    const stat = await fsp.stat(filePath);
    if (stat.size < 100) throw new Error('The database backup output was unexpectedly small.');
    const manifest = { fileName: name, database: config.database, createdAt: new Date().toISOString(), createdBy, byteSize: stat.size, sha256: hash.digest('hex') };
    const manifestPath = `${filePath}.json`;
    const temporaryPath = `${manifestPath}.tmp`;
    await fsp.writeFile(temporaryPath, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    await fsp.rename(temporaryPath, manifestPath);
    return manifest;
  } catch (error) {
    child.kill();
    await fsp.rm(filePath, { force: true }).catch(() => {});
    throw error;
  }
}

async function readManifest(name) {
  const filePath = safeBackupPath(name);
  const manifest = JSON.parse(await fsp.readFile(`${filePath}.json`, 'utf8'));
  if (manifest.fileName !== name || manifest.database !== databaseConfig().database || !Number.isSafeInteger(manifest.byteSize) || !/^[a-f0-9]{64}$/.test(manifest.sha256)) {
    throw Object.assign(new Error('This backup metadata is invalid.'), { status: 400 });
  }
  const stat = await fsp.stat(filePath);
  if (!stat.isFile() || stat.size !== manifest.byteSize || stat.size < 100) throw Object.assign(new Error('The backup file is missing or has changed.'), { status: 400 });
  return { filePath, manifest };
}

async function listBackups() {
  await fsp.mkdir(backupDirectory, { recursive: true });
  const names = await fsp.readdir(backupDirectory);
  const items = [];
  for (const entry of names.filter((item) => item.endsWith('.sql.json'))) {
    const name = entry.slice(0, -5);
    if (!BACKUP_NAME.test(name)) continue;
    try {
      const { manifest } = await readManifest(name);
      items.push({ fileName: name, database: manifest.database, createdAt: manifest.createdAt, createdBy: manifest.createdBy, byteSize: manifest.byteSize, sha256: manifest.sha256 });
    } catch {}
  }
  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function verifyBackup(name) {
  const { filePath, manifest } = await readManifest(name);
  const hash = crypto.createHash('sha256');
  let prefix = Buffer.alloc(0);
  await pipeline(fs.createReadStream(filePath), new Transform({ transform(chunk, _encoding, callback) {
    hash.update(chunk);
    if (prefix.length < 1024 * 1024) prefix = Buffer.concat([prefix, chunk.subarray(0, 1024 * 1024 - prefix.length)]);
    callback(null, chunk);
  } }), new Transform({ transform(_chunk, _encoding, callback) { callback(); } }));
  if (hash.digest('hex') !== manifest.sha256) throw Object.assign(new Error('Backup checksum validation failed.'), { status: 400 });
  const header = prefix.toString('utf8');
  if (!/(?:MySQL|MariaDB) dump/i.test(header) || !header.includes(`Database: ${manifest.database}`)) throw Object.assign(new Error('Backup content validation failed.'), { status: 400 });
  return { filePath, manifest };
}

async function restoreBackup(name) {
  const { filePath, manifest } = await verifyBackup(name);
  const config = databaseConfig();
  const tool = process.env.MYSQL_PATH || 'C:\\xampp\\mysql\\bin\\mysql.exe';
  const child = spawn(tool, commandArgs(config, false), { env: clientEnvironment(config), windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk) => { if (stderr.length < 4000) stderr += chunk.toString('utf8'); });
  try {
    const exitCode = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) => resolve(code));
    });
    await pipeline(fs.createReadStream(filePath), child.stdin);
    const code = await exitCode;
    if (code !== 0) throw new Error(stderr.trim() || `mysql restore exited with code ${code}.`);
    return manifest;
  } catch (error) {
    child.kill();
    throw error;
  }
}

module.exports = { backupDirectory, safeBackupPath, createBackup, readManifest, listBackups, verifyBackup, restoreBackup, databaseConfig };
