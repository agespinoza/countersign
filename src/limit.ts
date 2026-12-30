/** Counts the requests to the AI of one day. There is one object per day, and it deletes itself. */

import { DurableObject } from "cloudflare:workers";

const TWO_DAYS = 2 * 24 * 60 * 60 * 1000;

export class DailyLimit extends DurableObject<Env> {
  /** Counts one request, or returns false if the visitor or the whole site has no more today. */
  async take(visitor: string): Promise<boolean> {
    const { kv } = this.ctx.storage;
    const mine = kv.get<number>(visitor) ?? 0;
    const all = kv.get<number>("site") ?? 0;
    if (mine >= this.env.PER_VISITOR || all >= this.env.PER_SITE) return false;
    kv.put(visitor, mine + 1);
    kv.put("site", all + 1);
    await this.ctx.storage.setAlarm(Date.now() + TWO_DAYS);
    return true;
  }

  override async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

/** The address is never stored: only a hash that changes every day. */
export async function takeOne(env: Env, address: string): Promise<boolean> {
  const day = new Date().toISOString().slice(0, 10);
  const bytes = new TextEncoder().encode(`${env.SALT}|${day}|${address}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
  return env.LIMITS.getByName(day).take(hash);
}
