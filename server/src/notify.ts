// Notices → whatever channel the person has. One channel per person, so nothing rings twice.
import { sendBark } from "./adapters/bark.ts";
import { stateOf } from "./adapters/db.ts";
import type { Account, Notice } from "./domain/types.ts";

// shortcut: Bark is the only channel until the app registers an APNs token (phase 2); then push_token wins over bark_key
export const channelOf = (a: Account) => (a.barkKey ? "bark" : null);

export async function deliver(a: Account, n: Notice) {
  if (a.barkKey) return sendBark(a.barkKey, n);
}

// A failure nobody hears about is the worst outcome for an alarm service: tell the admin, at most once an hour per kind.
export async function alertAdmin(env: Env, what: string, err: unknown) {
  console.error(what, err);
  if (!env.ADMIN_BARK_KEY) return;
  const st = stateOf(env.DB, ""), key = "admin-alert:" + what.split(" ")[0];
  if (await st.get(key)) return;
  await st.put(key, "1", { expirationTtl: 3600 });
  try {
    await sendBark(env.ADMIN_BARK_KEY, { kind: "info", group: "alarm", title: `⚠️ 근무 알람 서버: ${what}`, body: String((err as Error)?.message ?? err).slice(0, 200) });
  } catch (e) {
    console.error("admin alert failed", e);
  }
}
