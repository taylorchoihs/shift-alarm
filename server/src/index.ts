// Worker entry. Static files (public/) are served before this runs; everything else lands here.
import { api, runExtract, type ExtractMsg } from "./api.ts";
import { runCron } from "./jobs.ts";
import { web } from "./web/routes.ts";

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    return u.pathname.startsWith("/api/") ? api(req, env, u) : web(req, env, u);
  },
  async scheduled(_event, env) {
    await runCron(env, Date.now());
  },
  // roster photo reading (see POST /api/extract); runExtract catches its own errors, so a retry only follows a crash
  async queue(batch, env) {
    for (const m of batch.messages) await runExtract(env, m.body);
  },
} satisfies ExportedHandler<Env, ExtractMsg>;
