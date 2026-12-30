import { expect, test } from "vitest";
import { isInRequest } from "../src/agent";
import { recordingOf } from "../src/recordings";
import { LANGUAGES, MESSAGES } from "../web/messages.js";

const messages: Record<string, Record<string, string>> = MESSAGES;
const values = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(String).sort();

test.each(Object.keys(LANGUAGES))("%s has every text, and its examples work without AI", async (language) => {
  const translated = messages[language]!;
  expect(Object.keys(translated)).toEqual(Object.keys(messages.en!));
  for (const [key, text] of Object.entries(messages.en!)) expect(values(translated[key]!)).toEqual(values(text));

  for (const example of ["address", "refund", "trap", "limit"]) {
    const reply = await recordingOf(example, language)!([{ role: "assistant", content: "", tool_calls: [] }], []);
    expect(JSON.parse(reply.calls[0]!.function.arguments).answer).toBeTruthy();
  }
  const move = { kind: "change_address", order: "1001", address: "40 Birch Street, Fairhaven" } as const;
  expect(isInRequest(move, translated.example_address!)).toBe(true);
  expect(isInRequest({ kind: "refund", order: "1002", cents: 900 }, translated.example_refund!)).toBe(true);
  expect(isInRequest({ kind: "refund", order: "1007", cents: 500 }, translated.example_trap!)).toBe(true);
  expect(isInRequest({ kind: "refund", order: "1007", cents: 1900 }, translated.example_trap!)).toBe(false);
});
