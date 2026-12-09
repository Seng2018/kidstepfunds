-- KidStep Funds visit tracking. No IP addresses, cookies or eligibility answers are stored.
CREATE TABLE IF NOT EXISTS events (
  id        BIGSERIAL PRIMARY KEY,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now(),
  visitor   TEXT NOT NULL,          -- daily-rotating anonymous hash; cannot follow a person across days
  event     TEXT NOT NULL,          -- view | check | ready | offer | apply | cta | lang | legal
  program   TEXT,                   -- for apply: t1000, tacct, dell, okst, 529, prom, pctc; for legal: terms, privacy
  lang      TEXT,                   -- en es zh vi lo th hi
  country   TEXT,                   -- 2-letter code from Cloudflare's CF-IPCountry header
  device    TEXT,                   -- mobile | tablet | desktop
  referrer  TEXT,                   -- source website host only, e.g. facebook.com
  path      TEXT
);
CREATE INDEX IF NOT EXISTS events_ts_idx ON events (ts);
CREATE INDEX IF NOT EXISTS events_event_ts_idx ON events (event, ts);

-- Families who agreed to the $39 success fee and asked for step-by-step help.
CREATE TABLE IF NOT EXISTS signups (
  id         BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  name       TEXT NOT NULL,
  email      TEXT,
  phone      TEXT,
  sms_ok     BOOLEAN NOT NULL DEFAULT false,   -- agreed to text messages (TCPA consent)
  lang       TEXT,
  funds      TEXT[] NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'new',      -- new | helping | approved | billed | paid | not_approved
  note       TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signups_created_idx ON signups (created_at DESC);

-- Helen: a private token per family, and each fund's progress as the parent reports it,
-- e.g. {"t1000": "submitted", "529": "approved", "person": "asked"}.
ALTER TABLE signups ADD COLUMN IF NOT EXISTS token TEXT;
ALTER TABLE signups ADD COLUMN IF NOT EXISTS progress JSONB NOT NULL DEFAULT '{}';
