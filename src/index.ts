import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { isLanguage } from "./agent";
import type { Outcome } from "./desk";
import { takeOne } from "./limit";

export { Desk } from "./desk";
export { DailyLimit } from "./limit";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const LONGEST_REQUEST = 600;
const MAX_BODY_BYTES = 4000;

type App = { Bindings: Env };
const app = new Hono<App>().basePath("/api");

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: "internal" }, 500);
});
app.notFound((c) => c.json({ error: "not-found" }, 404));

app.use(async (c, next) => {
  c.header("Cache-Control", "no-store");
  // Another site cannot send JSON here without permission, and the cookie does not travel with its requests.
  if (c.req.method !== "GET" && c.req.header("Content-Type") !== "application/json") {
    return c.json({ error: "bad-request" }, 415);
  }
  if (Number(c.req.header("Content-Length") ?? 0) > MAX_BODY_BYTES) return c.json({ error: "too-long" }, 413);
  await next();
});

app.get("/desk", async (c) => send(c, await desk(c).view()));
app.delete("/desk", async (c) => send(c, await desk(c).reset()));

app.post("/requests", async (c) => {
  const { text, language, example } = await body(c);
  if (typeof text !== "string" || !text.trim() || !isLanguage(language)) return c.json({ error: "bad-request" }, 400);
  if (text.length > LONGEST_REQUEST) return c.json({ error: "too-long" }, 413);
  const live = await takeOne(c.env, c.req.header("cf-connecting-ip") ?? "local");
  return send(c, await desk(c).ask(text.trim(), language, example, live));
});

// A signature carries numbers of steps, never the steps themselves.
app.post("/plans/:id/approve", async (c) => {
  const { steps } = await body(c);
  if (!Array.isArray(steps) || !steps.every(Number.isInteger)) return c.json({ error: "bad-request" }, 400);
  return send(c, await desk(c).approve(c.req.param("id"), steps));
});
app.post("/plans/:id/decline", async (c) => send(c, await desk(c).decline(c.req.param("id"))));
app.post("/history/:id/undo", async (c) => send(c, await desk(c).undo(Number(c.req.param("id")))));

/** The visitor's own shop. The cookie is a random number that says nothing about them. */
function desk(c: Context<App>) {
  const secure = new URL(c.req.url).protocol === "https:"; // not on a laptop
  const name = secure ? "__Host-desk" : "desk";
  let id = getCookie(c, name) ?? "";
  if (!UUID.test(id)) {
    id = crypto.randomUUID();
    setCookie(c, name, id, { path: "/", secure, httpOnly: true, sameSite: "Strict", maxAge: 86_400 });
  }
  return c.env.DESKS.getByName(id);
}

function send(c: Context<App>, outcome: Outcome) {
  if ("view" in outcome) return c.json(outcome.view);
  const status = outcome.refused === "limit" ? 429 : outcome.refused === "model" ? 503 : 409;
  return c.json({ error: outcome.refused }, status);
}

async function body(c: Context<App>): Promise<any> {
  const value = await c.req.json().catch(() => null);
  return value && typeof value === "object" ? value : {};
}

export default app;
