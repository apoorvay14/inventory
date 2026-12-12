const app = require('./app');
const config = require('./config');
const { pool } = require('./db');
const pino = require('pino');
const { startSweeper } = require('./services/sweeper');

const logger = pino();
const stopSweeper = startSweeper(logger);
const server = app.listen(config.port, () => {
  console.log(`Inventory API listening on port ${config.port}`);
});

async function shutdown() {
  stopSweeper();
  server.close(async (error) => {
    if (error) {
      console.error('HTTP server shutdown failed', error);
      process.exitCode = 1;
    }

    try {
      await pool.end();
    } catch (poolError) {
      console.error('Database pool shutdown failed', poolError);
      process.exitCode = 1;
    }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
