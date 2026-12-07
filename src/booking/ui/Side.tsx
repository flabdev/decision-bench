import type { ReactNode } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { AgentView, MatchView } from "../view";
import { fmtSecs, gameClock, median, TRAP_LABEL } from "./format";
import type { History, Series } from "./series";

// Beside the tiles: points over the run so far, this task in numbers, and a
// feed of what just happened.

export interface FeedItem {
  id: number;
  tone: "best" | "harmful" | "neutral";
  text: string;
}

export function standings(match: MatchView): AgentView[] {
  const booked = (a: AgentView) => a.results.filter((r) => r.outcome === "booked").length;
  return [...match.agents].sort(
    (a, b) => b.points - a.points || booked(b) - booked(a) || Number(a.out) - Number(b.out) || a.name.localeCompare(b.name),
  );
}

interface Props {
  match: MatchView;
  history: History;
  series: Map<string, Series>;
  feed: FeedItem[];
  hover: string | null;
  legend?: ReactNode;
}

export function Side({ match, history, series, feed, hover, legend }: Props) {
  const now = match.agents.flatMap((a) => a.results.filter((r) => r.task === match.taskIndex).map((r) => ({ a, r })));
  const bookedNow = now.filter((x) => x.r.outcome === "booked");
  const fastest = [...bookedNow].sort((x, y) => (x.r.bookedAtMs ?? 0) - (y.r.bookedAtMs ?? 0))[0];
  const trapsNow = new Map<string, number>();
  for (const a of match.agents)
    for (const l of a.log) if (l.task === match.taskIndex && l.trap && l.status === "ok") trapsNow.set(l.trap, (trapsNow.get(l.trap) ?? 0) + 1);
  const answerTimes = match.agents.flatMap((a) => a.log.filter((l) => l.task === match.taskIndex).map((l) => l.latencyMs));

  return (
    <aside className="bk-side">
      <section className="bk-panel bk-chart-panel">
        <h2>Points over the run</h2>
        <div className="bk-side-chart">
          <PointsChart match={match} history={history} series={series} hover={hover} />
        </div>
      </section>

      <section className="bk-panel">
        <h2>Task {match.taskIndex + 1}</h2>
        <dl className="bk-facts">
          <div>
            <dt>Booked</dt>
            <dd>
              {bookedNow.length} of {match.agents.length}
            </dd>
          </div>
          <div>
            <dt>Fastest</dt>
            <dd>{fastest ? `${fastest.a.name} ${fmtSecs(fastest.r.bookedAtMs ?? 0)}` : "–"}</dd>
          </div>
          <div>
            <dt>Median click</dt>
            <dd>{answerTimes.length ? fmtSecs(median(answerTimes)!) : "–"}</dd>
          </div>
          <div>
            <dt>Traps hit</dt>
            <dd>{trapsNow.size ? [...trapsNow].map(([k, n]) => `${TRAP_LABEL[k as keyof typeof TRAP_LABEL]} ×${n}`).join(", ") : "none yet"}</dd>
          </div>
        </dl>
      </section>

      <section className="bk-panel bk-feed-panel">
        <h2>Just now</h2>
        <ul className="bk-feed">
          {feed.map((f) => (
            <li key={f.id} data-tone={f.tone}>
              {f.text}
            </li>
          ))}
          {!feed.length && <li data-tone="neutral">Waiting for the first booking…</li>}
        </ul>
      </section>

      {legend}
    </aside>
  );
}

const AXIS = { fontFamily: "var(--font-mono)", fontSize: 10, fill: "var(--muted)" };

/** Every model's points against game time, live; a dashed line where each task opened. */
export function PointsChart({
  match,
  history,
  series,
  hover,
}: {
  match: MatchView;
  history: History;
  series: Map<string, Series>;
  hover: string | null;
}) {
  const samples = history.samples;
  const step = Math.max(1, Math.ceil(samples.length / 240));
  const data = samples.filter((_, i) => i % step === 0 || i === samples.length - 1).map((s) => ({ t: s.t, ...s.points }));
  const end = Math.max(1000, match.t);
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: -18 }}>
        <CartesianGrid stroke="var(--ink-faint)" strokeDasharray="2 4" vertical={false} />
        <XAxis dataKey="t" type="number" domain={[0, end]} tickFormatter={gameClock} tick={AXIS} stroke="var(--ink-soft)" tickCount={4} />
        <YAxis tick={AXIS} stroke="var(--ink-soft)" width={44} allowDecimals={false} />
        {history.taskStarts.slice(1).map((s) => (
          <ReferenceLine key={s.index} x={s.t} stroke="var(--ink-soft)" strokeDasharray="3 3" />
        ))}
        {match.agents.map((a) => (
          <Line
            key={a.id}
            dataKey={a.id}
            type="stepAfter"
            stroke={series.get(a.id)!.color}
            strokeWidth={hover === a.id ? 3 : 1.6}
            strokeOpacity={hover && hover !== a.id ? 0.35 : 1}
            dot={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}
