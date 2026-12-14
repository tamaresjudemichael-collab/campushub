const { checkDatabaseConnection, pool } = require('../db');

async function main() {
  try {
    const databaseName = await checkDatabaseConnection();
    console.log(`PostgreSQL connection successful. Database: ${databaseName}`);
  } catch (error) {
    console.error(`PostgreSQL connection failed: ${error.message}`);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
