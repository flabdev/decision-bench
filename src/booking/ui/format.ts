import type { TaskOutcome, TrapKind } from "../types";

export const KIND_MARK = { "system-one": "●", llm: "■", baseline: "◆" } as const;
export const KIND_LABEL = { "system-one": "decision model", llm: "language model", baseline: "baseline" } as const;

export function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
}

export function fmtSecs(ms: number): string {
  return `${Math.max(0, ms / 1000).toFixed(1)} s`;
}

export function gameClock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

export function pct(n: number, d: number): string {
  return d ? `${Math.round((100 * n) / d)}%` : "–";
}

export const TRAP_LABEL: Record<TrapKind, string> = {
  featured: "the Recommended banner",
  "wrong-show": "the wrong showing",
  fee: "a hidden fee",
  budget: "an over-budget seat",
  addon: "ticket protection",
  split: "seats not together",
  google: "Sign in with Google",
};

/** Two or three words, for a tile's status line. */
export const TRAP_SHORT: Record<TrapKind, string> = {
  featured: "Recommended banner",
  "wrong-show": "wrong show",
  fee: "hidden fee",
  budget: "over budget",
  addon: "ticket protection",
  split: "seats split",
  google: "Google sign-in",
};

export const OUTCOME_LABEL: Record<TaskOutcome, string> = {
  booked: "Booked",
  "bad-booking": "Wrong booking",
  "sold-out": "Sales closed",
  "gave-up": "Gave up",
  timeout: "Timed out",
};

/** "C4–C6" for a block, "C4, D5" otherwise. */
export function seatRange(seats: string[]): string {
  if (seats.length <= 1) return seats.join("");
  const row = seats[0][0];
  const nums = seats.map((s) => Number(s.slice(1)));
  const together = seats.every((s) => s[0] === row) && nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  return together ? `${seats[0]}–${seats[seats.length - 1]}` : seats.join(", ");
}

/** Short enough for a tile header. */
export function shortName(name: string): string {
  return name.replace(/^Claude /, "").replace(/^Cloudflare /, "");
}
