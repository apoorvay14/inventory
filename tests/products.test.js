const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');
const { assertInventoryInvariants } = require('./helpers/invariants');

const adminKey = 'test-admin-key';
const originalAdminKey = process.env.ADMIN_API_KEY;
const createdSkus = [];

function uniqueSku() {
  const sku = `TEST-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  createdSkus.push(sku);
  return sku;
}

async function createProduct(overrides = {}) {
  const sku = uniqueSku();
  const response = await request(app)
    .post('/admin/products')
    .set('X-Admin-Key', adminKey)
    .send({
      sku,
      name: 'Test product',
      priceCents: 1250,
      initialStock: 4,
      ...overrides,
    });

  return { sku, response };
}

beforeAll(() => {
  process.env.ADMIN_API_KEY = adminKey;
});

afterEach(async () => {
  if (createdSkus.length === 0) return;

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

describe('product API', () => {
  test('creates a product with its initial stock in one transaction', async () => {
    const { sku, response } = await createProduct({ initialStock: 6 });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      sku,
      name: 'Test product',
      priceCents: 1250,
      onHand: 6,
      reserved: 0,
      available: 6,
    });
    expect(response.headers['x-request-id']).toBeTruthy();

    const stock = await pool.query(
      'SELECT on_hand, reserved FROM stock WHERE product_id = $1',
      [response.body.id],
    );
    expect(stock.rows[0]).toEqual({ on_hand: 6, reserved: 0 });
  });

  test('lists and fetches products with current availability', async () => {
    const { response: created } = await createProduct({ initialStock: 3 });

    const restock = await request(app)
      .post(`/admin/products/${created.body.id}/restock`)
      .set('X-Admin-Key', adminKey)
      .send({ quantity: 2 });
    const list = await request(app).get('/products');
    const detail = await request(app).get(`/products/${created.body.id}`);

    expect(restock.status).toBe(200);
    expect(restock.body).toMatchObject({ onHand: 5, reserved: 0, available: 5 });
    expect(list.status).toBe(200);
    expect(list.body).toContainEqual(expect.objectContaining({
      id: created.body.id,
      available: 5,
    }));
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ id: created.body.id, available: 5 });
  });

  test('rejects a duplicate SKU with a conflict response', async () => {
    const { sku, response: first } = await createProduct();
    const duplicate = await request(app)
      .post('/admin/products')
      .set('X-Admin-Key', adminKey)
      .send({ sku, name: 'Duplicate', priceCents: 1, initialStock: 1 });

    expect(first.status).toBe(201);
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('DUPLICATE_SKU');
  });

  test('returns a consistent validation error for invalid product input', async () => {
    const response = await request(app)
      .post('/admin/products')
      .set('X-Admin-Key', adminKey)
      .send({ sku: '', name: 'Invalid', priceCents: -1, initialStock: 1 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('returns not found for an unknown product', async () => {
    const response = await request(app).get('/products/999999999');

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe('NOT_FOUND');
  });

  test('rejects absent and incorrect admin keys', async () => {
    const missing = await request(app)
      .post('/admin/products')
      .send({ sku: uniqueSku(), name: 'No key', priceCents: 1, initialStock: 1 });
    const incorrect = await request(app)
      .post('/admin/products')
      .set('X-Admin-Key', 'wrong-key')
      .send({ sku: uniqueSku(), name: 'Wrong key', priceCents: 1, initialStock: 1 });

    expect(missing.status).toBe(401);
    expect(incorrect.status).toBe(401);
    expect(missing.body.error.code).toBe('UNAUTHORIZED');
    expect(incorrect.body.error.code).toBe('UNAUTHORIZED');
  });
});
