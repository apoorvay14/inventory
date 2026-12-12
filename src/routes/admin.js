const express = require('express');
const { z } = require('zod');
const validate = require('../middleware/validate');
const productService = require('../services/productService');

const router = express.Router();
const productBody = z.object({
  sku: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  priceCents: z.number().int().min(0).max(2147483647),
  initialStock: z.number().int().min(0).max(2147483647),
}).strict();
const idParams = z.object({
  id: z.coerce.number().int().positive().safe(),
});
const restockBody = z.object({
  quantity: z.number().int().positive().max(2147483647),
}).strict();

router.post('/products', validate(productBody), async (req, res) => {
  const product = await productService.createProduct(req.body);
  res.status(201).json(product);
});

router.post(
  '/products/:id/restock',
  validate(idParams, 'params'),
  validate(restockBody),
  async (req, res) => {
    const stock = await productService.restockProduct(req.params.id, req.body.quantity);
    res.json(stock);
  },
);

module.exports = router;
