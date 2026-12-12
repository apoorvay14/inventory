jest.mock('../src/db', () => ({
  pool: { query: jest.fn() },
}));

const request = require('supertest');
const app = require('../src/app');
const { pool } = require('../src/db');

describe('GET /health', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  test('returns healthy when PostgreSQL responds', async () => {
    pool.query.mockResolvedValue({ rows: [{ '?column?': 1 }] });

    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok', db: 'ok' });
  });

  test('returns unavailable when PostgreSQL cannot be reached', async () => {
    pool.query.mockRejectedValue(new Error('database unavailable'));

    const response = await request(app).get('/health');

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: 'error', db: 'unavailable' });
  });
});
