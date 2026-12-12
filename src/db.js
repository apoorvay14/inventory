const { Pool, types } = require('pg');
const config = require('./config');

types.setTypeParser(20, (value) => Number.parseInt(value, 10));

const pool = new Pool({
  connectionString: config.databaseUrl,
  max: config.poolMax,
});

async function withTransaction(callback) {
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      throw new AggregateError(
        [error, rollbackError],
        'Transaction and rollback both failed',
        { cause: rollbackError },
      );
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { pool, withTransaction };
