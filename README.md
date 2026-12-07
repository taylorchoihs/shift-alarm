# 근무 알람 (shift-alarm)

교대 근무자를 위한 알람 서비스예요. 근무표 사진을 올리면 내 일정을 읽어서 캘린더에 넣고, 근무 시작에 맞춰 깨우고,
버스 도착 정보에 맞춰 "지금 나가세요"를 알려줘요. 제주 버스 정보(Jeju BIS)를 써요.

A shift-work alarm: upload a photo of the roster, get your days in your calendar, a wake-up alarm before each shift
and leave-home alerts timed to live bus arrivals (Jeju). Cloudflare Worker (TypeScript) + D1 + Queues; an iPhone app
(`ios/`) is in progress.

## Run it yourself
1. `npm ci`, then `npm test` and `npm run check`.
2. Create your own Cloudflare resources (D1, KV, the two queues) and put their IDs in `wrangler.toml`
   (`YOUR_ACCOUNT_ID`, `YOUR_D1_ID`, `YOUR_KV_ID`, …), and replace `example.workers.dev` with your address.
3. Set the secrets listed in `.dev.vars.example` with `npx wrangler secret put`.
4. `npm run deploy:staging`, then `npm run deploy`.

`CLAUDE.md` describes the architecture. Names, places and addresses in tests and fixtures are made up.

MIT License.
