PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS auctions (
  id INTEGER PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  start_at INTEGER NOT NULL,
  close_at INTEGER NOT NULL,
  forced_close_at INTEGER NOT NULL,
  service_date TEXT NOT NULL,
  trigger_minutes INTEGER NOT NULL CHECK (trigger_minutes > 0),
  extension_minutes INTEGER NOT NULL CHECK (extension_minutes > 0),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('ANY_BID', 'ANY_RANK_CHANGE', 'L1_CHANGE')),
  created_at INTEGER NOT NULL,
  CHECK (start_at < close_at),
  CHECK (close_at <= forced_close_at)
);

-- Money is stored as integer paise to avoid floating-point comparison errors.
CREATE TABLE IF NOT EXISTS bids (
  id INTEGER PRIMARY KEY,
  auction_id INTEGER NOT NULL REFERENCES auctions(id),
  carrier TEXT NOT NULL COLLATE NOCASE,
  freight INTEGER NOT NULL CHECK (freight >= 0),
  origin INTEGER NOT NULL CHECK (origin >= 0),
  destination INTEGER NOT NULL CHECK (destination >= 0),
  total INTEGER GENERATED ALWAYS AS (freight + origin + destination) STORED,
  transit_days INTEGER NOT NULL CHECK (transit_days > 0),
  valid_until TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (total > 0)
);
CREATE INDEX IF NOT EXISTS bids_by_auction ON bids(auction_id, carrier, id);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  auction_id INTEGER NOT NULL REFERENCES auctions(id),
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_auction ON events(auction_id, id);
