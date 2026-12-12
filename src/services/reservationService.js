const { pool, withTransaction } = require('../db');
const { AppError } = require('../errors');
const config = require('../config');

function toReservation(row) {
  return {
    id: row.id,
    productId: row.product_id,
    quantity: row.quantity,
    status: row.status,
    expiresAt: row.expires_at,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toOrder(row) {
  return {
    id: row.id,
    reservationId: row.reservation_id,
    productId: row.product_id,
    quantity: row.quantity,
    totalCents: row.total_cents,
    createdAt: row.created_at,
  };
}

async function findByKey(key) {
  const result = await pool.query(
    'SELECT * FROM reservations WHERE idempotency_key = $1',
    [key],
  );
  return result.rowCount === 0 ? null : toReservation(result.rows[0]);
}

function replay(existing, productId, quantity) {
  if (existing.productId !== productId || existing.quantity !== quantity) {
    throw new AppError(
      422,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency key was used with a different request',
    );
  }
  return { reservation: existing, replay: true };
}

async function reserve({ productId, quantity, idempotencyKey }) {
  if (idempotencyKey) {
    const existing = await findByKey(idempotencyKey);
    if (existing) return replay(existing, productId, quantity);
  }

  try {
    return await withTransaction(async (client) => {
      const update = await client.query(
        `UPDATE stock
         SET reserved = reserved + $2, updated_at = now()
         WHERE product_id = $1 AND on_hand - reserved >= $2`,
        [productId, quantity],
      );

      if (update.rowCount === 0) {
        if (idempotencyKey) {
          const existing = await client.query(
            'SELECT * FROM reservations WHERE idempotency_key = $1',
            [idempotencyKey],
          );
          if (existing.rowCount > 0) {
            return replay(toReservation(existing.rows[0]), productId, quantity);
          }
        }

        const product = await client.query(
          'SELECT 1 FROM products WHERE id = $1',
          [productId],
        );
        if (product.rowCount === 0) {
          throw new AppError(404, 'NOT_FOUND', 'Product not found');
        }
        throw new AppError(409, 'INSUFFICIENT_STOCK', 'Not enough stock available');
      }

      const result = await client.query(
        `INSERT INTO reservations
           (product_id, quantity, status, expires_at, idempotency_key)
         VALUES ($1, $2, 'HELD', now() + $3::int * interval '1 second', $4)
         RETURNING *`,
        [productId, quantity, config.holdSeconds, idempotencyKey || null],
      );
      return { reservation: toReservation(result.rows[0]), replay: false };
    });
  } catch (error) {
    if (error.code === '23505' && idempotencyKey) {
      const existing = await findByKey(idempotencyKey);
      if (existing) return replay(existing, productId, quantity);
    }
    throw error;
  }
}

async function getReservation(id) {
  const result = await pool.query(
    'SELECT * FROM reservations WHERE id = $1',
    [id],
  );
  if (result.rowCount === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
  }
  return toReservation(result.rows[0]);
}

async function confirm(id) {
  const outcome = await withTransaction(async (client) => {
    const result = await client.query(
      'SELECT * FROM reservations WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (result.rowCount === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    }

    const reservation = result.rows[0];
    if (reservation.status === 'CONFIRMED') {
      const existingOrder = await client.query(
        'SELECT * FROM orders WHERE reservation_id = $1',
        [id],
      );
      if (existingOrder.rowCount !== 1) {
        throw new AppError(500, 'INTERNAL', 'Confirmed reservation has no order');
      }
      return { order: toOrder(existingOrder.rows[0]) };
    }
    if (reservation.status !== 'HELD') {
      throw new AppError(409, 'INVALID_STATE', `Reservation is ${reservation.status}`);
    }

    const expiry = await client.query(
      'SELECT expires_at <= clock_timestamp() AS is_expired FROM reservations WHERE id = $1',
      [id],
    );
    if (expiry.rows[0].is_expired) {
      await client.query(
        "UPDATE reservations SET status = 'EXPIRED', updated_at = now() WHERE id = $1",
        [id],
      );
      const released = await client.query(
        `UPDATE stock SET reserved = reserved - $2, updated_at = now()
         WHERE product_id = $1 AND reserved >= $2`,
        [reservation.product_id, reservation.quantity],
      );
      if (released.rowCount !== 1) {
        throw new Error('Expired reservation stock could not be released');
      }
      return { expired: true };
    }

    const stockUpdate = await client.query(
      `UPDATE stock
       SET on_hand = on_hand - $2, reserved = reserved - $2, updated_at = now()
       WHERE product_id = $1 AND on_hand >= $2 AND reserved >= $2`,
      [reservation.product_id, reservation.quantity],
    );
    if (stockUpdate.rowCount !== 1) {
      throw new Error('Confirmed reservation stock could not be deducted');
    }

    await client.query(
      "UPDATE reservations SET status = 'CONFIRMED', updated_at = now() WHERE id = $1",
      [id],
    );
    const orderResult = await client.query(
      `INSERT INTO orders (reservation_id, product_id, quantity, total_cents)
       SELECT $1, $2, $3::integer, $3::integer::bigint * price_cents::bigint
       FROM products WHERE id = $2
       RETURNING *`,
      [id, reservation.product_id, reservation.quantity],
    );
    if (orderResult.rowCount !== 1) {
      throw new Error('Order could not be created for reservation');
    }
    return { order: toOrder(orderResult.rows[0]) };
  });

  if (outcome.expired) {
    throw new AppError(410, 'RESERVATION_EXPIRED', 'The hold has expired');
  }
  return outcome.order;
}

async function cancel(id) {
  return withTransaction(async (client) => {
    const result = await client.query(
      'SELECT * FROM reservations WHERE id = $1 FOR UPDATE',
      [id],
    );
    if (result.rowCount === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Reservation not found');
    }

    const reservation = result.rows[0];
    if (reservation.status === 'CONFIRMED') {
      throw new AppError(409, 'INVALID_STATE', 'Confirmed reservations cannot be cancelled');
    }
    if (reservation.status !== 'HELD') {
      return toReservation(reservation);
    }

    const released = await client.query(
      `UPDATE stock SET reserved = reserved - $2, updated_at = now()
       WHERE product_id = $1 AND reserved >= $2`,
      [reservation.product_id, reservation.quantity],
    );
    if (released.rowCount !== 1) {
      throw new Error('Cancelled reservation stock could not be released');
    }
    const cancelled = await client.query(
      "UPDATE reservations SET status = 'CANCELLED', updated_at = now() WHERE id = $1 RETURNING *",
      [id],
    );
    return toReservation(cancelled.rows[0]);
  });
}

async function getOrder(id) {
  const result = await pool.query(
    'SELECT * FROM orders WHERE id = $1',
    [id],
  );
  if (result.rowCount === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Order not found');
  }
  return toOrder(result.rows[0]);
}

module.exports = {
  reserve,
  getReservation,
  confirm,
  cancel,
  getOrder,
};
