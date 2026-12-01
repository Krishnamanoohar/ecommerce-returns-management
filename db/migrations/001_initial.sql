CREATE EXTENSION vector;
CREATE TABLE stores (id text PRIMARY KEY, name text NOT NULL);
CREATE TABLE users (id text PRIMARY KEY, email text UNIQUE NOT NULL, password text NOT NULL, name text NOT NULL);
CREATE TABLE memberships (
  store_id text REFERENCES stores, user_id text REFERENCES users,
  role text NOT NULL CHECK (role IN ('customer','support')), PRIMARY KEY(store_id,user_id)
);
CREATE TABLE sessions (
  token text PRIMARY KEY, store_id text NOT NULL, user_id text NOT NULL, expires timestamptz NOT NULL,
  FOREIGN KEY(store_id,user_id) REFERENCES memberships
);
CREATE TABLE integrations (id text PRIMARY KEY, store_id text NOT NULL REFERENCES stores);
CREATE TABLE policies (
  store_id text REFERENCES stores, version integer, effective_from date NOT NULL, effective_to date,
  return_days integer NOT NULL CHECK(return_days > 0), PRIMARY KEY(store_id,version)
);
CREATE TABLE passages (
  store_id text, version integer, section text, body text NOT NULL, embedding vector(1536),
  search tsvector GENERATED ALWAYS AS (to_tsvector('english',body)) STORED,
  PRIMARY KEY(store_id,version,section), FOREIGN KEY(store_id,version) REFERENCES policies
);
CREATE INDEX passages_search ON passages USING gin(search);
CREATE TABLE orders (
  store_id text, id text, customer_id text NOT NULL, purchased_at timestamptz NOT NULL,
  currency char(3) NOT NULL, PRIMARY KEY(store_id,id),
  UNIQUE(store_id,id,customer_id), FOREIGN KEY(store_id,customer_id) REFERENCES memberships
);
CREATE TABLE order_items (
  store_id text, order_id text, id text, title text NOT NULL, quantity integer NOT NULL CHECK(quantity > 0),
  unit_amount integer NOT NULL CHECK(unit_amount >= 0), manual_review boolean NOT NULL DEFAULT false,
  PRIMARY KEY(store_id,order_id,id), FOREIGN KEY(store_id,order_id) REFERENCES orders
);
CREATE TABLE returns (
  store_id text, id uuid DEFAULT gen_random_uuid(), order_id text NOT NULL, item_id text NOT NULL,
  customer_id text NOT NULL, policy_version integer NOT NULL, quantity integer NOT NULL CHECK(quantity > 0),
  amount bigint NOT NULL CHECK(amount >= 0), currency char(3) NOT NULL, reason text NOT NULL,
  state text NOT NULL CHECK(state IN ('review','approved','picked_up','received','rejected','cancelled')),
  refund_state text NOT NULL DEFAULT 'none' CHECK(refund_state IN ('none','pending','failed','completed')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  due_at timestamptz NOT NULL DEFAULT now()+interval '7 days', provider_ref uuid,
  risk_score real CHECK(risk_score BETWEEN 0 AND 1), scored_at timestamptz,
  PRIMARY KEY(store_id,id), FOREIGN KEY(store_id,order_id,item_id) REFERENCES order_items,
  FOREIGN KEY(store_id,order_id,customer_id) REFERENCES orders(store_id,id,customer_id),
  FOREIGN KEY(store_id,policy_version) REFERENCES policies(store_id,version)
);
CREATE INDEX returns_queue ON returns(store_id,created_at DESC,id DESC);
CREATE INDEX returns_item ON returns(store_id,order_id,item_id);
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, store_id text NOT NULL, return_id uuid NOT NULL,
  event text NOT NULL, actor text NOT NULL, detail text, created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(store_id,return_id) REFERENCES returns
);
CREATE INDEX audit_return ON audit(store_id,return_id,id);
CREATE UNIQUE INDEX audit_refund_success ON audit(store_id,return_id) WHERE event='refund_completed';
CREATE TABLE courier_events (
  store_id text NOT NULL, integration_id text NOT NULL REFERENCES integrations, event_id text NOT NULL,
  return_id uuid NOT NULL, kind text NOT NULL, outcome text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(store_id,integration_id,event_id)
);
CREATE TABLE outbox (
  store_id text NOT NULL, return_id uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz, PRIMARY KEY(store_id,return_id), FOREIGN KEY(store_id,return_id) REFERENCES returns
);
CREATE INDEX outbox_pending ON outbox(created_at) WHERE published_at IS NULL;
CREATE TABLE provider_refunds (
  store_id text NOT NULL, return_id uuid NOT NULL, provider_ref uuid NOT NULL DEFAULT gen_random_uuid(),
  amount bigint NOT NULL, currency char(3) NOT NULL, PRIMARY KEY(store_id,return_id),
  FOREIGN KEY(store_id,return_id) REFERENCES returns
);
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['orders','order_items','returns','audit','courier_events','outbox','policies','passages','provider_refunds'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',relation);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',relation);
    EXECUTE format('CREATE POLICY store_scope ON %I TO returns_app USING
      (store_id = current_setting(''returns.store'',true)) WITH CHECK
      (store_id = current_setting(''returns.store'',true))',relation);
  END LOOP;
END $$;
GRANT SELECT ON stores, users, memberships, integrations TO returns_app;
GRANT SELECT, INSERT, DELETE ON sessions TO returns_app;
GRANT SELECT ON orders, order_items, policies, passages TO returns_app;
GRANT UPDATE (quantity) ON order_items TO returns_app;
GRANT SELECT, INSERT, UPDATE ON returns, courier_events TO returns_app;
GRANT SELECT, INSERT ON audit, outbox TO returns_app;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO returns_app,returns_worker;
DO $$
DECLARE relation text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['outbox','returns','audit','provider_refunds','passages'] LOOP
    EXECUTE format('CREATE POLICY worker_access ON %I TO returns_worker USING (true) WITH CHECK (true)',relation);
  END LOOP;
END $$;
GRANT SELECT, UPDATE ON outbox,returns,passages TO returns_worker;
GRANT INSERT ON audit TO returns_worker;
GRANT SELECT, INSERT ON provider_refunds TO returns_worker;
