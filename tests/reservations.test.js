const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');
const { assertInventoryInvariants } = require('./helpers/invariants');

const adminKey = 'test-admin-key';
const originalAdminKey = process.env.ADMIN_API_KEY;
const createdSkus = [];

function uniqueSku() {
  const sku = `RESERVE-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  createdSkus.push(sku);
  return sku;
}

async function createProduct(initialStock) {
  const sku = uniqueSku();
  const response = await request(app)
    .post('/admin/products')
    .set('X-Admin-Key', adminKey)
    .send({ sku, name: 'Reservation test', priceCents: 500, initialStock });

  expect(response.status).toBe(201);
  return response.body;
}

beforeAll(() => {
  process.env.ADMIN_API_KEY = adminKey;
});

afterEach(async () => {
  if (createdSkus.length === 0) return;

  await pool.query(
    `DELETE FROM orders
     WHERE reservation_id IN (
       SELECT r.id FROM reservations r
       JOIN products p ON p.id = r.product_id
       WHERE p.sku = ANY($1::text[])
     )`,
    [createdSkus],
  );
  await pool.query(
    `DELETE FROM reservations
     WHERE product_id IN (SELECT id FROM products WHERE sku = ANY($1::text[]))`,
    [createdSkus],
  );
  await pool.query(
    `DELETE FROM stock
     WHERE product_id IN (SELECT id FROM products WHERE sku = ANY($1::text[]))`,
    [createdSkus],
  );
  await pool.query(
    `DELETE FROM stock_naive
     WHERE product_id IN (SELECT id FROM products WHERE sku = ANY($1::text[]))`,
    [createdSkus],
  );
  await pool.query('DELETE FROM products WHERE sku = ANY($1::text[])', [createdSkus]);
  createdSkus.length = 0;
  await assertInventoryInvariants();
});

afterAll(async () => {
  if (originalAdminKey === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = originalAdminKey;
  await pool.end();
});

describe('POST /reservations', () => {
  test('reserves available stock atomically', async () => {
    const product = await createProduct(4);
    const response = await request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-success')
      .send({ productId: product.id, quantity: 2 });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      productId: product.id,
      quantity: 2,
      status: 'HELD',
    });

    const stock = await pool.query(
      'SELECT on_hand, reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(stock.rows[0]).toEqual({ on_hand: 4, reserved: 2 });
  });

  test('rejects insufficient stock without changing the stock row', async () => {
    const product = await createProduct(1);
    const response = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 2 });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INSUFFICIENT_STOCK');

    const stock = await pool.query(
      'SELECT on_hand, reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(stock.rows[0]).toEqual({ on_hand: 1, reserved: 0 });
  });

  test('returns not found for an unknown product', async () => {
    const response = await request(app)
      .post('/reservations')
      .send({ productId: 999999999, quantity: 1 });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  test('rejects invalid reservation input', async () => {
    const response = await request(app)
      .post('/reservations')
      .send({ productId: 1, quantity: 0 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('replays the original reservation for the same key and payload', async () => {
    const product = await createProduct(3);
    const first = await request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-replay')
      .send({ productId: product.id, quantity: 2 });
    const replay = await request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-replay')
      .send({ productId: product.id, quantity: 2 });

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replay']).toBe('true');
    expect(replay.body.id).toBe(first.body.id);

    const stock = await pool.query(
      'SELECT reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(stock.rows[0].reserved).toBe(2);
  });

  test('rejects reuse of an idempotency key with a different payload', async () => {
    const product = await createProduct(4);
    const first = await request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-conflict')
      .send({ productId: product.id, quantity: 1 });
    const conflict = await request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-conflict')
      .send({ productId: product.id, quantity: 2 });

    expect(first.status).toBe(201);
    expect(conflict.status).toBe(422);
    expect(conflict.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  test('replays one-key requests racing for the last units', async () => {
    const product = await createProduct(1);
    const calls = Array.from({ length: 20 }, () => request(app)
      .post('/reservations')
      .set('Idempotency-Key', 'reserve-parallel')
      .send({ productId: product.id, quantity: 1 }));
    const results = await Promise.all(calls);

    expect(results.filter((result) => result.status === 201)).toHaveLength(1);
    expect(results.filter((result) => result.status === 200)).toHaveLength(19);
    expect(new Set(results.map((result) => result.body.id)).size).toBe(1);

    const state = await pool.query(
      `SELECT s.reserved, COUNT(r.id)::int AS reservations
       FROM stock s
       LEFT JOIN reservations r ON r.product_id = s.product_id
       WHERE s.product_id = $1
       GROUP BY s.reserved`,
      [product.id],
    );
    expect(state.rows[0]).toEqual({ reserved: 1, reservations: 1 });
  });

  test('confirms a hold, deducts stock, and returns the same order on retry', async () => {
    const product = await createProduct(4);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 2 });
    const first = await request(app).post(`/reservations/${hold.body.id}/confirm`);
    const second = await request(app).post(`/reservations/${hold.body.id}/confirm`);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(first.body).toMatchObject({
      reservationId: hold.body.id,
      productId: product.id,
      quantity: 2,
      totalCents: 1000,
    });

    const state = await pool.query(
      `SELECT s.on_hand, s.reserved, COUNT(o.id)::int AS orders
       FROM stock s
       LEFT JOIN orders o ON o.product_id = s.product_id
       WHERE s.product_id = $1
       GROUP BY s.on_hand, s.reserved`,
      [product.id],
    );
    expect(state.rows[0]).toEqual({ on_hand: 2, reserved: 0, orders: 1 });

    const fetched = await request(app).get(`/orders/${first.body.id}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.id).toBe(first.body.id);
    expect((await request(app).get(`/reservations/${hold.body.id}`)).body.status).toBe('CONFIRMED');
  });

  test('cancels a hold once and returns the unchanged result on retry', async () => {
    const product = await createProduct(3);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 2 });
    const first = await request(app).post(`/reservations/${hold.body.id}/cancel`);
    const second = await request(app).post(`/reservations/${hold.body.id}/cancel`);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.body.status).toBe('CANCELLED');
    expect(second.body.status).toBe('CANCELLED');
    const stock = await pool.query(
      'SELECT reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(stock.rows[0].reserved).toBe(0);
  });

  test('does not confirm a cancelled reservation', async () => {
    const product = await createProduct(2);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 1 });
    await request(app).post(`/reservations/${hold.body.id}/cancel`);
    const response = await request(app).post(`/reservations/${hold.body.id}/confirm`);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INVALID_STATE');
  });

  test('expires and releases a hold when confirmation arrives after expiry', async () => {
    const product = await createProduct(2);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 1 });
    await pool.query(
      "UPDATE reservations SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
      [hold.body.id],
    );
    const response = await request(app).post(`/reservations/${hold.body.id}/confirm`);

    expect(response.status).toBe(410);
    expect(response.body.error.code).toBe('RESERVATION_EXPIRED');
    const state = await pool.query(
      `SELECT s.reserved, r.status
       FROM stock s JOIN reservations r ON r.product_id = s.product_id
       WHERE s.product_id = $1`,
      [product.id],
    );
    expect(state.rows[0]).toEqual({ reserved: 0, status: 'EXPIRED' });
  });

  test('does not cancel a confirmed reservation', async () => {
    const product = await createProduct(2);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 1 });
    await request(app).post(`/reservations/${hold.body.id}/confirm`);
    const response = await request(app).post(`/reservations/${hold.body.id}/cancel`);

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe('INVALID_STATE');
  });

  test('confirms and cancels in parallel with exactly one state transition winning', async () => {
    const product = await createProduct(2);
    const hold = await request(app)
      .post('/reservations')
      .send({ productId: product.id, quantity: 1 });
    const [confirmed, cancelled] = await Promise.all([
      request(app).post(`/reservations/${hold.body.id}/confirm`),
      request(app).post(`/reservations/${hold.body.id}/cancel`),
    ]);

    expect([confirmed.status, cancelled.status].sort()).toEqual([200, 409]);
    const state = await pool.query(
      `SELECT r.status, s.on_hand, s.reserved, COUNT(o.id)::int AS orders
       FROM reservations r
       JOIN stock s ON s.product_id = r.product_id
       LEFT JOIN orders o ON o.reservation_id = r.id
       WHERE r.id = $1
       GROUP BY r.status, s.on_hand, s.reserved`,
      [hold.body.id],
    );
    if (state.rows[0].status === 'CONFIRMED') {
      expect(state.rows[0]).toMatchObject({ on_hand: 1, reserved: 0, orders: 1 });
    } else {
      expect(state.rows[0]).toMatchObject({ status: 'CANCELLED', on_hand: 2, reserved: 0, orders: 0 });
    }
  });

  test('allows exactly the available stock under 200 concurrent safe reservations', async () => {
    const product = await createProduct(50);
    const results = await Promise.all(Array.from({ length: 200 }, (_, index) => request(app)
      .post('/reservations')
      .set('Idempotency-Key', `concurrency-${product.id}-${index}`)
      .send({ productId: product.id, quantity: 1 })));

    expect(results.filter((result) => result.status === 201)).toHaveLength(50);
    expect(results.filter((result) => result.status === 409)).toHaveLength(150);
    const state = await pool.query(
      'SELECT on_hand, reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(state.rows[0]).toEqual({ on_hand: 50, reserved: 50 });
  });

  test('restocks atomically while reservations run in parallel', async () => {
    const product = await createProduct(50);
    const reserves = Array.from({ length: 100 }, (_, index) => request(app)
      .post('/reservations')
      .set('Idempotency-Key', `restock-race-${product.id}-${index}`)
      .send({ productId: product.id, quantity: 1 }));
    const restock = request(app)
      .post(`/admin/products/${product.id}/restock`)
      .set('X-Admin-Key', adminKey)
      .send({ quantity: 10 });
    const results = await Promise.all([...reserves, restock]);
    const accepted = results.slice(0, 100).filter((result) => result.status === 201).length;

    expect(results[100].status).toBe(200);
    expect(results[100].body.onHand).toBe(60);
    expect(accepted).toBeGreaterThanOrEqual(50);
    expect(accepted).toBeLessThanOrEqual(60);
    expect(results.slice(0, 100).filter((result) => result.status === 409)).toHaveLength(100 - accepted);
    const state = await pool.query(
      'SELECT on_hand, reserved FROM stock WHERE product_id = $1',
      [product.id],
    );
    expect(state.rows[0]).toEqual({ on_hand: 60, reserved: accepted });
  });
});
