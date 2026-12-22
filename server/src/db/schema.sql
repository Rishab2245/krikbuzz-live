CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS matches (
  id                TEXT PRIMARY KEY,
  title             TEXT NOT NULL,
  venue             TEXT,
  teams             JSONB NOT NULL,
  overs_per_innings INT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- every delivery, sequenced per match. seq never resets, even when the demo loops into a new game.
CREATE TABLE IF NOT EXISTS balls (
  match_id     TEXT NOT NULL REFERENCES matches(id),
  seq          INT  NOT NULL,
  game         INT  NOT NULL,
  innings      INT  NOT NULL,
  over_no      INT  NOT NULL,
  ball_no      INT  NOT NULL,
  data         JSONB NOT NULL,
  engine_state JSONB NOT NULL,
  commentary   TEXT,
  commentary_source TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_over_idx ON balls (match_id, game, innings, over_no);

CREATE TABLE IF NOT EXISTS predictions (
  id         SERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    INT  NOT NULL REFERENCES users(id),
  game       INT  NOT NULL,
  innings    INT  NOT NULL,
  over_no    INT  NOT NULL,
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'scored', 'void')),
  points     INT,
  actual_runs INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  scored_at  TIMESTAMPTZ,
  UNIQUE (match_id, user_id, game, innings, over_no)
);
CREATE INDEX IF NOT EXISTS predictions_over_idx ON predictions (match_id, game, innings, over_no);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         SERIAL PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id),
  user_id    INT  NOT NULL REFERENCES users(id),
  user_name  TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_match_idx ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS summaries (
  match_id   TEXT NOT NULL REFERENCES matches(id),
  game       INT  NOT NULL,
  innings    INT  NOT NULL,
  data       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game, innings)
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL,
  user_id    INT,
  data       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);
