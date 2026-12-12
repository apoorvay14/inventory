const originalDemoFlag = process.env.ENABLE_NAIVE_DEMO;
const originalAdminKey = process.env.ADMIN_API_KEY;
process.env.ENABLE_NAIVE_DEMO = 'true';
process.env.ADMIN_API_KEY = 'naive-test-admin-key';

const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');

let sku;

beforeAll(async () => {
  sku = `NAIVE-${Date.now()}-${Math.random().toString(16).slice(2)}`;
});

afterAll(async () => {
  if (sku) {
    await pool.query(
      'DELETE FROM stock_naive WHERE product_id IN (SELECT id FROM products WHERE sku = $1)',
      [sku],
    );
    await pool.query(
      'DELETE FROM stock WHERE product_id IN (SELECT id FROM products WHERE sku = $1)',
      [sku],
    );
    await pool.query('DELETE FROM products WHERE sku = $1', [sku]);
  }
  if (originalDemoFlag === undefined) delete process.env.ENABLE_NAIVE_DEMO;
  else process.env.ENABLE_NAIVE_DEMO = originalDemoFlag;
  if (originalAdminKey === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = originalAdminKey;
  await pool.end();
});

test('runs the intentionally unsafe reservation against the demo stock table', async () => {
  const created = await request(app)
    .post('/admin/products')
    .set('X-Admin-Key', 'naive-test-admin-key')
    .send({ sku, name: 'Naive demo', priceCents: 500, initialStock: 2 });
  const response = await request(app)
    .post('/naive/reservations')
    .send({ productId: created.body.id, quantity: 1 });

  expect(created.status).toBe(201);
  expect(response.status).toBe(201);
  expect(response.body).toEqual({ ok: true, productId: created.body.id, quantity: 1 });
});
