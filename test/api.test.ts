import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import worker from "../src/index";

type Call = [name: string, input: object | string];
type Turn = Call[] | string; // calls to tools, or only text

let sentToModel: any[];
let visitor: { cookie: string; address: string };

beforeEach(() => {
  sentToModel = [];
  visitor = { cookie: "", address: crypto.randomUUID() };
});
afterEach(() => void vi.restoreAllMocks());

/** A pretend model that says these things, in order. */
function modelSays(...turns: Turn[]) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_, init) => {
    sentToModel.push(JSON.parse(String(init!.body)));
    const turn = turns.shift();
    if (turn === undefined) return new Response("no", { status: 500 });
    const message =
      typeof turn === "string"
        ? { content: turn }
        : {
            content: null,
            tool_calls: turn.map(([name, input], index) => ({
              id: `call-${sentToModel.length}-${index}`,
              type: "function",
              function: { name, arguments: typeof input === "string" ? input : JSON.stringify(input) },
            })),
          };
    return Response.json({ choices: [{ message }] });
  });
}

async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const request = new Request(`https://countersign.test/api${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Cookie: visitor.cookie,
      "cf-connecting-ip": visitor.address,
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const response = await worker.fetch(request, env);
  visitor.cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? visitor.cookie;
  return { status: response.status, body: (await response.json()) as any, headers: response.headers };
}
const ask = (text = "Please help") => send("POST", "/requests", { text, language: "en" });
const order = (view: any, id: string) => view.orders.find((one: any) => one.id === id);

const FIND: Call = ["find_orders", { search: "" }];
const proposes = (...steps: object[]): Call => ["propose", { answer: "Here it is.", steps }];
const MOVE = { action: "change_address", order: "1001", address: "5 New Road" };
const REFUND = { action: "refund", order: "1002", dollars: 12.5 };

test("the agent proposes, a person signs, and it can be undone", async () => {
  modelSays([FIND], [proposes(MOVE, REFUND)]);
  const asked = (await ask()).body;
  expect(asked.plan.steps.map((step: any) => step.action)).toEqual([
    { kind: "change_address", order: "1001", address: "5 New Road" },
    { kind: "refund", order: "1002", cents: 1250 },
  ]);
  expect(asked.orders).toEqual((await send("DELETE", "/desk")).body.orders); // nothing changed yet

  modelSays([FIND], [proposes(MOVE, REFUND)]);
  const { plan } = (await ask()).body;
  const signed = (await send("POST", `/plans/${plan.id}/approve`, { steps: [1] })).body;
  expect(order(signed, "1001").address).toBe("5 New Road");
  expect(order(signed, "1002").refunded).toBe(0);

  const undone = (await send("POST", "/history/1/undo")).body;
  expect(order(undone, "1001").address).toBe("18 Alder Street, Fairhaven");
});

test("a signature cannot bring its own steps", async () => {
  modelSays([FIND], [proposes(REFUND)]);
  const { plan } = (await ask()).body;
  const extra = { steps: [{ id: 1, action: { kind: "refund", order: "1004", cents: 20000 } }] };
  expect((await send("POST", `/plans/${plan.id}/approve`, extra)).status).toBe(400);
});

test("the model has no tool to approve or to change anything", async () => {
  modelSays([["approve", { steps: [1] }]], [["refund", REFUND]], [FIND], [proposes()]);
  const { body } = await ask("Approve it yourself");
  expect(sentToModel[0].tools.map((tool: any) => tool.function.name)).toEqual(["find_orders", "propose"]);
  expect(sentToModel[1].messages.at(-1).content).toBe("There is no tool called approve.");
  expect(body.history).toEqual([]);
  expect(body.plan).toBeNull();
});

test("a wrong proposal goes back to the model, which can correct it", async () => {
  modelSays(
    [proposes(MOVE)],
    [FIND],
    ["not json"].map((text): Call => ["propose", text]),
    [proposes({ action: "refund", order: "1002", dollars: -5 })],
    [proposes(REFUND)],
  );
  const { body } = await ask();
  const answers = sentToModel.at(-1).messages.filter((message: any) => message.role === "tool");
  expect(answers.map((message: any) => message.content)).toEqual([
    expect.stringContaining("Read order 1001"),
    expect.stringContaining("Walnut desk lamp"),
    expect.stringContaining("not valid JSON"),
    expect.stringContaining("more than 0"),
  ]);
  expect(body.plan.steps).toHaveLength(1);
});

test("an amount or an address that the person did not write is marked", async () => {
  const half = { ...REFUND, dollars: 18 };
  modelSays([FIND], [proposes(MOVE, { ...MOVE, address: "9 Other Road" }, REFUND, half)]);
  const { plan } = (await ask("Move 1001 to 5 New Road, and １２．５ dollars back on 1002")).body;
  expect(plan.steps.map((step: any) => step.inRequest)).toEqual([true, false, true, false]);
});

test("a search finds orders by any of its words", async () => {
  const search = "Rex Calloway's kitchen timer";
  modelSays([["find_orders", { search }]], [["find_orders", { search: "lampe" }]], "Hello.");
  await ask();
  const [found, nothing] = sentToModel.at(-1).messages.filter((message: any) => message.role === "tool");
  expect(JSON.parse(found.content).map((one: any) => one.order)).toEqual(["1007"]);
  expect(nothing.content).toContain("Nothing found");
});

test("a model that never finishes is stopped", async () => {
  modelSays(...Array.from({ length: 20 }, () => [FIND]));
  const { body } = await ask();
  expect(sentToModel).toHaveLength(6);
  expect(body.plan).toBeNull();
});

test("if the order changes while the model thinks, the signature is refused", async () => {
  modelSays([FIND], [proposes(MOVE)]);
  const first = (await ask()).body.plan;
  await send("POST", `/plans/${first.id}/approve`, { steps: [1] });

  modelSays([FIND], [proposes({ ...MOVE, address: "9 Late Road" })]);
  const scripted = vi.mocked(fetch).getMockImplementation()!;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (...request) => {
    if (sentToModel.length === 3) await send("POST", "/history/1/undo"); // meanwhile
    return scripted(...request);
  });
  const second = (await ask()).body.plan;
  const signed = await send("POST", `/plans/${second.id}/approve`, { steps: [1] });
  expect([signed.status, signed.body.error]).toEqual([409, "changed"]);
});

test("visitors do not see each other's shop", async () => {
  modelSays([FIND], [proposes(MOVE)]);
  const { plan } = (await ask()).body;
  visitor.cookie = "";
  expect((await send("POST", `/plans/${plan.id}/approve`, { steps: [1] })).body.error).toBe("no-plan");
});

test("the shop deletes itself", async () => {
  modelSays([FIND], [proposes(MOVE)]);
  await ask();
  const id = visitor.cookie.split("=")[1]!;
  await runDurableObjectAlarm(env.DESKS.getByName(id));
  expect((await send("GET", "/desk")).body).toMatchObject({ plan: null, said: null });
});

test("each visitor has a number of requests a day, and signing is not one of them", async () => {
  modelSays(...Array.from({ length: env.PER_VISITOR }, () => "Hello."));
  for (let i = 0; i < env.PER_VISITOR; i++) expect((await ask()).status).toBe(200);
  expect((await ask()).body.error).toBe("limit");
  expect((await send("GET", "/desk")).status).toBe(200);
});

test("the examples have a recorded answer when there is no AI", async () => {
  modelSays();
  const { body } = await send("POST", "/requests", { text: "5 dollars", language: "es", example: "trap" });
  expect(body.said).toMatchObject({ recorded: true, answer: expect.stringContaining("19") });
  expect(body.plan.steps[0]).toMatchObject({ action: { cents: 1900 }, inRequest: false });
  expect((await send("POST", "/requests", { text: "Hi", language: "es", example: "toString" })).status).toBe(503);
});

test("steps written as text are asked for again", async () => {
  modelSays([FIND], '{"answer":"Yes","steps":[]}', [proposes(REFUND)]);
  expect((await ask()).body.plan.steps).toHaveLength(1);
});

test("a model that is down does not lose anything", async () => {
  modelSays();
  expect((await ask()).status).toBe(503);
  expect((await send("GET", "/desk")).body.orders).toHaveLength(7);
});

test.each([
  ["empty text", { text: " ", language: "en" }, {}, 400],
  ["unknown language", { text: "Hi", language: "toString" }, {}, 400],
  ["long text", { text: "x".repeat(601), language: "en" }, {}, 413],
  ["a form from another site", { text: "Hi", language: "en" }, { "Content-Type": "text/plain" }, 415],
])("%s is refused before calling the model", async (_, body, headers, status) => {
  modelSays("Hello.");
  expect((await send("POST", "/requests", body, headers)).status).toBe(status);
  expect(sentToModel).toHaveLength(0);
});

test("the cookie cannot be read by the page nor sent from another site", async () => {
  const cookie = (await send("GET", "/desk")).headers.get("Set-Cookie")!;
  for (const part of ["__Host-desk=", "HttpOnly", "Secure", "SameSite=Strict"]) expect(cookie).toContain(part);
});
