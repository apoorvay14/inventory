const { pool } = require('../../src/db');

async function assertInventoryInvariants() {
  const [stock, held, orders] = await Promise.all([
    pool.query('SELECT * FROM stock WHERE on_hand < 0 OR reserved < 0 OR reserved > on_hand'),
    pool.query(
      `SELECT s.product_id
       FROM stock s
       LEFT JOIN reservations r
         ON r.product_id = s.product_id AND r.status = 'HELD'
       GROUP BY s.product_id, s.reserved
       HAVING s.reserved <> COALESCE(SUM(r.quantity), 0)`,
    ),
    pool.query(
      `SELECT r.id
       FROM reservations r
       LEFT JOIN orders o ON o.reservation_id = r.id
       WHERE (r.status = 'CONFIRMED') <> (o.id IS NOT NULL)`,
    ),
  ]);

  if (stock.rowCount || held.rowCount || orders.rowCount) {
    throw new Error(JSON.stringify({
      stockViolations: stock.rows,
      heldReservationViolations: held.rows,
      orderViolations: orders.rows,
    }));
  }
}

module.exports = { assertInventoryInvariants };
