const express = require('express');
const { z } = require('zod');
const validate = require('../middleware/validate');
const { AppError } = require('../errors');
const reservationService = require('../services/reservationService');

const router = express.Router();
const reservationBody = z.object({
  productId: z.number().int().positive().safe(),
  quantity: z.number().int().min(1).max(10),
}).strict();
const idParams = z.object({
  id: z.string().uuid(),
});
const idempotencyKeySchema = z.string().trim().min(1).max(255);

function validateIdempotencyKey(req, res, next) {
  const key = req.get('Idempotency-Key');
  if (key === undefined) {
    req.idempotencyKey = null;
    return next();
  }

  const result = idempotencyKeySchema.safeParse(key);
  if (!result.success) {
    return next(new AppError(400, 'VALIDATION_ERROR', 'Invalid Idempotency-Key header'));
  }

  req.idempotencyKey = result.data;
  next();
}

router.post('/', validate(reservationBody), validateIdempotencyKey, async (req, res) => {
  const result = await reservationService.reserve({
    ...req.body,
    idempotencyKey: req.idempotencyKey,
  });
  if (result.replay) res.setHeader('Idempotent-Replay', 'true');
  res.status(result.replay ? 200 : 201).json(result.reservation);
});

router.get('/:id', validate(idParams, 'params'), async (req, res) => {
  res.json(await reservationService.getReservation(req.params.id));
});

router.post('/:id/confirm', validate(idParams, 'params'), async (req, res) => {
  res.json(await reservationService.confirm(req.params.id));
});

router.post('/:id/cancel', validate(idParams, 'params'), async (req, res) => {
  res.json(await reservationService.cancel(req.params.id));
});

module.exports = router;
