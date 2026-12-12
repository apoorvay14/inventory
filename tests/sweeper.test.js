const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');
const { runSweeperOnce } = require('../src/services/sweeper');
const { assertInventoryInvariants } = require('./helpers/invariants');

const adminKey = 'test-admin-key';
const originalAdminKey = process.env.ADMIN_API_KEY;
const createdSkus = [];

function uniqueSku() {
  const sku = `SWEEP-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  createdSkus.push(sku);
  return sku;
}

async function createProduct(initialStock) {
  const sku = uniqueSku();
  const response = await request(app)
    .post('/admin/products')
    .set('X-Admin-Key', adminKey)
    .send({ sku, name: 'Sweeper test', priceCents: 500, initialStock });
  expect(response.status).toBe(201);
  return response.body;
}

async function createHold(productId, key) {
  const response = await request(app)
    .post('/reservations')
    .set('Idempotency-Key', key)
    .send({ productId, quantity: 1 });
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

describe('expired reservation sweeper', () => {
  test('releases expired holds without touching live holds', async () => {
    const product = await createProduct(5);
    const expired = await createHold(product.id, 'sweeper-expired');
    const live = await createHold(product.id, 'sweeper-live');
    await pool.query(
      `UPDATE reservations
       SET expires_at = CASE
         WHEN id = $1 THEN clock_timestamp() - interval '1 second'
         ELSE clock_timestamp() + interval '1 hour'
       END
       WHERE id IN ($1, $2)`,
      [expired.id, live.id],
    );

    const result = await runSweeperOnce();
    const state = await pool.query(
      `SELECT s.reserved,
              SUM(CASE WHEN r.status = 'HELD' THEN r.quantity ELSE 0 END)::int AS held,
              COUNT(*) FILTER (WHERE r.status = 'EXPIRED')::int AS expired
       FROM stock s
       JOIN reservations r ON r.product_id = s.product_id
       WHERE s.product_id = $1
       GROUP BY s.reserved`,
      [product.id],
    );

    expect(result).toEqual({ reservationsExpired: 1, stockRowsUpdated: 1 });
    expect(state.rows[0]).toEqual({ reserved: 1, held: 1, expired: 1 });
  });

  test('two sweepers do not release the same expired hold twice', async () => {
    const product = await createProduct(2);
    const hold = await createHold(product.id, 'sweeper-parallel');
    await pool.query(
      "UPDATE reservations SET expires_at = clock_timestamp() - interval '1 second' WHERE id = $1",
      [hold.id],
    );

    const results = await Promise.all([runSweeperOnce(), runSweeperOnce()]);
    const state = await pool.query(
      `SELECT s.reserved, r.status
       FROM stock s
       JOIN reservations r ON r.product_id = s.product_id
       WHERE s.product_id = $1`,
      [product.id],
    );

    expect(results.reduce((total, result) => total + result.reservationsExpired, 0)).toBe(1);
    expect(state.rows[0]).toEqual({ reserved: 0, status: 'EXPIRED' });
  });
});
