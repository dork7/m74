// The date check through the real API with a fake Ollama whose date answers each test sets: the question in a
// translation, Save waiting for its answer, the answer stored with the rule, and rules saved before the date check
// kept out of the finder until a re-check clears them.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { statesDateOrTime } from "../src/server/date-sentences.ts";
import { openRuleStore } from "../src/server/rule-store.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory;
let portal;
let ollama;
let base;
let cookie;
/** The fake model's date answer for a sentence, or "down" to refuse the call. */
let judge = (sentence) => (statesDateOrTime(sentence) ? "yes" : "no");
const dateCalls = [];
// The re-check runs in the background, so a busy test run can take a few seconds to show it.
const recheckWait = { timeout: 15_000 };

const step = { summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "Please apply for a PoD card.", replySource: "quoted" };
const ordinary = { title: "PoD card help", appliesWhen: 'If no PoD card is found, reply "Please apply for a PoD card."', topic: "pod-renew", steps: [step] };
const plate = { ...ordinary, title: "Plate help", appliesWhen: 'If the plate is 4/77 and no PoD card is found, reply "Please apply for a PoD card."' };
const older = {
  ordinary: { ...ordinary, title: "PoD rule one" },
  dated: { ...ordinary, title: "PoD rule two", appliesWhen: 'If the PoD card has expired and no PoD card is found, reply "Please apply for a PoD card."' },
  missed: { ...ordinary, title: "PoD rule three", appliesWhen: 'If the permit isn\'t yet effective and no PoD card is found, reply "Please apply for a PoD card."' },
};
const olderIds = {};

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

beforeAll(async () => {
  ollama = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const payload = JSON.parse(body);
    const json = (value) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (request.url === "/api/embed") return json({ embeddings: payload.input.map(() => [1, 0, 0]) });
    const sentences = payload.messages?.at(-1).content.split("\n").map((line) => line.replace(/^\d+\. /, ""));
    if (payload.format?.properties?.sentences?.items?.properties?.dated) {
      dateCalls.push(sentences);
      if (sentences.some((sentence) => judge(sentence) === "down")) return response.writeHead(500).end();
      return json({ message: { content: JSON.stringify({ sentences: sentences.map((sentence, index) => ({
        number: index + 1, dated: judge(sentence), reason: "Fake reason.",
      })) }) } });
    }
    if (payload.format?.properties?.sentences) {
      return json({ message: { content: JSON.stringify({ sentences: sentences.map((_, index) => ({
        number: index + 1, conditions: [{ words: "no PoD card is found", check: "PoD card found" }],
      })) }) } });
    }
    if (payload.format?.properties?.steps) {
      return json({ message: { content: JSON.stringify({ topic: "pod-renew", unsupported: [], steps: [
        { summary: "No card", conditions: [{ kind: "found", field: "pod", value: "false" }], reply: "Please apply for a PoD card.", quoted: true },
      ] }) } });
    }
    response.writeHead(404).end();
  });
  directory = await mkdtemp(join(tmpdir(), "rule-date-check-"));
  // Rules saved with steps before the date check existed: no date check recorded.
  const store = openRuleStore(join(directory, "rules.sqlite"));
  for (const [key, rule] of Object.entries(older)) {
    olderIds[key] = store.add({ ...rule, message: "", searchText: "", aiData: [], createdBy: null });
  }
  store.close();
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", String(await listen(ollama)));
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", undefined);
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal,
  });
  await ready;
  base = `http://127.0.0.1:${await listen(portal)}`;
  const signIn = await post("/api/auth", { action: "signIn", username: "Admin", password: "admin123" });
  cookie = signIn.headers.get("set-cookie").split(";")[0];
});

afterAll(async () => {
  for (const server of [portal, ollama]) await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(path, payload) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

const list = async () => (await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }))).rules;
const checkedIds = async () => (await readData(await post("/api/resolutions", { action: "find", issue: "I need a PoD card." }))).rules.checked.map(({ id }) => id);
const datesBlocked = "Rules with a date or time condition can't be saved for now. Remove the date from the rule, then translate again.";
const dateAnswerNeeded = "Answer whether this rule depends on a date or time before saving. Translate the rule again to see the question.";

it("keeps rules saved before the date check out of the finder, and re-checks them with the same check", async () => {
  judge = () => "down";
  expect(await checkedIds()).toEqual([]);
  await vi.waitFor(() => expect(dateCalls.length).toBeGreaterThan(0), recheckWait);
  // The local AI couldn't answer: nothing is recorded, and the rules stay unused.
  expect((await list()).filter(({ id }) => Object.values(olderIds).includes(id)).map(({ dateCheck }) => dateCheck)).toEqual([null, null, null]);
  expect(await checkedIds()).toEqual([]);
});

it("clears an older rule both find no date in, and marks one they find a date in, or disagree on, unconfirmed", async () => {
  // A model that is right: the code misses "isn't yet effective".
  judge = (sentence) => (/expired|yet effective/.test(sentence) ? "yes" : "no");
  vi.useFakeTimers({ now: Date.now() + 10 * 60_000, toFake: ["Date"] });
  try {
    await vi.waitFor(async () => {
      const rules = await list();
      expect(Object.fromEntries(Object.entries(olderIds).map(([key, id]) => [key, rules.find((rule) => rule.id === id).dateCheck])))
        .toEqual({ ordinary: "not-dated", dated: "unconfirmed", missed: "unconfirmed" });
    }, recheckWait);
  } finally {
    vi.useRealTimers();
  }
  expect(await checkedIds()).toEqual([olderIds.ordinary]);
});

it("translates a rule code and the local AI disagree on with the question, and saves it only once answered No", async () => {
  judge = (sentence) => "no";
  const translation = await readData(await post("/api/rules", { action: "translate", title: plate.title, appliesWhen: plate.appliesWhen }));
  expect(translation.unsupported).toEqual([]);
  expect(translation.steps).toHaveLength(1);
  expect(translation.dateQuestion).toEqual([{ sentence: plate.appliesWhen, reason: expect.stringContaining("Code found date or time wording, but the local AI disagrees.") }]);

  const unanswered = await post("/api/rules", { action: "add", ...plate });
  expect(unanswered.status).toBe(400);
  expect((await readError(unanswered)).error).toBe(dateAnswerNeeded);
  expect((await readError(await post("/api/rules", { action: "add", ...plate, dateAnswer: "yes" }))).error).toBe(datesBlocked);
  const { id } = await readData(await post("/api/rules", { action: "add", ...plate, dateAnswer: "no" }));
  expect((await list()).find((rule) => rule.id === id)).toMatchObject({ dateCheck: "answered-no", steps: [step] });
  expect(await checkedIds()).toContain(id);
});

it("asks about every sentence when the local AI is unreachable, and blocks a rule both find a date in", async () => {
  judge = () => "down";
  const asked = await readData(await post("/api/rules", { action: "translate", title: ordinary.title, appliesWhen: ordinary.appliesWhen }));
  expect(asked.dateQuestion.map(({ sentence }) => sentence)).toEqual([ordinary.title, ordinary.appliesWhen]);
  expect(asked.dateQuestion[0].reason).toContain("couldn't check");

  judge = (sentence) => (statesDateOrTime(sentence) ? "yes" : "no");
  const blocked = await readData(await post("/api/rules", { action: "translate", title: "PoD", appliesWhen: older.dated.appliesWhen }));
  expect(blocked).toMatchObject({ steps: [], unsupported: [older.dated.appliesWhen], dateQuestion: [] });
  const saved = await post("/api/rules", { action: "add", ...older.dated, title: "PoD", dateAnswer: "no" });
  expect((await readError(saved)).error).toBe(datesBlocked);

  const cleared = await readData(await post("/api/rules", { action: "translate", title: ordinary.title, appliesWhen: ordinary.appliesWhen }));
  expect(cleared.dateQuestion).toEqual([]);
  const { id } = await readData(await post("/api/rules", { action: "add", ...ordinary }));
  expect((await list()).find((rule) => rule.id === id).dateCheck).toBe("not-dated");
});
