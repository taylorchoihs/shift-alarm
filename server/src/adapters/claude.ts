// Roster photo → shift codes and days, via Claude. The result only ever fills a review form; a person saves it.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

export const Extracted = z.object({
  shifts: z.array(z.object({
    code: z.string().describe("근무 코드, 표에 적힌 그대로 (예: D, E, N, OFF)"),
    start: z.string().describe("출근 시각 HH:MM 24시간제. 쉬는 날이거나 사진에 시각이 없으면 빈 문자열"),
    end: z.string().describe("퇴근 시각 HH:MM 24시간제. 없으면 빈 문자열"),
  })),
  days: z.array(z.object({
    date: z.string().describe("YYYY-MM-DD"),
    code: z.string(),
  })),
  team: z.array(z.object({
    name: z.string().describe("이름, 표에 적힌 그대로"),
    start: z.string().describe("이 사람 코드가 시작하는 날짜 YYYY-MM-DD (보통 그 달 1일)"),
    codes: z.string().describe("start부터 하루씩 이어지는 코드를 공백으로 구분 (예: 휴 I13 H16). 사번 같은 다른 정보는 넣지 마세요"),
  })).describe("스케줄표에 있는 다른 사람들의 행. 사람이 한 명뿐인 표면 빈 배열"),
  notes: z.string().describe("확실하지 않았던 칸, 추측한 연도나 월, 읽지 못한 부분. 없으면 빈 문자열"),
});
export type Extraction = z.infer<typeof Extracted>;
// what /api/extract returns: the reading plus the dates where the whole-photo reading disagreed with the zoomed one
export const ExtractOut = Extracted.extend({
  doubts: z.array(z.object({ date: z.string(), code: z.string().describe("what the whole-photo reading saw there") }))
    .describe("dates to check against the photo: in a dense roster a reading can slip a column (every later day shifts)"),
});
export type ExtractResult = z.infer<typeof ExtractOut>;

// Where the person's row sits, so it can be cut out and read again enlarged. A whole roster photo only fits the model at
// ~35px per column (Dec 2026: readings slipped a column at different days each time); the cut-out halves are ~140px per
// column and read all 26 days right. Fractions of the photo, so they hold whatever size the photo is.
const Frac = z.number().describe("사진 너비 또는 높이에 대한 비율 0~1");
const Layout = z.object({
  photo: z.number().describe("그 사람 행이 있는 사진 번호, 첫 사진이 0"),
  header: z.object({ top: Frac, bottom: Frac }).describe("날짜 머리글(날짜 숫자와 요일 줄)의 위·아래"),
  row: z.object({ top: Frac, bottom: Frac }).describe("그 사람 행의 위·아래"),
  names: z.object({ left: Frac, right: Frac }).describe("이름 칸의 왼쪽·오른쪽"),
  dates: z.object({ left: Frac, right: Frac }).describe("첫 날짜 칸의 왼쪽 끝 ~ 마지막 날짜 칸의 오른쪽 끝"),
});
export type RowLayout = z.infer<typeof Layout>;
const WithLayout = Extracted.extend({ layout: Layout.nullable().describe("스케줄표가 없거나 그 사람 행을 못 찾으면 null") });
// the zoomed reading of the cut-out row
const OwnRow = z.object({
  days: z.array(z.object({
    date: z.string().describe("YYYY-MM-DD, from the column header above the cell"),
    code: z.string().describe("the cell exactly as written, 휴 included"),
  })),
});
const ALIGN = `표는 칸이 촘촘해서 한 칸만 밀려도 그 뒤 날짜가 전부 틀려요. 행을 읽을 때 칸마다 바로 위 날짜 머리글을 확인하고, 위아래 행의 칸을 섞지 마세요. 다 읽은 뒤 날짜 열 수와 읽은 칸 수가 같은지 세어 보세요.`;

const photos = (images: string[]) => images.map((data) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data } }));

const up = (c: string) => c.trim().toUpperCase();
// crop: cuts the person's row out of a photo (with the date header and name column) as enlarged JPEGs, in date order
export type Crop = (image: string, layout: RowLayout) => Promise<string[]>;

// Whole photo first (codes, coworkers, where the row is), then the person's row cut out and read enlarged. The zoomed
// reading is taken for the person's own days; where the whole-photo reading saw something else, the day is flagged.
export async function extract(apiKey: string, who: string, images: string[], today: string, crop?: Crop): Promise<ExtractResult> {
  const client = new Anthropic({ apiKey });
  const { layout, ...full } = await readAll(client, who, images, today);
  const own = who && layout && crop && images[layout.photo]
    ? await crop(images[layout.photo], layout).then((strips) => readStrips(client, who, strips, today)).catch((e) => (console.error("zoomed row", e), null)) // never fails the read
    : null;
  if (!own?.days.length) return { ...full, notes: [full.notes, who && "(확대해서 다시 읽지 못해 사진 전체로 읽은 결과예요. 사진과 꼼꼼히 비교해 주세요.)"].filter(Boolean).join(" "), doubts: [] };
  const zoomed = new Map(own.days.map((d) => [d.date, d.code]));
  const doubts = full.days.filter((d) => zoomed.has(d.date) && up(zoomed.get(d.date)!) !== up(d.code)).map((d) => ({ date: d.date, code: up(d.code) }));
  const days = [...own.days, ...full.days.filter((d) => !zoomed.has(d.date))].sort((a, b) => a.date.localeCompare(b.date));
  return { ...full, days, doubts };
}

async function readStrips(client: Anthropic, who: string, strips: string[], today: string) {
  const res = await client.beta.messages.stream({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "high", format: betaZodOutputFormat(OwnRow) },
    messages: [{ role: "user", content: [...photos(strips), { type: "text", text: `근무 스케줄표에서 "${who}" 행 근처만 잘라 크게 키운 그림 ${strips.length}장이에요. 날짜 순서대로 이어지고, 맨 위 줄은 날짜 머리글, 왼쪽은 이름 칸이에요.
이름이 "${who}"(이름 끝 숫자는 무시)인 행만 읽으세요. 칸마다 바로 위 날짜 머리글을 확인하고, 위아래 행의 칸을 섞지 마세요.
오늘은 ${today}(한국 시간)이고, 연도나 월이 없으면 오늘과 가장 가까운 것으로 정하세요. 빈 칸은 건너뛰고, 전월·다음 달 칸은 빼세요.` }] }],
  }).finalMessage();
  console.log("zoomed row", res.stop_reason, JSON.stringify(res.usage));
  return res.stop_reason === "end_turn" ? res.parsed_output : null;
}

async function readAll(client: Anthropic, who: string, images: string[], today: string) {
  // streamed so a long think over a crowded roster has room (64k) without hitting the SDK's non-streaming timeout cap
  const res = await client.beta.messages.stream({
    model: "claude-opus-5-5",
    max_tokens: 64000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "high", format: betaZodOutputFormat(WithLayout) },
    messages: [{
      role: "user",
      content: [
        ...photos(images),
        {
          type: "text",
          text: `병원·공장 같은 교대 근무 사진이에요. 사진은 근무 코드표(코드별 출퇴근 시각)와 근무 스케줄표(날짜별 코드) 중 하나 또는 둘 다예요.
오늘은 ${today}(한국 시간)입니다. 스케줄표에 연도가 없으면 오늘과 가장 가까운 연도로 정하고 notes에 적어주세요.
${who ? `스케줄표에 여러 사람이 있으면 "${who}"의 행(또는 열)만 읽으세요.` : "스케줄표에 여러 사람이 있으면 어느 사람인지 notes에 적고 days는 비워두세요."}
- shifts: 사진에 나온 코드 전부. 시각이 사진에 없으면 지어내지 말고 빈 문자열로 두세요.
- days: 스케줄표에 있는 날짜 전부, 칸이 비어 있으면 건너뛰기.
- team: 같은 스케줄표의 다른 사람 전부(이름과 코드만, 사번은 빼고). 같이 근무하는 사람을 보여주는 데 써요. 전월·다음 달 칸은 빼세요.
- ${ALIGN}
- layout: "${who || "그 사람"}" 행을 잘라서 크게 다시 읽을 때 쓸 위치예요. 그 행이 있는 사진에서 날짜 머리글, 그 사람 행, 이름 칸, 날짜 칸 영역을 사진 너비·높이에 대한 비율(0~1)로 적어주세요.
- 흐리거나 애매한 칸은 가장 그럴듯한 값을 넣고 notes에 날짜와 이유를 적어주세요. 사람이 확인한 뒤 저장합니다.`,
        },
      ],
    }],
  }).finalMessage();
  console.log("extract", res.stop_reason, JSON.stringify(res.usage)); // shows up in Workers Logs
  if (res.stop_reason === "refusal") throw new Error("사진을 처리하지 못했어요 (거절됨)");
  if (res.stop_reason === "max_tokens" || !res.parsed_output) throw new Error("결과가 잘렸거나 읽을 수 없어요. 사진을 나눠서 올려보세요");
  return res.parsed_output as z.infer<typeof WithLayout>;
}
