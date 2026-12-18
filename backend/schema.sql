CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'packer',
  warehouse     TEXT NOT NULL DEFAULT 'BANGALORE',
  password_hash TEXT NOT NULL,
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS orders (
  awb         TEXT PRIMARY KEY,
  order_id    TEXT NOT NULL,
  warehouse   TEXT,
  items       JSONB NOT NULL DEFAULT '[]',
  total_qty   INTEGER NOT NULL DEFAULT 0,
  status      TEXT,
  synced_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  source      TEXT NOT NULL DEFAULT 'oms'     -- 'oms' (looked up live) or 'flipkart' (uploaded by an admin)
);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'oms';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS channel TEXT;                  -- channel the OMS reports (Shopify, Amazon, ...)
CREATE INDEX IF NOT EXISTS orders_order_id_idx ON orders (order_id);

CREATE TABLE IF NOT EXISTS recordings (
  id            SERIAL PRIMARY KEY,
  order_id      TEXT NOT NULL,
  awb           TEXT NOT NULL,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  employee_name TEXT,
  warehouse     TEXT,
  station       TEXT,
  version       INTEGER NOT NULL DEFAULT 1,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at      TIMESTAMPTZ,
  duration_sec  INTEGER,
  file_size     BIGINT,
  checksum      TEXT,
  r2_key        TEXT,
  archive_path  TEXT,
  uploaded_at   TIMESTAMPTZ,
  archived_at   TIMESTAMPTZ,
  status        TEXT NOT NULL DEFAULT 'recording',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS oms_reported_at TIMESTAMPTZ;   -- when the OMS was told this order is recorded
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS oms_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS oms_error TEXT;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;   -- admin cleared it from "Needs attention"
-- RTO unpacking: kind is 'pack' or 'rto'. items = what was in the parcel when it was recorded (SKU, name, qty).
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'pack';
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS items JSONB;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS rto_result JSONB;           -- what the unpacker found
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS rto_outcome TEXT;           -- 'ok' or 'problem'
-- IP camera mode: the station's camera (through the NVR) records, the archive PC fetches the clip afterwards.
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'phone';   -- 'phone' or 'ipcam'
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS clip_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE recordings ADD COLUMN IF NOT EXISTS clip_error TEXT;
CREATE INDEX IF NOT EXISTS recordings_awb_idx ON recordings (awb);
CREATE INDEX IF NOT EXISTS recordings_order_idx ON recordings (order_id);
CREATE INDEX IF NOT EXISTS recordings_status_idx ON recordings (status);

CREATE TABLE IF NOT EXISTS audit_log (
  id         SERIAL PRIMARY KEY,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  detail     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
