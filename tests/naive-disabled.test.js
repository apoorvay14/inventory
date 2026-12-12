const originalDemoFlag = process.env.ENABLE_NAIVE_DEMO;
process.env.ENABLE_NAIVE_DEMO = 'false';

const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');

afterAll(async () => {
  if (originalDemoFlag === undefined) delete process.env.ENABLE_NAIVE_DEMO;
  else process.env.ENABLE_NAIVE_DEMO = originalDemoFlag;
  await pool.end();
});

test('hides the naive endpoint unless the demo flag is enabled', async () => {
  const response = await request(app)
    .post('/naive/reservations')
    .send({ productId: 1, quantity: 1 });

  expect(response.status).toBe(404);
  expect(response.body.error.code).toBe('NOT_FOUND');
});
