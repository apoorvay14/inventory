const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const validate = require('../middleware/validate');
const config = require('../config');
const naiveReservationService = require('../services/naiveReservationService');

const router = express.Router();
const reservationBody = z.object({
  productId: z.number().int().positive().safe(),
  quantity: z.number().int().min(1).max(10),
}).strict();

router.post('/reservations', validate(reservationBody), async (req, res, next) => {
  if (!config.enableNaiveDemo) {
    return next(new AppError(404, 'NOT_FOUND', 'Naive demo is disabled'));
  }
  res.status(201).json(await naiveReservationService.reserveNaively(req.body));
});

module.exports = router;
