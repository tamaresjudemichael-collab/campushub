const mysql = require('mysql2/promise');
require('dotenv').config();

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'campushub',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

async function checkDatabaseConnection() {
  const connection = await pool.getConnection();

  try {
    const [rows] = await connection.query('SELECT DATABASE() AS databaseName');
    return rows[0].databaseName;
  } finally {
    connection.release();
  }
}

module.exports = { pool, checkDatabaseConnection };
