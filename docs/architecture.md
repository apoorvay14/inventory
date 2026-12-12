# Architecture and consistency model

The API uses Express for HTTP, PostgreSQL for persistent state, and `pg` transactions for reservation workflows. Available stock is `on_hand - reserved`; for each product, `reserved` equals the quantity in active `HELD` reservations and cannot exceed `on_hand`.

## Reservation flow

1. `POST /reservations` validates the product, quantity, and optional idempotency key. A matching existing key returns the original reservation; reusing a key with a different payload is rejected.
2. PostgreSQL executes a conditional `UPDATE` that increments `reserved` only if enough unreserved stock remains. The reservation row is inserted in the same transaction.
3. If stock is insufficient, the transaction creates no reservation and the API returns `409 INSUFFICIENT_STOCK`.
4. Confirmation locks the reservation row, checks state and expiry, decrements `on_hand` and `reserved`, and creates the order in a single transaction.
5. Cancellation and expiry release reserved units. The sweeper uses `FOR UPDATE SKIP LOCKED` so multiple workers can process separate expired holds.

The [concurrency lab](./concurrency-lab.md) demonstrates why a separate read followed by an unconditional write can oversell, and how PostgreSQL conditional updates serialize competing requests.
