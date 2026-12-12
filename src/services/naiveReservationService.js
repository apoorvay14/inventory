const { pool } = require('../db');
const { AppError } = require('../errors');

async function reserveNaively({ productId, quantity }) {
  const result = await pool.query(
    `SELECT on_hand - reserved AS available
     FROM stock_naive
     WHERE product_id = $1`,
    [productId],
  );
  if (result.rowCount === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Product not found');
  }
  if (result.rows[0].available < quantity) {
    throw new AppError(409, 'INSUFFICIENT_STOCK', 'Not enough stock available');
  }

  // Deliberate check-then-act race for the local demo only.
  await pool.query(
    'UPDATE stock_naive SET reserved = reserved + $2 WHERE product_id = $1',
    [productId, quantity],
  );
  return { ok: true, productId, quantity };
}

module.exports = { reserveNaively };
