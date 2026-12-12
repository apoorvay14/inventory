import http from 'k6/http';
import { check, fail } from 'k6';
import { Counter } from 'k6/metrics';

const baseUrl = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const adminKey = __ENV.ADMIN_API_KEY;
const initialStock = Number(__ENV.INITIAL_STOCK || 50);
const vus = Number(__ENV.VUS || 500);
const iterationsPerVu = Number(__ENV.ITERATIONS_PER_VU || 1);
const totalAttempts = vus * iterationsPerVu;
const created = new Counter('reservation_created');
const rejected = new Counter('reservation_rejected_insufficient_stock');
const unexpected = new Counter('reservation_unexpected_response');

http.setResponseCallback(http.expectedStatuses(201, 409));

export const options = {
  scenarios: {
    rush: {
      executor: 'per-vu-iterations',
      vus,
      iterations: iterationsPerVu,
      maxDuration: '2m',
    },
  },
  thresholds: {
    reservation_created: [`count==${Math.min(initialStock, totalAttempts)}`],
    reservation_unexpected_response: ['count==0'],
  },
};

export function setup() {
  if (!adminKey) {
    fail('Set ADMIN_API_KEY before running the load test');
  }

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e9)}`;
  const response = http.post(
    `${baseUrl}/admin/products`,
    JSON.stringify({
      sku: `k6-rush-${suffix}`,
      name: 'k6 reservation load test',
      priceCents: 100,
      initialStock,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Key': adminKey,
      },
    },
  );
  const valid = check(response, {
    'load-test product created': (res) => res.status === 201,
  });
  if (!valid) {
    fail(`Could not create load-test product (HTTP ${response.status})`);
  }
  return { productId: response.json('id') };
}

export default function (data) {
  const response = http.post(
    `${baseUrl}/reservations`,
    JSON.stringify({ productId: data.productId, quantity: 1 }),
    {
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `k6-${__VU}-${__ITER}`,
      },
    },
  );

  if (response.status === 201) {
    created.add(1);
    check(response, { 'reservation created': (res) => res.status === 201 });
  } else if (response.status === 409) {
    rejected.add(1);
    check(response, { 'out-of-stock request rejected': (res) => res.status === 409 });
  } else {
    unexpected.add(1);
    check(response, { 'no unexpected reservation response': () => false });
  }
}
