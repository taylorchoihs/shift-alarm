-- Coworkers a person picked to follow on their schedule ("같이 볼 동료"), names as a JSON array.
-- Only a filter over that person's own team_days: private to them, nothing is shared with the coworkers.
ALTER TABLE users ADD COLUMN friends TEXT NOT NULL DEFAULT '[]';
