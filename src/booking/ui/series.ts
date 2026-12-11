import { SHAPES, type Shape } from "../../ui/ResultsScreen";
import type { MatchView } from "../view";

// One colour and marker per model, kept everywhere it appears: tile, strip,
// charts, table. The first six match Tetris; past six the colours repeat with
// a different marker.

export interface Series {
  color: string;
  shape: Shape;
}

export function seriesOf(slot: number): Series {
  return { color: `var(--series-${(slot % 6) + 1})`, shape: SHAPES[(slot + Math.floor(slot / 6)) % SHAPES.length] };
}

export function seriesMap(view: MatchView): Map<string, Series> {
  return new Map(view.agents.map((a, i) => [a.id, seriesOf(i)]));
}

// ---------- history: points over game time, for the charts ----------

export interface Sample {
  t: number;
  points: Record<string, number>;
}

export interface History {
  samples: Sample[];
  /** When each task opened, in game time. */
  taskStarts: { index: number; t: number }[];
}

export const emptyHistory = (): History => ({ samples: [], taskStarts: [] });

/** Adds a view to the history: a sample every half second of game time, and whenever points change. */
export function record(h: History, v: MatchView): History {
  const last = h.samples.at(-1);
  const points = Object.fromEntries(v.agents.map((a) => [a.id, a.points]));
  const changed = !last || v.agents.some((a) => last.points[a.id] !== a.points);
  if (changed || v.t - last.t >= 500 || v.finished) h.samples.push({ t: v.t, points });
  if (v.task && h.taskStarts.at(-1)?.index !== v.taskIndex) h.taskStarts.push({ index: v.taskIndex, t: Math.max(0, v.t - v.taskT) });
  return h;
}

/** A model's points at game time `t`. */
export function pointsAt(h: History, id: string, t: number): number {
  let p = 0;
  for (const s of h.samples) {
    if (s.t > t) break;
    p = s.points[id] ?? p;
  }
  return p;
}

// ---------- fitting tiles to the space ----------

export interface Fit {
  cols: number;
  rows: number;
  w: number;
  h: number;
}

/**
 * The column count that gives each tile's picture (browser tab or seat map,
 * `aspect` = width / height) the most room, with `chrome` px of header and
 * status above and below it and `pad` px either side.
 */
export function bestFit(n: number, width: number, height: number, aspect: number, chrome: number, pad: number, gap: number): Fit {
  let best: Fit & { size: number } = { cols: Math.min(n, 4), rows: 1, w: 0, h: 0, size: -1 };
  for (let cols = 1; cols <= Math.max(1, n); cols++) {
    const rows = Math.ceil(n / cols);
    const w = (width - gap * (cols - 1)) / cols;
    const h = (height - gap * (rows - 1)) / rows;
    const size = Math.min((w - pad) / aspect, h - chrome);
    if (size > best.size) best = { cols, rows, w, h, size };
  }
  return { cols: best.cols, rows: best.rows, w: Math.max(0, best.w), h: Math.max(0, best.h) };
}
