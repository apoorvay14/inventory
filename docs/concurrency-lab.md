# PostgreSQL concurrency lab

These experiments use `concurrency_lab_stock`, a scratch table with no constraints. They do not modify the API's `stock` table. If the scratch table already exists from an earlier run, drop it using the cleanup command at the end before recreating it.

Open two terminals in `inventory-api`, then start a psql session in each:

```powershell
docker compose exec db psql -U app -d inventory
```

Create the fixture in Session A:

```sql
CREATE TABLE concurrency_lab_stock (
  product_id INTEGER PRIMARY KEY,
  on_hand INTEGER NOT NULL,
  reserved INTEGER NOT NULL DEFAULT 0
);
INSERT INTO concurrency_lab_stock VALUES (1, 1, 0);
```

## 1. Reproduce check-then-act overselling

Run this `SELECT` in both sessions before either session updates:

```sql
SELECT on_hand - reserved AS available
FROM concurrency_lab_stock
WHERE product_id = 1;
```

Both sessions observe `1`. Now run this in each session:

```sql
UPDATE concurrency_lab_stock
SET reserved = reserved + 1
WHERE product_id = 1;
```

Check the result in either session. `reserved` is now `2` while `on_hand` is `1`: both requests acted on the same stale availability check.

## 2. Make the check and update atomic

Reset the fixture in either session:

```sql
UPDATE concurrency_lab_stock SET reserved = 0 WHERE product_id = 1;
```

In Session A, run the conditional update but do not commit yet:

```sql
BEGIN;
UPDATE concurrency_lab_stock
SET reserved = reserved + 1
WHERE product_id = 1 AND on_hand - reserved >= 1;
```

In Session B, run the same transaction:

```sql
BEGIN;
UPDATE concurrency_lab_stock
SET reserved = reserved + 1
WHERE product_id = 1 AND on_hand - reserved >= 1;
```

Session B waits on the row lock. Commit Session A with `COMMIT;`. Session B completes with `UPDATE 0`; commit it too. The final row has `reserved = 1`.

## 3. Observe a row lock

Reset `reserved` to zero. In Session A:

```sql
BEGIN;
SELECT * FROM concurrency_lab_stock WHERE product_id = 1 FOR UPDATE;
```

In Session B, try to update the same row; it waits until Session A commits:

```sql
UPDATE concurrency_lab_stock SET reserved = reserved + 1 WHERE product_id = 1;
```

Commit Session A, then observe Session B finish.

## 4. Create and resolve a deadlock

Create a second row:

```sql
INSERT INTO concurrency_lab_stock VALUES (2, 10, 0);
```

In Session A:

```sql
BEGIN;
UPDATE concurrency_lab_stock SET reserved = reserved + 1 WHERE product_id = 1;
```

In Session B:

```sql
BEGIN;
UPDATE concurrency_lab_stock SET reserved = reserved + 1 WHERE product_id = 2;
```

Then have Session A update product 2, and Session B update product 1. PostgreSQL detects the cycle and aborts one statement with SQLSTATE `40P01`. Run `ROLLBACK;` in the aborted session and `COMMIT;` in the other.

## 5. Compare isolation levels

Repeat the conditional-update race from section 2 after setting the isolation level immediately after `BEGIN` in both sessions:

```sql
SET TRANSACTION ISOLATION LEVEL REPEATABLE READ;
```

Then repeat with `SERIALIZABLE`. Under these stronger levels, a waiting transaction may fail with serialization error `40001` instead of simply returning `UPDATE 0`; the application must retry that transaction.

## Observations

Verified using two independent PostgreSQL clients on the scratch table:

- Both separate reads observed `available = 1`; the unconditional writes ended with `on_hand = 1, reserved = 2`.
- Under `READ COMMITTED`, the second conditional update waited on a row lock, updated zero rows, and left `on_hand = 1, reserved = 1`.
- `SELECT ... FOR UPDATE` blocks competing writers until the lock holder ends its transaction (the same row-lock mechanism observed in the conditional-update test).
- Taking locks in opposite row orders produced SQLSTATE `40P01` for one transaction.
- The waiting transaction returned `40001` under both `REPEATABLE READ` and `SERIALIZABLE`; callers need a retry strategy.

## Cleanup

Exit both psql sessions with `\q`, then remove the lab table:

```powershell
docker compose exec db psql -U app -d inventory -c "DROP TABLE concurrency_lab_stock"
```
