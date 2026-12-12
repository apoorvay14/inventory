const { pool, withTransaction } = require('../db');
const { AppError } = require('../errors');

function toProduct(row) {
  return {
    id: row.id,
    sku: row.sku,
    name: row.name,
    priceCents: row.price_cents,
    onHand: row.on_hand,
    reserved: row.reserved,
    available: row.available,
  };
}

async function createProduct({ sku, name, priceCents, initialStock }) {
  try {
    const row = await withTransaction(async (client) => {
      const productResult = await client.query(
        `INSERT INTO products (sku, name, price_cents)
         VALUES ($1, $2, $3)
         RETURNING id, sku, name, price_cents`,
        [sku, name, priceCents],
      );
      const product = productResult.rows[0];
      const stockResult = await client.query(
        `INSERT INTO stock (product_id, on_hand, reserved)
         VALUES ($1, $2, 0)
         RETURNING on_hand, reserved`,
        [product.id, initialStock],
      );
      await client.query(
        'INSERT INTO stock_naive (product_id, on_hand, reserved) VALUES ($1, $2, 0)',
        [product.id, initialStock],
      );

      return {
        ...product,
        ...stockResult.rows[0],
        available: stockResult.rows[0].on_hand - stockResult.rows[0].reserved,
      };
    });

    return toProduct(row);
  } catch (error) {
    if (error.code === '23505') {
      throw new AppError(409, 'DUPLICATE_SKU', 'A product with this SKU already exists');
    }
    throw error;
  }
}

async function listProducts() {
  const result = await pool.query(
    `SELECT p.id, p.sku, p.name, p.price_cents, s.on_hand, s.reserved,
            s.on_hand - s.reserved AS available
     FROM products p
     JOIN stock s ON s.product_id = p.id
     ORDER BY p.id`,
  );
  return result.rows.map(toProduct);
}

async function getProduct(id) {
  const result = await pool.query(
    `SELECT p.id, p.sku, p.name, p.price_cents, s.on_hand, s.reserved,
            s.on_hand - s.reserved AS available
     FROM products p
     JOIN stock s ON s.product_id = p.id
     WHERE p.id = $1`,
    [id],
  );

  if (result.rowCount === 0) {
    throw new AppError(404, 'NOT_FOUND', 'Product not found');
  }

  return toProduct(result.rows[0]);
}

async function restockProduct(id, quantity) {
  return withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE stock
       SET on_hand = on_hand + $2, updated_at = now()
       WHERE product_id = $1
       RETURNING product_id, on_hand, reserved, on_hand - reserved AS available`,
      [id, quantity],
    );

    if (result.rowCount === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Product not found');
    }

    await client.query(
      'UPDATE stock_naive SET on_hand = on_hand + $2, updated_at = now() WHERE product_id = $1',
      [id, quantity],
    );

    const stock = result.rows[0];
    return {
      productId: stock.product_id,
      onHand: stock.on_hand,
      reserved: stock.reserved,
      available: stock.available,
    };
  });
}

module.exports = {
  createProduct,
  listProducts,
  getProduct,
  restockProduct,
};
