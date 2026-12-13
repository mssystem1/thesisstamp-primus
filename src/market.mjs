import { keccak256, toHex } from "viem";
import { z } from "zod";

export const PAPER_RULES = "pulse-verify-price-touch-v1";
const minute = 60_000;
const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const price = z.number().finite().positive();
const label = z.string().min(1).max(100);
const marketIdentity = z.object({
  venue: label, symbol: label, instrumentType: label, timeframe: label,
}).strict();
const costBps = z.number().min(0).max(100);
const bar = z.object({
  start: timestamp, end: timestamp, open: price, high: price, low: price, close: price,
}).strict().refine(row => row.start % minute === 0 && row.end - row.start === minute &&
  row.high >= Math.max(row.open, row.close, row.low) && row.low <= Math.min(row.open, row.close));

export const planSchema = z.object({
  market: marketIdentity, direction: z.enum(["long", "short"]),
  entry: price, stop: price, target: price, expiresAt: timestamp, costBps,
}).strict().refine(plan => plan.direction === "long"
  ? plan.stop < plan.entry && plan.entry < plan.target
  : plan.target < plan.entry && plan.entry < plan.stop, "Entry, stop and target do not match the trade direction");
export const marketSnapshot = z.object({
  market: marketIdentity, from: timestamp, through: timestamp, complete: z.literal(true),
  costBps, bars: z.array(bar).max(600),
}).strict();

const digest = value => keccak256(toHex(JSON.stringify(value)));
export const planDigest = plan => digest(["thesisstamp-review-v1", PAPER_RULES, planSchema.parse(plan)]);
export const outcomeDigest = (id, outcome) => digest([PAPER_RULES, id, outcome.status, outcome.netR, outcome.observedAt]);

export function observationWindow(lockedAt, expiry, now) {
  return { from: Math.ceil(lockedAt / minute) * minute, until: Math.floor(Math.min(expiry, now) / minute) * minute };
}

export function marketUrl(endpoint, market, from, until) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams({ ...market, action: "snapshot", from: String(from), until: String(until) }).toString();
  return url.href;
}

export async function readSnapshot(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8_000) });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json") || !response.body) {
    throw new Error("The evidence endpoint did not return a market snapshot");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      bytes += part.value.byteLength;
      if (bytes > 512 * 1024) throw new Error("The evidence response exceeds the configured limit");
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return z.object({ snapshot: marketSnapshot }).parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).snapshot;
}

/** Evaluate completed price bars after the lock. The provider declares coverage across trading sessions. */
export function evaluatePaperObservation(plan, snapshot, from, until, asOf) {
  if (["venue", "symbol", "instrumentType", "timeframe"].some(key => plan.market[key] !== snapshot.market[key]) ||
    snapshot.from !== from || snapshot.through !== until || until <= from || until > asOf || plan.costBps !== snapshot.costBps) {
    throw new Error("Market evidence is outside the setup window, instrument or locked cost policy");
  }
  let previousEnd = from;
  for (const row of snapshot.bars) {
    if (row.start < previousEnd || row.end > until) throw new Error("Market bars overlap or exceed the setup window");
    previousEnd = row.end;
  }
  const sign = plan.direction === "long" ? 1 : -1;
  const risk = Math.abs(plan.entry - plan.stop);
  const resolved = (status, exit, observedAt) => ({
    status, observedAt, netR: Number(((sign * (exit - plan.entry) - (plan.entry + exit) * snapshot.costBps / 10_000) / risk).toFixed(6)),
  });
  const ambiguous = observedAt => ({ status: "unresolved", observedAt, netR: null });
  let active = false;
  for (const row of snapshot.bars) {
    const stopTouched = sign === 1 ? row.low <= plan.stop : row.high >= plan.stop;
    const targetTouched = sign === 1 ? row.high >= plan.target : row.low <= plan.target;
    if (!active) {
      if (row.low > plan.entry || row.high < plan.entry) continue;
      if (stopTouched || targetTouched) return ambiguous(row.end);
      active = true;
      continue;
    }
    if (sign * (row.open - plan.stop) <= 0) return resolved("stopped_out", row.open, row.start);
    if (sign * (row.open - plan.target) >= 0) return resolved("target_hit", plan.target, row.start);
    if (stopTouched && targetTouched) return ambiguous(row.end);
    if (stopTouched) return resolved("stopped_out", plan.stop, row.end);
    if (targetTouched) return resolved("target_hit", plan.target, row.end);
  }
  if (asOf < plan.expiresAt) return { status: active ? "active" : "awaiting_entry" };
  if (!active) return { status: "expired", netR: null, observedAt: until };
  const last = snapshot.bars.at(-1);
  return last ? resolved("time_exit", last.close, last.end) : ambiguous(until);
}
