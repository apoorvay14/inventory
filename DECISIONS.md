# Design decisions

| Decision | Alternatives | Why |
| --- | --- | --- |
| PostgreSQL for persistent state | MongoDB or an in-memory store | Transactions, row-level locks, and constraints directly support the correctness requirements. |
| Raw SQL through `pg` | An ORM such as Prisma or Sequelize | SQL makes transaction boundaries, locks, and conditional updates explicit and easy to review. |
| Reserve stock with one atomic conditional `UPDATE` | Read then update, `SELECT FOR UPDATE`, or serializable transactions | The availability check and increment can be one statement, keeping the lock short and avoiding application-side check-then-act races. |
| Protect admin routes with a shared API key | Full user authentication and role-based access | Authentication is deliberately out of scope; the shared key keeps the project focused on inventory correctness. It must remain outside source control and use timing-safe comparison. |
| Limit one reservation to a quantity of 1–10 | Unbounded quantity or larger cart operations | This keeps the initial API rules easy to validate and test; multi-item carts remain out of scope. |
