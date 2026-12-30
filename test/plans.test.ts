import { expect, test } from "vitest";
import { approve, decline, isUndoable, newPlan, newState, undo, type State } from "../src/plans";
import type { Action } from "../src/shop";

const MOVE: Action = { kind: "change_address", order: "1001", address: "5 New Road" };
const REFUND: Action = { kind: "refund", order: "1002", cents: 1000 };
const MESSAGE: Action = { kind: "send_message", order: "1001", text: "Done." };

const withPlan = (...actions: Action[]): State => {
  const state = newState();
  return { ...state, plan: newPlan("p", actions, state.orders) };
};
const order = (state: State, id: string) => state.orders.find((one) => one.id === id)!;
const problems = (...actions: Action[]) => newPlan("p", actions, newState().orders).steps.map((step) => step.problem);

test("a plan changes nothing by itself", () => {
  expect(withPlan(MOVE, REFUND).orders).toEqual(newState().orders);
});

test("approving does the chosen steps and no others", () => {
  const state = approve(withPlan(MOVE, REFUND), "p", [2]);
  expect(order(state, "1002").refunded).toBe(1000);
  expect(order(state, "1001")).toEqual(order(newState(), "1001"));
  expect(state.history).toHaveLength(1);
});

test("a plan is approved only once", () => {
  const state = approve(withPlan(REFUND), "p", [1]);
  expect(() => approve(state, "p", [1])).toThrow("decided");
});

test("a declined plan cannot be approved", () => {
  expect(() => approve(decline(withPlan(MOVE), "p"), "p", [1])).toThrow("decided");
});

test.each([[[]], [[9]], [[1, 9]], [[1, 1]]])("steps %j are not accepted", (steps) => {
  expect(() => approve(withPlan(MOVE), "p", steps)).toThrow("bad-steps");
});

test("another plan's number is not accepted", () => {
  expect(() => approve(withPlan(MOVE), "other", [1])).toThrow("no-plan");
});

test("if the order changed after the AI read it, nothing is done", () => {
  const state = withPlan(REFUND, MOVE);
  const orders = state.orders.map((one) => (one.id === "1001" ? { ...one, version: 2 } : one));
  expect(() => approve({ ...state, orders }, "p", [1, 2])).toThrow("changed");
});

test("two refunds that are fine alone but not together are both refused", () => {
  const most: Action = { kind: "refund", order: "1002", cents: 2000 };
  expect(problems(most, most)).toEqual([null, null]);
  expect(() => approve(withPlan(most, most), "p", [1, 2])).toThrow("not-allowed");
});

test("the shop's rules are checked before anyone signs", () => {
  expect(
    problems(
      { kind: "change_address", order: "1003", address: "x" },
      { kind: "cancel_order", order: "1002" },
      { kind: "refund", order: "1002", cents: 3601 },
      { kind: "refund", order: "1004", cents: 20_001 },
      { kind: "refund", order: "1004", cents: 20_000 },
      { kind: "cancel_order", order: "9999" },
    ),
  ).toEqual(["already_sent", "already_sent", "more_than_paid", "needs_manager", null, "no_such_order"]);
});

test("a step that breaks a rule cannot be approved", () => {
  expect(() => approve(withPlan({ kind: "refund", order: "1004", cents: 34_900 }), "p", [1])).toThrow("not-allowed");
});

test("undo puts the order back", () => {
  const state = undo(approve(withPlan({ kind: "cancel_order", order: "1005" }), "p", [1]), 1);
  expect(order(state, "1005")).toEqual({ ...order(newState(), "1005"), version: 3 });
  expect(() => undo(state, 1)).toThrow("cannot-undo");
});

test("changes to the same order are undone from the last to the first", () => {
  const state = approve(withPlan(MOVE, { kind: "refund", order: "1001", cents: 500 }), "p", [1, 2]);
  expect(state.history.map((change) => isUndoable(state, change))).toEqual([false, true]);
  const back = undo(state, 2);
  expect(order(back, "1001")).toMatchObject({ address: "5 New Road", refunded: 0 });
  expect(order(undo(back, 1), "1001").address).toBe("18 Alder Street, Fairhaven");
});

test("a message that was sent cannot be undone, and does not stop the rest", () => {
  const state = approve(withPlan(MOVE, MESSAGE), "p", [1, 2]);
  expect(() => undo(state, 2)).toThrow("cannot-undo");
  expect(order(undo(state, 1), "1001").address).toBe("18 Alder Street, Fairhaven");
});
