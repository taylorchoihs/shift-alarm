// api.json (OpenAPI 3.1) from the zod schemas in server/src/api.ts. The iPhone app's client is generated from it.
// run: npm run openapi   (CI fails when api.json is stale)
import { writeFileSync } from "node:fs";
import { z } from "zod";
import { CommuteOut, DaysIn, ErrorOut, ExtractIn, ExtractJob, Me, PlanOut, SettingsIn, SignupIn, TeamIn, FriendsIn } from "../server/src/api.ts";
import { ExtractOut } from "../server/src/adapters/claude.ts";

const schemas = { SettingsIn, DaysIn, TeamIn, FriendsIn, Me, SignupIn, ExtractIn, ExtractOut, ExtractJob, CommuteOut, PlanOut, ErrorOut };
const ref = (name: keyof typeof schemas) => ({ $ref: `#/components/schemas/${name}` });
const body = (name: keyof typeof schemas) => ({ required: true, content: { "application/json": { schema: ref(name) } } });
const ok = (name: keyof typeof schemas | null, description = "OK") => ({
  description, ...(name && { content: { "application/json": { schema: ref(name) } } }),
});
const errors = { 400: ok("ErrorOut", "invalid input"), 401: ok("ErrorOut", "missing or wrong token") };

const doc = {
  openapi: "3.1.0",
  info: { title: "근무 알람 API", version: "1" },
  servers: [{ url: "https://commute-alarm.example.workers.dev" }],
  components: {
    securitySchemes: { token: { type: "http", scheme: "bearer" } },
    schemas: Object.fromEntries(Object.entries(schemas).map(([k, s]) => {
      const { $schema: _, ...js } = z.toJSONSchema(s as z.ZodType, { io: k.endsWith("In") ? "input" : "output" }) as Record<string, unknown>;
      return [k, js];
    })),
  },
  security: [{ token: [] }],
  paths: {
    "/api/signup": { post: { operationId: "signup", security: [], requestBody: body("SignupIn"),
      responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object", properties: { token: { type: "string" } }, required: ["token"] } } } }, 400: errors[400], 403: ok("ErrorOut", "wrong or used-up invite") } } },
    "/api/me": {
      get: { operationId: "getMe", responses: { 200: ok("Me"), 401: errors[401] } },
      delete: { operationId: "deleteMe", responses: { 204: ok(null, "deleted"), 401: errors[401] } },
    },
    "/api/me/settings": { put: { operationId: "putSettings", description: "Replaces all settings except the days. Days whose code is no longer listed are removed.", requestBody: body("SettingsIn"), responses: { 200: ok("Me"), ...errors } } },
    "/api/me/days": { put: { operationId: "putDays", description: "Merges days in; null removes one.", requestBody: body("DaysIn"), responses: { 200: ok("Me"), ...errors } } },
    "/api/me/team": { put: { operationId: "putTeam", description: "Merges coworkers' shifts in (from a reviewed roster photo); null removes. Shown only to this account.", requestBody: body("TeamIn"), responses: { 200: ok("Me"), ...errors } } },
    "/api/me/friends": { put: { operationId: "putFriends", description: "Replaces the coworkers this account follows. Only filters this account's own roster; nothing is shared with them.", requestBody: body("FriendsIn"), responses: { 200: ok("Me"), ...errors } } },
    "/api/extract": {
      post: { operationId: "startExtract", description: "Starts reading roster photos in the background (1-3 min); poll getExtract. A new upload replaces the previous job.", requestBody: body("ExtractIn"),
        responses: { 202: ok("ExtractJob"), ...errors, 429: ok("ErrorOut", "daily limit reached") } },
      get: { operationId: "getExtract", description: "The latest photo reading: none, reading, done (with result) or failed.", responses: { 200: ok("ExtractJob"), 401: errors[401] } },
      delete: { operationId: "clearExtract", description: "Forget the latest reading (after saving or giving up).", responses: { 204: ok(null, "cleared"), 401: errors[401] } },
    },
    "/api/plan": { get: { operationId: "getPlan", description: "The next 14 days with alarm times, to schedule on the phone (works offline once fetched).", responses: { 200: ok("PlanOut"), 401: errors[401] } } },
    "/api/commute": { get: { operationId: "getCommute", description: "The next shift with live buses and when to leave, measured ride times applied.", responses: { 200: ok("CommuteOut"), 401: errors[401] } } },
  },
};
writeFileSync(new URL("../api.json", import.meta.url), JSON.stringify(doc, null, 2) + "\n");
console.log("api.json written");
