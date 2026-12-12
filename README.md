# Oversell-Proof Inventory and Order Reservation API

A Node.js, Express, and PostgreSQL API for inventory and temporary order reservations. Reservations use atomic stock updates and database transactions to prevent overselling during concurrent requests. Idempotency keys make client retries safe, and expiring holds release abandoned stock.

## Features

- Atomic stock reservations backed by PostgreSQL conditional updates.
- Idempotent reservation creation and conflict detection.
- Reservation confirmation, cancellation, lookup, and expiry.
- Scheduled cleanup of expired holds using `FOR UPDATE SKIP LOCKED`.
- Product listing, administration, restocking, request validation, and structured errors.
- Concurrency and inventory-invariant integration tests.
- Docker image, Jenkins pipeline, production Compose configuration, and deployment rollback script.

## Inventory model

Available quantity is `on_hand - reserved`. A successful hold increments `reserved` in the same transaction that inserts the reservation. Confirmation decrements both `on_hand` and `reserved` while creating the order; cancellation and expiry release `reserved`.

Database constraints prevent negative stock and ensure `reserved <= on_hand`. Integration tests additionally verify that reserved quantities match active holds and that confirmed reservations have corresponding orders. See [docs/architecture.md](./docs/architecture.md) and [docs/concurrency-lab.md](./docs/concurrency-lab.md) for transaction flow and PostgreSQL concurrency behavior.

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/health` | API and database health |
| `GET` | `/products` | List products and available quantities |
| `GET` | `/products/:id` | Get a product and available quantity |
| `POST` | `/admin/products` | Create a product and initial stock |
| `POST` | `/admin/products/:id/restock` | Add stock |
| `POST` | `/reservations` | Create a temporary hold; accepts `Idempotency-Key` |
| `GET` | `/reservations/:id` | Get a reservation |
| `POST` | `/reservations/:id/confirm` | Confirm a hold and create an order |
| `POST` | `/reservations/:id/cancel` | Cancel a hold and release stock |
| `GET` | `/orders/:id` | Get an order |

Admin routes require the `X-Admin-Key` header. Errors use this shape:

```json
{
  "error": {
    "code": "INSUFFICIENT_STOCK",
    "message": "Not enough stock available"
  }
}
```

The deliberately unsafe `POST /naive/reservations` demonstration is disabled by default. Enable it only in a local test environment with `ENABLE_NAIVE_DEMO=true`; never expose it in production.

## Requirements

- Node.js 22.9 or newer
- Docker with Docker Compose

## Run locally

From the project directory:

```powershell
Copy-Item .env.example .env
docker compose up -d db
npm ci
npm run migrate
npm start
```

Check the service from another terminal:

```powershell
Invoke-RestMethod http://localhost:3000/health
```

The development database is published on port `5433`. `.env.example` contains local development settings; `.env` is ignored by Git. Never commit production credentials.

## Run with Docker

```powershell
docker compose up -d db
docker compose build api
docker compose run --rm api node src/migrate.js
docker compose up -d api
Invoke-RestMethod http://localhost:3000/health
```

The API image runs as the non-root `node` user and omits development dependencies.

## Tests

Run the integration suite against its isolated database:

```powershell
docker compose -p inventory-api-test -f docker-compose.test.yml up -d --wait db
$env:DATABASE_URL = "postgres://app:app@localhost:5434/inventory"
npm run migrate
npm test
docker compose -p inventory-api-test -f docker-compose.test.yml down
Remove-Item Env:DATABASE_URL
```

The suite covers concurrent reservations, idempotency, confirmation and cancellation races, restocking, expiry, and database invariants. The verified run passed 27 tests across 6 suites. Run `npm run lint` for static checks.

## Load testing

Install k6 and run against a dedicated test API and database:

```sh
k6 run --summary-export=rush-results.json loadtest/rush.js
```

The default test creates a product with 50 units and sends one reservation from each of 500 virtual users. Configure `BASE_URL`, `ADMIN_API_KEY`, `INITIAL_STOCK`, `VUS`, and `ITERATIONS_PER_VU` to adjust the run. A local Docker run passed its thresholds: 50 reservations succeeded, 450 were rejected for insufficient stock, and no unexpected responses occurred. The local run completed 501 HTTP requests (including product setup) in 1.8 seconds; mean request duration was 1.01 seconds and p95 was 1.62 seconds. These are local test results, not production capacity guarantees.

## CI/CD pipeline — implemented in this repository

The Jenkins pipeline-as-code is included in the [Jenkinsfile](./Jenkinsfile). It defines dependency installation, linting, integration tests against an isolated PostgreSQL database, Docker image build and push, and a `main`-branch deployment stage. The [production Compose file](./docker-compose.prod.yml) and [deployment script](./scripts/deploy.sh) implement health checks and previous-image rollback.

The application has been deployed to AWS EC2 through a webhook-triggered Jenkins workflow that publishes the Docker image to Docker Hub. To reproduce the setup in a new environment, configure a Jenkins agent, provide `IMAGE` and `DEPLOY_HOST` as Jenkins environment variables, and add the Docker Hub and SSH credentials. Create the production `.env` on the EC2 host with the database URL and admin key; do not commit it. Use a managed PostgreSQL database.

The production API binds to localhost and should sit behind a TLS reverse proxy with suitable firewall rules. Database migrations must be backward compatible with the previous image for image rollback to be safe. Add a public health-check URL or sanitized Jenkins build reference if you want recruiters to independently verify the deployment.
