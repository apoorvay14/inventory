const { pool } = require('../db');
const config = require('../config');

const SWEEP_SQL = `
  WITH expired AS (
    UPDATE reservations
    SET status = 'EXPIRED', updated_at = now()
    WHERE id IN (
      SELECT id
      FROM reservations
      WHERE status = 'HELD' AND expires_at <= now()
      ORDER BY expires_at
      LIMIT 500
      FOR UPDATE SKIP LOCKED
    )
    RETURNING product_id, quantity
  ),
  released AS (
    UPDATE stock s
    SET reserved = s.reserved - e.quantity, updated_at = now()
    FROM (
      SELECT product_id, SUM(quantity)::int AS quantity
      FROM expired
      GROUP BY product_id
    ) e
    WHERE s.product_id = e.product_id
    RETURNING s.product_id
  )
  SELECT
    (SELECT COUNT(*)::int FROM expired) AS reservations_expired,
    (SELECT COUNT(*)::int FROM released) AS stock_rows_updated
`;

async function runSweeperOnce() {
  const result = await pool.query(SWEEP_SQL);
  return {
    reservationsExpired: result.rows[0].reservations_expired,
    stockRowsUpdated: result.rows[0].stock_rows_updated,
  };
}

function startSweeper(log) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;

    try {
      const result = await runSweeperOnce();
      if (result.reservationsExpired > 0) {
        log.info(result, 'released expired holds');
      }
    } catch (error) {
      if (error.code === '40P01' || error.code === '40001') {
        log.warn({ err: error }, 'sweeper will retry on the next tick');
      } else {
        log.error({ err: error }, 'sweeper failed');
      }
    } finally {
      running = false;
    }
  }, config.sweepIntervalMs);

  return () => clearInterval(timer);
}

module.exports = { runSweeperOnce, startSweeper };
