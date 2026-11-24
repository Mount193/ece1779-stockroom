CREATE TABLE locations (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name text NOT NULL UNIQUE
);
CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, username text NOT NULL UNIQUE,
  password_hash text NOT NULL, role text NOT NULL CHECK (role IN ('staff','manager','owner'))
);
CREATE TABLE user_locations (
  user_id integer REFERENCES users ON DELETE CASCADE,
  location_id integer REFERENCES locations, PRIMARY KEY(user_id, location_id)
);
CREATE TABLE sessions (sid varchar PRIMARY KEY, sess json NOT NULL, expire timestamp(6) NOT NULL);
CREATE INDEX sessions_expire ON sessions(expire);
CREATE TABLE products (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, sku text NOT NULL UNIQUE,
  name text NOT NULL, archived boolean NOT NULL DEFAULT false
);
CREATE TABLE inventory (
  product_id integer REFERENCES products, location_id integer REFERENCES locations,
  quantity integer NOT NULL DEFAULT 0 CHECK(quantity >= 0),
  low_threshold integer NOT NULL CHECK(low_threshold >= 0), archived boolean NOT NULL DEFAULT false,
  PRIMARY KEY(product_id,location_id)
);
CREATE TABLE stock_transactions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, actor_id integer NOT NULL REFERENCES users,
  request_id uuid NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id,request_id)
);
CREATE TABLE stock_movements (
  transaction_id integer REFERENCES stock_transactions, product_id integer REFERENCES products,
  location_id integer REFERENCES locations, delta integer NOT NULL,
  qty_before integer NOT NULL CHECK(qty_before >= 0), qty_after integer NOT NULL CHECK(qty_after >= 0),
  CHECK(qty_after = qty_before + delta), PRIMARY KEY(transaction_id,location_id)
);
CREATE INDEX movement_location_history ON stock_movements(location_id,transaction_id DESC);
CREATE TABLE low_stock_alerts (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, product_id integer NOT NULL,
  location_id integer NOT NULL, opened_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz,
  transaction_id integer REFERENCES stock_transactions,
  FOREIGN KEY(product_id,location_id) REFERENCES inventory(product_id,location_id)
);
CREATE UNIQUE INDEX one_open_alert ON low_stock_alerts(product_id,location_id) WHERE closed_at IS NULL;
CREATE TABLE app_flags (name text PRIMARY KEY);

