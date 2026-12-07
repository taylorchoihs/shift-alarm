-- Settings move out of the users.cfg JSON blob into columns and tables, and bus measurements become shared per stop pair.
-- users.cfg is kept untouched as a backup; a later migration drops it once production is verified.

ALTER TABLE users ADD COLUMN wake INTEGER NOT NULL DEFAULT 1;
ALTER TABLE users ADD COLUMN alarm_before INTEGER NOT NULL DEFAULT 90;
ALTER TABLE users ADD COLUMN recheck INTEGER NOT NULL DEFAULT 10;
ALTER TABLE users ADD COLUMN margin INTEGER NOT NULL DEFAULT 10;
ALTER TABLE users ADD COLUMN home_lat REAL;
ALTER TABLE users ADD COLUMN home_lng REAL;
ALTER TABLE users ADD COLUMN work_lat REAL;
ALTER TABLE users ADD COLUMN work_lng REAL;

CREATE TABLE shifts (
  user_id TEXT NOT NULL,
  code TEXT NOT NULL,
  start TEXT, -- HH:MM, NULL on days off
  "end" TEXT,
  PRIMARY KEY (user_id, code)
);
CREATE TABLE days (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL, -- YYYY-MM-DD (KST)
  code TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
);
CREATE TABLE routes (
  user_id TEXT NOT NULL,
  dir TEXT NOT NULL CHECK (dir IN ('go', 'back')),
  pos INTEGER NOT NULL,
  stop TEXT NOT NULL, -- boarding stop id
  lines TEXT NOT NULL, -- "315/316", empty = any route
  walk INTEGER NOT NULL, -- minutes to the boarding stop
  ride INTEGER, -- go only: guessed minutes on the bus (measured values override it)
  walk_after INTEGER, -- go only: minutes from the alighting stop to work
  dest TEXT, -- go only: alighting stop id, needed to measure the ride
  name TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, dir, pos)
);
-- measured by watching every bus between two stops; shared by everyone using that pair
CREATE TABLE stop_stats (
  origin TEXT NOT NULL,
  dest TEXT NOT NULL,
  ride TEXT NOT NULL DEFAULT '[]', -- minutes, newest last
  early TEXT NOT NULL DEFAULT '[]', -- minutes a bus beat its ~10-min prediction (negative = late)
  PRIMARY KEY (origin, dest)
);

-- move the existing settings over
UPDATE users SET
  wake = CASE json_extract(cfg, '$.wake') WHEN 0 THEN 0 ELSE 1 END,
  alarm_before = coalesce(json_extract(cfg, '$.before'), 90),
  recheck = coalesce(json_extract(cfg, '$.recheck'), 10),
  margin = coalesce(json_extract(cfg, '$.commute.margin'), 10),
  home_lat = CAST(nullif(substr(json_extract(cfg, '$.home'), 1, instr(json_extract(cfg, '$.home'), ',') - 1), '') AS REAL),
  home_lng = CAST(nullif(substr(json_extract(cfg, '$.home'), instr(json_extract(cfg, '$.home'), ',') + 1), '') AS REAL),
  work_lat = CAST(nullif(substr(json_extract(cfg, '$.work'), 1, instr(json_extract(cfg, '$.work'), ',') - 1), '') AS REAL),
  work_lng = CAST(nullif(substr(json_extract(cfg, '$.work'), instr(json_extract(cfg, '$.work'), ',') + 1), '') AS REAL)
WHERE cfg IS NOT NULL;
UPDATE users SET home_lat = NULL, home_lng = NULL WHERE home_lat = 0 OR home_lng = 0;
UPDATE users SET work_lat = NULL, work_lng = NULL WHERE work_lat = 0 OR work_lng = 0;

INSERT INTO shifts (user_id, code, start, "end")
  SELECT u.id, j.key, json_extract(j.value, '$.start'), json_extract(j.value, '$.end')
  FROM users u, json_each(u.cfg, '$.shifts') j WHERE u.cfg IS NOT NULL;
INSERT INTO days (user_id, date, code)
  SELECT u.id, j.key, j.value FROM users u, json_each(u.cfg, '$.days') j WHERE u.cfg IS NOT NULL;
INSERT INTO routes (user_id, dir, pos, stop, lines, walk, ride, walk_after, dest, name)
  SELECT u.id, 'go', j.key, json_extract(j.value, '$.stop'),
    coalesce((SELECT group_concat(r.value, '/') FROM json_each(j.value, '$.routes') r), ''),
    json_extract(j.value, '$.walk'), json_extract(j.value, '$.ride'), json_extract(j.value, '$.walkAfter'),
    json_extract(j.value, '$.dest'), coalesce(json_extract(j.value, '$.name'), '')
  FROM users u, json_each(u.cfg, '$.commute.go') j WHERE json_type(u.cfg, '$.commute.go') = 'array';
INSERT INTO routes (user_id, dir, pos, stop, lines, walk, name)
  SELECT u.id, 'back', j.key, json_extract(j.value, '$.stop'),
    coalesce((SELECT group_concat(r.value, '/') FROM json_each(j.value, '$.routes') r), ''),
    json_extract(j.value, '$.walk'), coalesce(json_extract(j.value, '$.name'), '')
  FROM users u, json_each(u.cfg, '$.commute.back') j WHERE json_type(u.cfg, '$.commute.back') = 'array';

-- per-user measurements (keyed by boarding stop) become shared per stop pair
INSERT OR REPLACE INTO stop_stats (origin, dest, ride, early)
  SELECT r.stop, r.dest, coalesce(json_extract(l.value, '$.ride'), '[]'), coalesce(json_extract(l.value, '$.early'), '[]')
  FROM state s, json_each(s.value) l
  JOIN routes r ON r.user_id = s.user_id AND r.dir = 'go' AND r.stop = l.key AND r.dest IS NOT NULL
  WHERE s.key = 'learn';
DELETE FROM state WHERE key IN ('learn', 'track');
