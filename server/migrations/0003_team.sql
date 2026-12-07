-- Coworkers' shifts from the roster a person uploaded, to show who works the same day.
-- Private to the uploader (user_id): never shown to other users. Names and codes only, no employee numbers.
CREATE TABLE team_days (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  person TEXT NOT NULL,
  code TEXT NOT NULL,
  PRIMARY KEY (user_id, date, person)
);
