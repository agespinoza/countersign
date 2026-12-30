/** Plans and signatures. The only way to change an order is `approve`, and it needs a plan that a person has seen. */

import { applied, canBeUndone, problemWith, startingOrders, type Action, type Order, type Problem } from "./shop";

export interface Step {
  id: number;
  action: Action;
  problem: Problem | null;
  /** The version of the order when the AI read it. If the order changes, the step is no longer what was signed. */
  seen: number;
}

export interface Plan {
  id: string;
  steps: Step[];
  status: "waiting" | "approved" | "declined";
}

export interface Change {
  id: number;
  action: Action;
  before: Order;
  version: number; // of the order, after this change
  undone: boolean;
}

export interface State {
  orders: Order[];
  plan: Plan | null; // only one waits at a time
  history: Change[];
}

export class Refused extends Error {
  constructor(readonly code: "no-plan" | "decided" | "bad-steps" | "changed" | "not-allowed" | "cannot-undo") {
    super(code);
  }
}

export const newState = (): State => ({ orders: startingOrders(), plan: null, history: [] });

/** `read` is the list of orders as the AI saw them, which may be older than the shop's. */
export function newPlan(id: string, actions: Action[], read: Order[]): Plan {
  const steps = actions.map((action, index) => ({
    id: index + 1,
    action,
    problem: problemWith(action, read),
    seen: read.find((order) => order.id === action.order)?.version ?? 0,
  }));
  return { id, steps, status: "waiting" };
}

/** Does the chosen steps, all or none. It receives numbers of steps and nothing else, so nobody can add an action. */
export function approve(state: State, planId: string, chosen: number[]): State {
  const plan = waitingPlan(state, planId);
  const steps = plan.steps.filter((step) => chosen.includes(step.id));
  if (steps.length === 0 || steps.length !== chosen.length) throw new Refused("bad-steps");

  for (const { action, seen } of steps) {
    if (state.orders.find((order) => order.id === action.order)?.version !== seen) throw new Refused("changed");
  }

  let { orders, history } = state;
  for (const { action } of steps) {
    // Checked again here: two steps can each be fine alone, and not together.
    if (problemWith(action, orders)) throw new Refused("not-allowed");
    const before = orders.find((order) => order.id === action.order)!;
    const after = applied(action, before);
    orders = orders.map((order) => (order === before ? after : order));
    history = [...history, { id: history.length + 1, action, before, version: after.version, undone: false }];
  }
  return { orders, history, plan: { ...plan, status: "approved" } };
}

export function decline(state: State, planId: string): State {
  return { ...state, plan: { ...waitingPlan(state, planId), status: "declined" } };
}

/** Puts the order back as it was, unless something else has changed it since. */
export function undo(state: State, changeId: number): State {
  const change = state.history.find(({ id }) => id === changeId);
  const order = state.orders.find(({ id }) => id === change?.before.id);
  if (!change || !order || !isUndoable(state, change)) throw new Refused("cannot-undo");
  const restored = { ...change.before, version: order.version + 1 };
  return {
    ...state,
    orders: state.orders.map((other) => (other === order ? restored : other)),
    history: state.history.map((other) => {
      if (other === change) return { ...change, undone: true };
      // The order is again as the previous change left it, so that one can be undone next.
      const isPrevious = other.before.id === order.id && other.version === change.before.version;
      return isPrevious ? { ...other, version: restored.version } : other;
    }),
  };
}

export function isUndoable(state: State, change: Change): boolean {
  const order = state.orders.find(({ id }) => id === change.before.id);
  return canBeUndone(change.action) && !change.undone && order?.version === change.version;
}

function waitingPlan(state: State, planId: string): Plan {
  if (state.plan?.id !== planId) throw new Refused("no-plan");
  if (state.plan.status !== "waiting") throw new Refused("decided");
  return state.plan;
}
