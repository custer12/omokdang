CREATE TABLE IF NOT EXISTS rooms (
  code TEXT PRIMARY KEY,
  black TEXT NOT NULL,
  white TEXT,
  black_name TEXT NOT NULL,
  white_name TEXT,
  private INTEGER NOT NULL DEFAULT 0,
  spectate INTEGER NOT NULL DEFAULT 1,
  rule TEXT NOT NULL DEFAULT 'free',
  game TEXT NOT NULL,
  draw_offer INTEGER NOT NULL DEFAULT 0,
  chat TEXT NOT NULL DEFAULT '[]',
  chat_version INTEGER NOT NULL DEFAULT 0,
  rematch INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  expires INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS rooms_expiry ON rooms (expires);
