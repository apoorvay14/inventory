const express = require('express');
const helmet = require('helmet');
const pinoHttp = require('pino-http');
const { pool } = require('./db');
const naiveRoutes = require('./routes/naive');
const adminAuth = require('./middleware/adminAuth');
const errorHandler = require('./middleware/errorHandler');
const requestId = require('./middleware/requestId');
const adminRoutes = require('./routes/admin');
const orderRoutes = require('./routes/orders');
const productRoutes = require('./routes/products');
const reservationRoutes = require('./routes/reservations');
const { AppError } = require('./errors');

const app = express();

app.use(helmet());
app.use(express.json({ limit: '10kb' }));
app.use(requestId);
app.use(pinoHttp({
  genReqId: (req) => req.id,
  redact: [
    'req.headers.x-admin-key',
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers.set-cookie',
  ],
}));

app.get('/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ status: 'ok', db: 'ok' });
  } catch (error) {
    req.log.error({ err: error }, 'Database health check failed');
    res.status(503).json({ status: 'error', db: 'unavailable' });
  }
});

app.use('/products', productRoutes);
app.use('/admin', adminAuth, adminRoutes);
app.use('/reservations', reservationRoutes);
app.use('/orders', orderRoutes);
app.use('/naive', naiveRoutes);
app.use((req, res, next) => {
  next(new AppError(404, 'NOT_FOUND', 'Route not found'));
});
app.use(errorHandler);

module.exports = app;
