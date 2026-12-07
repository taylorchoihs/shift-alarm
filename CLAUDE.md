# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

# 근무 알람 (commute-alarm)

Shift-work alarm + leave-home bus alerts for Jeju. Cloudflare Worker (TypeScript) + D1, cron every minute.
Users: invite-only coworkers. Notifications go through Bark until the iPhone app (ios/, not started) has push.
The user speaks Korean; all user-facing text is Korean (해요체).

## Commands
- `npm test` — runs `server/test/run.ts` (domain → migration → app), Node 22 runs the TS directly via `--experimental-strip-types`
- One test file: `node --experimental-strip-types --no-warnings server/test/domain.test.ts` (each file is standalone plain `assert` code, no framework)
- `npm run check` — tsc (strict, no emit). `npm run openapi` — regenerate `api.json`
- `npm run deploy:staging`, then `npm run deploy` — each applies pending D1 migrations, then deploys
- `npm run types` after changing wrangler.toml or adding a secret (`cp .dev.vars.example .dev.vars` first, or secrets drop out of `Env`); CI fails if `worker-configuration.d.ts` is stale
- `node scripts/stations.mjs` refreshes `public/stations.json` (rarely)
- `npm run test:ios` — Swift tests for `ios/CommuteKit` (works with Command Line Tools only, no Xcode needed)
- `npm run fixtures` — regenerate the real API responses the Swift tests decode; CI fails if they're stale
- `node scripts/import-roster.mjs` / `bash scripts/new-settings-link.sh` — roster import through the API, lost-link recovery (see file headers)

CI (`.github/workflows/ci.yml`): types fresh → tsc → tests → api.json fresh. Deploy jobs need repo secret `CLOUDFLARE_API_TOKEN` + variable `DEPLOY_ENABLED=true` (not set yet: deploys are manual).

## Architecture
Entry `server/src/index.ts`: `/api/*` → `api.ts` (Bearer token JSON API for the app), everything else → `web/routes.ts`. Files in `public/` are served by Workers Static Assets before the worker runs (settings page script, route finder, stop list, the `/upload` roster page: `upload.html/js` + shared `roster.js`, which talks to the JSON API with the `?t=` token as Bearer), so the worker never sees those paths.

Cron (`jobs.ts → runCron`), every minute:
1. `learn()` — for every user whose shift is within 2h before / 30min after, merge their go-routes into stop pairs (`pairsToWatch`), fetch each stop once, follow vehicles by `VH_ID` (`domain/learn.ts observe`) and append ride/early samples to `stop_stats` (shared across users).
2. per user, in parallel, skipped if they have no channel: test alarm → wake alarm (`domain/schedule.ts due`, escalating, with a second "didn't fall asleep" round) → leave-home alerts (`domain/departure.ts departureTick`) using routes with measured values applied (`learn.apply`).
3. failures go to `notify.alertAdmin` (Bark to `ADMIN_BARK_KEY`, throttled 1/h); a `health` record feeds the admin page.

Layers: `domain/` is pure (time is passed in, bus data comes through an injected `GetArrivals`); `adapters/` is the only I/O (D1, Jeju BIS, Bark, Claude). The domain works on one in-memory `Settings` shape (`domain/types.ts`) that `adapters/db.ts assemble()` builds from the `users`/`shifts`/`days`/`routes` tables; `saveSettings` writes it back in one batch (replaces everything but days, merges days, prunes days >35 days old and days whose code was removed).

Roster photos: `POST /api/extract` stores the photos in KV and queues a job (Cloudflare Queue `commute-alarm-extract[-staging]`, created once with `wrangler queues create`); the `queue` handler (`api.ts runExtract`) reads the whole photo (codes, coworkers, where the person's row is), cuts that row out with the Images binding (`cropRow`: name column + date header + row, two halves, up to 4x) and reads it again; the zoomed reading is used for the person's days, disagreements become `doubts`. Then it saves the result in state and pings Bark. Reading takes 1-3 min and a phone drops a request that long when the person switches apps, so the page polls `GET /api/extract` instead.

Notifications: domain code emits channel-neutral `Notice`s (`kind: alarm | urgent | info`); `notify.ts` picks one channel per person and `adapters/bark.ts` maps kinds to Bark levels (urgent = critical, rings through silent mode). The leave-home "지금 나가세요" also fires on the clock (`clockLeave`) when bus data is missing.

Auth and links: login tokens are random, stored only as SHA-256 (`users.token_hash`); web uses `?t=<token>`, API uses `Authorization: Bearer`. `cal_key` opens the calendar feed (people share that link), `bus_key` the `/bus/<key>` live page (it shows the home stop, so it is not the shared key); `off_key` is for dismiss links (they pass through Bark's server, hence a separate secret; they only work once that day's alarm has started). The admin page can reissue all three for an account. Admin page: `/admin` shows a login form and takes the token (`$TOKEN`) in the POST body, never the URL; the first account's login token is also `TOKEN`. Signup needs an invite code (`/join` or `POST /api/signup`; 8+ characters, 10 wrong tries per address per hour). Counters that must hold under parallel requests (photo cap, wrong invites) use `bump()` in `adapters/db.ts`; roster size and date limits are `checkRoster` in `domain/schedule.ts`.

Short-lived state lives in the `state` table via `stateOf(db, userId)` (KV-shaped, TTL): per user `off:<date>` (dismissal round), `bus:<date>`/`back:<date>` (alerts sent), `test`, `extract:<date>` (daily photo-read cap), `extract-job` (latest roster reading). User id `""` holds shared state: `track` (vehicles being followed), `health`, `admin-alert:*`. KV is only a cache for the route finder's Jeju lookups.

Two text formats exist only for the web form (`web/forms.ts`): route lines `정류장ID 노선 집→정류장분 탑승분 하차후도보분 [내릴정류장ID] # 이름`. The app API takes structured JSON validated by zod in `api.ts`; those schemas are the contract and `scripts/openapi.ts` turns them into `api.json`.

iPhone app (`ios/`): `CommuteKit` is the non-UI core (Codable models mirroring api.json, `APIClient`, `Alarms.desired/diff` from the cached `/api/plan`). The plan is computed on the server (measured ride times applied) and cached on the phone, so AlarmKit alarms keep ringing offline; the app only diffs and schedules. The SwiftUI + AlarmKit app target needs Xcode and isn't built yet. Keep the package's minimum at iOS 18: declaring iOS 26 breaks `swift test` under Command Line Tools.

Tests: `server/test/d1fake.ts` builds an in-memory SQLite from the real `server/migrations/*.sql`; `app.test.ts` stubs `fetch` (Bark, Claude, Jeju) and `Date.now`, and drives the worker's `fetch`/`scheduled` handlers directly.

## Rules
- Never edit production data by hand (no ad-hoc `d1 execute` writes). Schema changes = a new migration file + a case in `server/test/migration.test.ts`. Data fixes go through the API or a migration.
- Staging first (`commute-alarm-staging`, its admin token is in the gitignored `.staging-token`), then production.
- Changing an API shape: update the zod schema, `npm run openapi`, commit `api.json`.
- One notification channel per person; never let two channels ring for the same event.
- `public/finder.js` and `public/roster.js` are plain browser JS (no imports, no TS); tests import it directly.
- Known shortcuts are marked `shortcut:` in code.
- Roster files (`rosters/`), `.admin-token`, `.settings-link`, `.staging-token` are gitignored: they hold coworkers' names or login secrets.

## Facts worth knowing
- Everything is Korea time: dates are `YYYY-MM-DD` KST strings, helpers in `server/src/time.ts`. Night shifts end the next day.
- Jeju BIS API (https://bus.jeju.go.kr/api/, unofficial, no key, no CORS): TLS chain incomplete — works from Workers and curl, **fails in Node fetch**, so poke it with curl locally. `PREDICT_TRAV_TM` = minutes, `VH_ID` = vehicle id.
- Measured ride times can differ a lot from the distance guess (one route: ~42 min measured vs 31 guessed): trust measurements over guesses.
- iPhone calendar subscription only works by opening the https .ics URL in Safari. So the link to hand people is always the subscribe page `/cal/<key>` (no `.ics`): it hops out of KakaoTalk into Safari and has the one-tap button.
- Kakao Maps JS key needs [카카오맵] > [사용 설정] ON and the domain under JavaScript 키 > JavaScript SDK 도메인. Kakao has no public transit-routing API; the finder only finds direct buses.
