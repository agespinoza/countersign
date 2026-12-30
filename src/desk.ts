/** Each visitor has their own copy of the shop, in a Durable Object that deletes itself after a day. */

import { DurableObject } from "cloudflare:workers";
import { isInRequest, propose, type Proposal } from "./agent";
import { ModelError, modelFrom } from "./model";
import { approve, decline, isUndoable, newPlan, newState, Refused, undo, type State } from "./plans";
import { recordingOf } from "./recordings";
import { canBeUndone } from "./shop";

const ONE_DAY = 24 * 60 * 60 * 1000;

type Said = Pick<Proposal, "answer" | "calls"> & { request: string; recorded: boolean };

/** Durable Objects cannot pass error classes to their caller, so the outcome is a value. */
export type Outcome = { view: ReturnType<typeof look> } | { refused: string };

export class Desk extends DurableObject<Env> {
  async view(): Promise<Outcome> {
    return { view: look(this.state(), this.said()) };
  }

  /** `live` says if there is AI left today. Without it, only the page's examples have an answer. */
  async ask(request: string, language: string, example: unknown, live: boolean): Promise<Outcome> {
    const recording = recordingOf(example, language);
    if (!live && !recording) return { refused: "limit" };
    let proposal: Proposal;
    let recorded = !live;
    try {
      // While the model thinks, the visitor can still change the shop. `approve` notices.
      const model = live ? modelFrom(this.env) : recording!;
      proposal = await propose(model, this.state().orders, request, language);
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      console.error(error);
      if (!recording) return { refused: "model" };
      proposal = await propose(recording, this.state().orders, request, language);
      recorded = true;
    }
    const { answer, calls, actions, read } = proposal;
    const plan = actions.length ? newPlan(crypto.randomUUID(), actions, read) : null;
    this.ctx.storage.kv.put("said", { request, answer, calls, recorded } satisfies Said);
    return this.save({ ...this.state(), plan });
  }

  async approve(plan: string, steps: number[]) {
    return this.change((state) => approve(state, plan, steps));
  }

  async decline(plan: string) {
    return this.change((state) => decline(state, plan));
  }

  async undo(change: number) {
    return this.change((state) => undo(state, change));
  }

  async reset(): Promise<Outcome> {
    this.ctx.storage.kv.delete("said");
    return this.save(newState());
  }

  override async alarm() {
    await this.ctx.storage.deleteAll();
  }

  private async change(action: (state: State) => State): Promise<Outcome> {
    try {
      return await this.save(action(this.state()));
    } catch (error) {
      if (error instanceof Refused) return { refused: error.code };
      throw error;
    }
  }

  private state = () => this.ctx.storage.kv.get<State>("state") ?? newState();
  private said = () => this.ctx.storage.kv.get<Said>("said") ?? null;

  private async save(state: State): Promise<Outcome> {
    this.ctx.storage.kv.put("state", state);
    await this.ctx.storage.setAlarm(Date.now() + ONE_DAY);
    return { view: look(state, this.said()) };
  }
}

/** What the page receives. */
function look(state: State, said: Said | null) {
  return {
    orders: state.orders,
    said,
    plan: state.plan && {
      ...state.plan,
      steps: state.plan.steps.map((step) => ({
        ...step,
        undoable: canBeUndone(step.action),
        inRequest: isInRequest(step.action, said?.request ?? ""),
      })),
    },
    history: state.history.map((change) => ({ ...change, undoable: isUndoable(state, change) })).reverse(),
  };
}
