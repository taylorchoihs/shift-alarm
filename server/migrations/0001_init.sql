-- initial schema (was schema.sql; already applied to production by hand, IF NOT EXISTS makes it a no-op there)
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE, -- sha-256 of the login token; the token itself is never stored
  name TEXT NOT NULL,
  cfg TEXT, -- JSON, see worker.js
  bark_key TEXT,
  push_token TEXT,
  cal_key TEXT NOT NULL UNIQUE,
  off_key TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL
);
-- per-user short-lived state: alarm dismissals, bus notices sent, photo reads per day
CREATE TABLE IF NOT EXISTS state (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  uses_left INTEGER NOT NULL
);
