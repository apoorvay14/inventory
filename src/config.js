const { z } = require('zod');

const configSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1).default('postgres://app:app@localhost:5433/inventory'),
  PG_POOL_MAX: z.coerce.number().int().positive().default(20),
  HOLD_SECONDS: z.coerce.number().int().positive().default(600),
  SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(30000),
  ENABLE_NAIVE_DEMO: z.enum(['true', 'false']).default('false'),
});

const config = configSchema.parse(process.env);

module.exports = {
  port: config.PORT,
  databaseUrl: config.DATABASE_URL,
  poolMax: config.PG_POOL_MAX,
  holdSeconds: config.HOLD_SECONDS,
  sweepIntervalMs: config.SWEEP_INTERVAL_MS,
  enableNaiveDemo: config.ENABLE_NAIVE_DEMO === 'true',
};
