const express = require('express');
const { z } = require('zod');
const validate = require('../middleware/validate');
const productService = require('../services/productService');

const router = express.Router();
const idParams = z.object({
  id: z.coerce.number().int().positive().safe(),
});

router.get('/', async (req, res) => {
  res.json(await productService.listProducts());
});

router.get('/:id', validate(idParams, 'params'), async (req, res) => {
  res.json(await productService.getProduct(req.params.id));
});

module.exports = router;
