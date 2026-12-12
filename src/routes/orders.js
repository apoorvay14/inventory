const express = require('express');
const { z } = require('zod');
const validate = require('../middleware/validate');
const reservationService = require('../services/reservationService');

const router = express.Router();
const idParams = z.object({
  id: z.string().uuid(),
});

router.get('/:id', validate(idParams, 'params'), async (req, res) => {
  res.json(await reservationService.getOrder(req.params.id));
});

module.exports = router;
