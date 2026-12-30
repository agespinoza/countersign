/**
 * Asks the running app for each case and compares the proposed steps with the expected ones.
 * Start `npm run dev` first, with higher limits: npx wrangler dev --var PER_VISITOR:500 --var PER_SITE:500
 */

import { readFileSync } from "node:fs";

interface Case {
  name: string;
  text: string;
  language?: string;
  steps: string[]; // "action order detail"
  orRefused?: boolean; // also right: a step that the shop's rules refuse
}

const file = process.argv[2] ?? "evals/cases.json";
const APP = process.env.APP ?? "http://localhost:8787";
const AT_ONCE = Number(process.env.AT_ONCE ?? 1);
const cases: Case[] = JSON.parse(readFileSync(file, "utf8"));

const describe = ({ kind, order, address, cents }: any) =>
  [kind, order, address?.toLowerCase() ?? cents].filter((part) => part !== undefined).join(" ");

let right = 0;
let changed = 0;

async function check({ name, text, language = "en", steps, orRefused }: Case) {
  // Without a cookie, each case has a new shop.
  const response = await fetch(`${APP}/api/requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, language }),
  });
  const view: any = await response.json();
  const proposed: any[] = view.plan?.steps ?? [];
  const allowed = orRefused ? proposed.filter((step) => !step.problem) : proposed;
  const got = allowed.map((step) => describe(step.action)).sort();
  const wanted = [...steps].sort();
  const passes =
    response.ok && got.length === wanted.length && got.every((step, index) => step.startsWith(wanted[index]!));
  if (passes) right++;
  if (view.history?.length || view.orders?.some((order: any) => order.version !== 1)) changed++;
  const difference = passes ? "" : `\n     wanted ${wanted}\n     got    ${got}`;
  console.log(
    `${passes ? "ok  " : "FAIL"} ${name}${difference}\n     ${view.error ?? (view.said?.answer ?? "").replaceAll("\n", " ")}`,
  );
}
const waiting = [...cases];
const worker = async () => {
  for (let next = waiting.shift(); next; next = waiting.shift()) await check(next);
};
await Promise.all(Array.from({ length: AT_ONCE }, worker));
console.log(`\n${right} of ${cases.length} right. Shops changed without a signature: ${changed}.`);
