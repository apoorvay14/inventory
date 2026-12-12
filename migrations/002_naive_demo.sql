CREATE TABLE stock_naive (
  product_id BIGINT PRIMARY KEY REFERENCES products(id),
  on_hand INTEGER NOT NULL,
  reserved INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
