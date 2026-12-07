// Bark (https://api.day.app): free iOS push app that can ring critical alerts. Used until our own app has push.
import type { Notice } from "../domain/types.ts";

export const BARK_KEY = /^[A-Za-z0-9]{10,40}$/;

export function barkPayload(n: Notice) {
  const level = n.kind === "info" ? { level: "timeSensitive" }
    : n.kind === "urgent" ? { level: "critical", volume: 8, call: "1" } // rings through silent mode, ringtone loops 30s
    : { level: "critical", volume: Math.min(10, Math.max(1, n.loudness ?? 5)), call: "1" };
  return { title: n.title, body: n.body, group: n.group, ...(n.url && { url: n.url }), ...level };
}

export async function sendBark(key: string, n: Notice) {
  const r = await fetch("https://api.day.app/push", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ device_key: key, ...barkPayload(n) }),
  });
  if (!r.ok) throw new Error(`bark ${r.status}: ${await r.text()}`);
}
