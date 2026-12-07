-- The live bus page gets its own key. It used to share cal_key, so anyone sent the calendar link could also open
-- /bus/<key> (home stop, leave times, coworkers on duty). Old /bus/<cal_key> links stop working.
ALTER TABLE users ADD COLUMN bus_key TEXT;
UPDATE users SET bus_key = lower(hex(randomblob(16)));
CREATE UNIQUE INDEX users_bus_key ON users (bus_key);
