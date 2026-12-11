import type { CSSProperties, ReactNode } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  XAxis,
  YAxis,
  ZAxis,
} from "recharts";
import { CountUp, Marker, reducedMotion, useProgress } from "../../ui/ResultsScreen";
import type { TaskResult } from "../simulation";
import type { TrapKind } from "../types";
import type { AgentView, MatchView } from "../view";
import { fmtMs, gameClock, KIND_LABEL, OUTCOME_LABEL, seatRange, TRAP_LABEL } from "./format";
import { standings } from "./Side";
import { type History, pointsAt, type Series } from "./series";

// The screen after a run, laid out like the Tetris results: one window, no
// scrolling, revealed in beats. The run replayed, smart against fast, points
// over the run, every task for every model, then one row of numbers per
// model. Each model keeps its colour and marker from the console.

const RACE_MS = 5000;
const BEAT = { race: 300, scatter: 700, time: 1200, tasks: 1700, table: 2300 };
const animate = !reducedMotion();
const AXIS = { fontFamily: "var(--font-mono)", fontSize: 11, fill: "var(--muted)" };

interface Row {
  a: AgentView;
  s: Series;
  rank: number;
  booked: number;
  aisle: number;
  /** Share of answers that were the best click, 0–1. */
  best: number | null;
  onTime: number | null;
  p50: number | null;
  p95: number | null;
  late: number;
  lost: number;
  traps: number;
  bad: number;
}

interface Props {
  view: MatchView;
  history: History;
  series: Map<string, Series>;
  mocked: boolean;
  onBack: () => void;
  onRunAgain: () => void;
}

export function Results({ view, history, series, mocked, onBack, onRunAgain }: Props) {
  const rows = toRows(view, series);
  const winner = rows[0];
  const tasks = Math.max(
    1,
    view.agents.reduce((n, a) => Math.max(n, a.results.length), 0),
  );
  return (
    <main className="page results bk-results" data-dense={rows.length > 8 || undefined} style={{ ["--n" as string]: rows.length }}>
      <header className="results-head reveal" style={delay(0)}>
        <div>
          <p className="results-kicker">
            {view.mode === "realtime" ? "Live mode" : "Paused mode"}, {view.browser ? "real browser" : "simulated"}, {tasks} task
            {tasks === 1 ? "" : "s"}, {gameClock(view.t)} of game time{mocked ? ". Preview with mocked models." : "."}
          </p>
          <h1 className="results-title">{winner && winner.a.points > 0 ? `${winner.a.name} wins` : "Nobody booked a seat"}</h1>
          <p className="results-rule">
            Most points wins: 100 for a booking that meets the task, +20 for the aisle, up to +30 for speed. A wrong booking scores 20 and costs a
            life.
          </p>
        </div>
        <ul className="results-legend" aria-label="Models">
          {view.agents.map((a) => (
            <li key={a.id}>
              <Marker shape={series.get(a.id)!.shape} color={series.get(a.id)!.color} />
              {a.name}
            </li>
          ))}
        </ul>
        <div className="btn-row results-actions">
          <button type="button" className="btn" onClick={onBack}>
            Back to tiles
          </button>
          <button type="button" className="btn primary" onClick={onRunAgain}>
            Run again
          </button>
        </div>
      </header>

      <Card area="race" title="The run, replayed" note="Points, played back." at={BEAT.race}>
        <Race rows={rows} history={history} end={view.t} />
      </Card>

      <Card area="scatter" title="Smart versus fast" note="Best clicks against time per click. Up is smarter, left is faster." at={BEAT.scatter}>
        <SmartFast rows={rows} />
      </Card>

      <Card area="time" title="Over the run" note="Points against game time. A dashed line marks each new task." at={BEAT.time}>
        <OverTime rows={rows} history={history} end={view.t} />
      </Card>

      <Card area="speed" title="Task by task" note="What each model did with each task, in finishing order." at={BEAT.tasks}>
        <TaskGrid rows={rows} tasks={tasks} />
      </Card>

      <section className="results-card results-table reveal" style={{ ...delay(BEAT.table), gridArea: "table" }} aria-label="Every number">
        <SummaryTable rows={rows} startDelay={BEAT.table + 200} />
      </section>
    </main>
  );
}

function Card({ area, title, note, at, children }: { area: string; title: string; note: string; at: number; children: ReactNode }) {
  return (
    <section className="results-card reveal" style={{ ...delay(at), gridArea: area }} aria-label={title}>
      <h2 className="section-title">{title}</h2>
      <p className="section-note">{note}</p>
      <div className="chart-box">{children}</div>
    </section>
  );
}

// ---------- the run replayed: bars reorder as models overtake ----------

function Race({ rows, history, end }: { rows: Row[]; history: History; end: number }) {
  const t = useProgress(BEAT.race + 400, RACE_MS);
  const at = t * end;
  const values = rows.map((r) => pointsAt(history, r.a.id, at));
  const max = Math.max(1, ...rows.map((r) => r.a.points));
  const done = t >= 1;
  const order = rows.map((r, i) => ({ r, v: values[i] })).sort((x, y) => (done ? x.r.rank - y.r.rank : y.v - x.v || x.r.rank - y.r.rank));
  const place = new Map(order.map((o, k) => [o.r.a.id, k]));
  return (
    <div className="race" style={{ ["--n" as string]: rows.length }} role="img" aria-label={`Final ranking: ${rows.map((r) => r.a.name).join(", ")}`}>
      {rows.map((r, i) => (
        <div
          key={r.a.id}
          className="race-row"
          data-winner={done && r.rank === 1 ? "true" : undefined}
          style={{ transform: `translateY(${(place.get(r.a.id) ?? i) * 100}%)` }}
        >
          <span className="race-rank">{done ? r.rank : (place.get(r.a.id) ?? i) + 1}</span>
          <span className="race-name">{r.a.name}</span>
          <span className="race-track">
            <span className="race-fill" style={{ width: `${(values[i] / max) * 100}%`, background: r.s.color }} />
          </span>
          <span className="race-value">{values[i]}</span>
        </div>
      ))}
      <span className="race-clock">{gameClock(at)}</span>
    </div>
  );
}

// ---------- charts ----------

function SmartFast({ rows }: { rows: Row[] }) {
  const pts = rows.filter((r) => r.p50 !== null && r.best !== null);
  const lo = Math.min(100, ...pts.map((r) => r.p50!)) / 1.6;
  const hi = Math.max(2000, ...pts.map((r) => r.p50!)) * 1.6;
  const yMin = Math.max(0, Math.floor(Math.min(100, ...pts.map((r) => r.best! * 100)) / 10 - 0.5) * 10);
  const ticks = [10, 30, 100, 300, 1000, 3000, 10_000, 30_000].filter((v) => v >= lo && v <= hi);
  const midX = Math.sqrt(lo * hi);
  const midY = (100 + yMin) / 2;
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ScatterChart margin={{ top: 8, right: 16, bottom: 0, left: -8 }}>
        <CartesianGrid stroke="var(--ink-faint)" strokeDasharray="2 4" />
        <ReferenceArea
          x1={lo}
          x2={midX}
          y1={midY}
          y2={100}
          fill="var(--ink-faint)"
          fillOpacity={0.35}
          stroke="none"
          label={{
            value: "fast and smart",
            position: "insideTopLeft",
            style: { ...AXIS, fontFamily: "var(--font-serif)", fontStyle: "italic", fontSize: 13 },
          }}
        />
        <XAxis
          dataKey="p50"
          type="number"
          scale="log"
          domain={[lo, hi]}
          ticks={ticks}
          tickFormatter={fmtMs}
          tick={AXIS}
          stroke="var(--ink-soft)"
          allowDataOverflow
        />
        <YAxis
          dataKey="best"
          type="number"
          domain={[yMin, 102]}
          tickFormatter={(v: number) => `${v}%`}
          tick={AXIS}
          stroke="var(--ink-soft)"
          width={48}
          allowDataOverflow
        />
        <ZAxis range={[200, 200]} />
        {pts.map((r, i) => (
          <Scatter
            key={r.a.id}
            name={r.a.name}
            data={[{ p50: r.p50, best: r.best! * 100 }]}
            fill={r.s.color}
            shape={r.s.shape}
            isAnimationActive={animate}
            animationBegin={BEAT.scatter + 300 + i * 120}
            animationDuration={600}
          />
        ))}
      </ScatterChart>
    </ResponsiveContainer>
  );
}

function OverTime({ rows, history, end }: { rows: Row[]; history: History; end: number }) {
  const N = 120;
  const data = Array.from({ length: N + 1 }, (_, k) => {
    const at = (k / N) * end;
    const point: Record<string, number> = { at };
    for (const r of rows) point[r.a.id] = pointsAt(history, r.a.id, at);
    return point;
  });
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 6, right: 12, bottom: 0, left: -8 }}>
        <CartesianGrid stroke="var(--ink-faint)" strokeDasharray="2 4" vertical={false} />
        <XAxis dataKey="at" type="number" domain={[0, end]} tickFormatter={gameClock} tick={AXIS} stroke="var(--ink-soft)" tickCount={6} />
        <YAxis tick={AXIS} stroke="var(--ink-soft)" width={48} allowDecimals={false} />
        {history.taskStarts.slice(1).map((s) => (
          <ReferenceLine
            key={s.index}
            x={s.t}
            stroke="var(--ink-soft)"
            strokeDasharray="3 3"
            label={{ value: `T${s.index + 1}`, position: "insideTopLeft", style: AXIS }}
          />
        ))}
        {[...rows].reverse().map((r) => (
          <Line
            key={r.a.id}
            dataKey={r.a.id}
            type="stepAfter"
            stroke={r.s.color}
            strokeWidth={r.rank === 1 ? 3 : 1.75}
            dot={false}
            isAnimationActive={animate}
            animationBegin={BEAT.time + 300}
            animationDuration={2200}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

/** Models down, tasks across; each cell is how that task ended for that model. */
function TaskGrid({ rows, tasks }: { rows: Row[]; tasks: number }) {
  return (
    <div
      className="bk-taskgrid"
      style={{ gridTemplateColumns: `minmax(90px, 150px) repeat(${tasks}, minmax(0, 1fr))`, ["--rows" as string]: rows.length + 1 }}
    >
      <span />
      {Array.from({ length: tasks }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: task numbers are fixed
        <span key={i} className="bk-tg-head">
          {i + 1}
        </span>
      ))}
      {rows.map((r, ri) => (
        <TaskRow key={r.a.id} row={r} tasks={tasks} at={BEAT.tasks + 300 + ri * 70} />
      ))}
      <ul className="bk-tg-key">
        <li data-o="booked">booked</li>
        <li data-o="aisle">booked, with aisle</li>
        <li data-o="bad-booking">wrong booking</li>
        <li data-o="missed">no booking</li>
      </ul>
    </div>
  );
}

function TaskRow({ row: r, tasks, at }: { row: Row; tasks: number; at: number }) {
  const byTask = new Map(r.a.results.map((x) => [x.task, x]));
  return (
    <>
      <span className="bk-tg-name">
        <Marker shape={r.s.shape} color={r.s.color} /> {r.a.name}
      </span>
      {Array.from({ length: tasks }, (_, i) => {
        const x = byTask.get(i);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: task numbers are fixed
          <span key={i} className="bk-tg-cell reveal" style={delay(at + i * 25)} data-o={cellKind(x)} title={cellTitle(i, x)}>
            {x ? cellMark(x) : ""}
          </span>
        );
      })}
    </>
  );
}

/** One word for a wrong booking's cause, to fit a cell. */
const TRAP_CELL: Record<TrapKind, string> = {
  featured: "banner",
  "wrong-show": "show",
  fee: "fee",
  budget: "budget",
  addon: "extra",
  split: "split",
  google: "google",
};

function cellKind(x: TaskResult | undefined): string {
  if (!x) return "none";
  if (x.outcome === "booked") return x.aisle ? "aisle" : "booked";
  return x.outcome === "bad-booking" ? "bad-booking" : "missed";
}

function cellMark(x: TaskResult): string {
  if (x.outcome === "booked") return `+${x.points}`;
  if (x.outcome === "bad-booking") return x.trap ? TRAP_CELL[x.trap] : "✕";
  return "–";
}

function cellTitle(i: number, x: TaskResult | undefined): string {
  if (!x) return `Task ${i + 1}: not played (out of lives)`;
  if (x.outcome === "booked") return `Task ${i + 1}: booked ${seatRange(x.seats)}${x.aisle ? " with the aisle" : ""}, +${x.points}`;
  return `Task ${i + 1}: ${OUTCOME_LABEL[x.outcome].toLowerCase()}${x.trap ? `, fell for ${TRAP_LABEL[x.trap]}` : ""}`;
}

// ---------- every number, one row per model ----------

function SummaryTable({ rows, startDelay }: { rows: Row[]; startDelay: number }) {
  const cols: { label: string; title: string; value: (r: Row) => number | null; fmt: (v: number) => string; better?: "high" | "low" }[] = [
    { label: "Points", title: "Total points", value: (r) => r.a.points, fmt: int, better: "high" },
    { label: "Booked", title: "Tasks booked with every requirement met", value: (r) => r.booked, fmt: int, better: "high" },
    { label: "Aisle", title: "Bookings that also got the aisle seat", value: (r) => r.aisle, fmt: int, better: "high" },
    { label: "Wrong", title: "Bookings that broke the task", value: (r) => r.bad, fmt: int, better: "low" },
    { label: "Best clicks", title: "Share of answers that were the best click", value: (r) => pctOf(r.best), fmt: pctFmt, better: "high" },
    { label: "In time", title: "Answers that arrived while the page still matched", value: (r) => pctOf(r.onTime), fmt: pctFmt, better: "high" },
    { label: "p50", title: "Median time per click", value: (r) => r.p50, fmt: fmtMs, better: "low" },
    { label: "p95", title: "Slowest 5% of clicks", value: (r) => r.p95, fmt: fmtMs, better: "low" },
    { label: "Too late", title: "Clicks on something that had already gone", value: (r) => r.late, fmt: int, better: "low" },
    { label: "Seats lost", title: "Selected seats another buyer took first", value: (r) => r.lost, fmt: int, better: "low" },
    { label: "Trap clicks", title: "Clicks that fell for a trap", value: (r) => r.traps, fmt: int, better: "low" },
  ];
  const tops = cols.map((c) => {
    const known = rows.map(c.value).filter((v): v is number => v !== null);
    if (!c.better || known.length < 2) return null;
    const top = c.better === "high" ? Math.max(...known) : Math.min(...known);
    return known.filter((v) => v === top).length * 2 <= known.length ? top : null;
  });
  return (
    <table className="metric-table">
      <thead>
        <tr>
          <th scope="col" className="mt-left">
            Model
          </th>
          {cols.map((c) => (
            <th key={c.label} scope="col" title={c.title}>
              {c.label}
            </th>
          ))}
          <th scope="col" className="mt-left">
            Lives
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r, ri) => (
          <tr key={r.a.id}>
            <th scope="row" className="mt-left">
              <span className="mt-rank">{r.rank}</span>
              <Marker shape={r.s.shape} color={r.s.color} />
              <span className="mt-name">{r.a.name}</span>
              <span className="mt-kind">{KIND_LABEL[r.a.kind]}</span>
            </th>
            {cols.map((c, ci) => {
              const v = c.value(r);
              return (
                <td key={c.label} data-top={tops[ci] !== null && v === tops[ci] ? "true" : undefined}>
                  <CountUp value={v} fmt={c.fmt} startDelay={startDelay + ri * 60} />
                </td>
              );
            })}
            <td className="mt-left mt-outcome">{r.a.out ? "out" : "♥".repeat(r.a.lives)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------- helpers ----------

const int = (v: number) => String(Math.round(v));
const pctFmt = (v: number) => `${Math.round(v)}%`;
const pctOf = (v: number | null) => (v === null ? null : v * 100);

function quantile(xs: number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

function toRows(view: MatchView, series: Map<string, Series>): Row[] {
  return standings(view).map((a, i) => {
    const st = a.stats;
    const booked = a.results.filter((r) => r.outcome === "booked");
    return {
      a,
      s: series.get(a.id)!,
      rank: i + 1,
      booked: booked.length,
      aisle: booked.filter((r) => r.aisle).length,
      best: st.decisions ? st.grades.best / st.decisions : null,
      onTime: st.decisions ? st.onTime / st.decisions : null,
      p50: quantile(st.latencies, 0.5),
      p95: quantile(st.latencies, 0.95),
      late: st.late,
      lost: st.seatsLost,
      traps: Object.entries(st.traps)
        .filter(([k]) => k !== "split")
        .reduce((n, [, v]) => n + (v ?? 0), 0),
      bad: a.results.filter((r) => r.outcome === "bad-booking").length,
    };
  });
}

function delay(ms: number) {
  return { ["--delay" as string]: `${ms}ms` } as CSSProperties;
}
