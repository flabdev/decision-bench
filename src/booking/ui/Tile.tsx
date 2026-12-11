import { Marker } from "../../ui/ResultsScreen";
import { ROWS, SEATS_PER_ROW } from "../types";
import type { AgentView, MatchView } from "../view";
import { fmtMs, fmtSecs, KIND_LABEL, median, OUTCOME_LABEL, pct, seatRange, TRAP_SHORT } from "./format";
import { type FrameHub, LiveTab } from "./live";
import type { Series } from "./series";

// One model on its own copy of the site: where it is in the booking, its seat
// map as it sees it (or, in a real-browser run, its live browser tab), its
// numbers so far, and what it is doing right now. The tile fills the cell the
// console gives it; the picture takes whatever room is left.

const STEPS: { label: string; pages: string[] }[] = [
  { label: "Login", pages: ["signin", "forgot"] },
  { label: "Shows", pages: ["shows"] },
  { label: "Seats", pages: ["seats"] },
  { label: "Pay", pages: ["checkout"] },
  { label: "Done", pages: ["booked"] },
];

const SEAT_STATE = { f: "free", o: "over", t: "taken", x: "flash", l: "lost", s: "selected", h: "held", b: "booked" } as const;

interface Props {
  view: MatchView;
  agent: AgentView;
  rank: number;
  series: Series;
  highlighted: boolean;
  onHover: (id: string | null) => void;
  onOpen?: (id: string) => void;
  /** Show the model's live browser tab instead of the drawn seat map. */
  live?: FrameHub;
}

export function Tile({ view, agent: a, rank, series, highlighted, onHover, onOpen, live }: Props) {
  const result = a.results.at(-1);
  const current = result?.task === view.taskIndex ? result : undefined;
  const page = a.site?.page ?? "signin";
  const stepIdx = STEPS.findIndex((s) => s.pages.includes(page));
  const tone = a.out && !current ? "out" : current ? (current.outcome === "booked" ? "booked" : "failed") : "working";

  return (
    <article
      className="bk-tile"
      data-tone={tone}
      data-hl={highlighted || undefined}
      data-lost={a.lostRecently || undefined}
      onMouseEnter={() => onHover(a.id)}
      onMouseLeave={() => onHover(null)}
    >
      <header className="bk-tile-head">
        <span className="bk-rank">{rank}</span>
        <Marker shape={series.shape} color={series.color} />
        <span className="bk-name" title={`${a.name}, ${KIND_LABEL[a.kind]}`}>
          {a.name}
        </span>
        <span className="bk-lives" title={`${a.lives} of ${view.lives} lives left`}>
          {Array.from({ length: view.lives }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length row of hearts
            <span key={i} data-on={i < a.lives || undefined}>
              ♥
            </span>
          ))}
        </span>
        <span className="bk-points">{a.points}</span>
      </header>

      <ol className="bk-steps" aria-label="Progress">
        {STEPS.map((s, i) => (
          <li key={s.label} data-state={i < stepIdx ? "done" : i === stepIdx ? "now" : undefined}>
            {s.label}
          </li>
        ))}
      </ol>

      <div className="bk-tile-body">
        {live ? (
          <button type="button" className="bk-live-box" onClick={() => onOpen?.(a.id)} title="Open this tab large">
            <LiveTab hub={live} agentId={a.id} label={`${a.name}'s browser tab`} />
            <span className="bk-live-wait">opening Chromium…</span>
          </button>
        ) : onOpen ? (
          <button type="button" className="bk-map-box" onClick={() => onOpen(a.id)} title="Open this model's browser tab large">
            {a.site && <SeatMap view={view} agent={a} />}
          </button>
        ) : (
          a.site && <SeatMap view={view} agent={a} />
        )}
      </div>

      <TileStats agent={a} />

      <footer className="bk-tile-foot">
        <Status view={view} agent={a} />
      </footer>
    </article>
  );
}

/** The run so far for this model, in the same terms as the results table. */
function TileStats({ agent: a }: { agent: AgentView }) {
  const s = a.stats;
  const booked = a.results.filter((r) => r.outcome === "booked").length;
  const p50 = median(s.latencies);
  const items: [string, string][] = [
    ["booked", `${booked}/${a.results.length}`],
    ["best", pct(s.grades.best, s.decisions)],
    ["p50", p50 === null ? "–" : fmtMs(p50)],
    ["late", String(s.late)],
  ];
  return (
    <p className="bk-tile-stats" title="Tasks booked, best clicks, median time per click, clicks that came too late">
      {items.map(([k, v]) => (
        <span key={k}>
          {k} <b>{v}</b>
        </span>
      ))}
    </p>
  );
}

function SeatMap({ view, agent: a }: { view: MatchView; agent: AgentView }) {
  const s = a.site!;
  return (
    <div className="bk-map" data-looking={s.looking || undefined} data-wrong={s.wrongShow ? true : undefined}>
      <div className="bk-screen">{s.wrongShow ? `wrong show: ${s.wrongShow.day} ${s.wrongShow.time}` : s.looking ? "screen" : pageHint(s.page)}</div>
      <div className="bk-seats" style={{ gridTemplateColumns: `auto repeat(${SEATS_PER_ROW}, 1fr)` }}>
        {ROWS.map((r, ri) => (
          <Row key={r} row={r}>
            {Array.from({ length: SEATS_PER_ROW }, (_, k) => {
              const code = s.seats[ri * SEATS_PER_ROW + k] as keyof typeof SEAT_STATE;
              const id = `${r}${k + 1}`;
              return <span key={id} className="bk-seat" data-state={SEAT_STATE[code]} data-fee={s.feeRows.includes(r) || undefined} />;
            })}
          </Row>
        ))}
      </div>
      {s.holdLeft !== null && (
        <div className="bk-hold" title="Seat hold">
          <span style={{ width: `${(100 * s.holdLeft) / s.holdMs}%` }} />
          <em>hold {fmtSecs(s.holdLeft)}</em>
        </div>
      )}
      {view.mode === "frozen" && s.page !== "booked" && <div className="bk-sitetime">sales close in {fmtSecs(s.windowMs - s.time)}</div>}
    </div>
  );
}

function Row({ row, children }: { row: string; children: React.ReactNode }) {
  return (
    <>
      <span className="bk-row-label">{row}</span>
      {children}
    </>
  );
}

function pageHint(page: string): string {
  return page === "signin" ? "signing in" : page === "forgot" ? "lost on 'forgot password'" : "choosing a show";
}

function Status({ view, agent: a }: { view: MatchView; agent: AgentView }) {
  const result = a.results.at(-1);
  if (result && result.task === view.taskIndex) {
    const ok = result.outcome === "booked";
    return (
      <div className="bk-status" data-tone={ok ? "best" : "harmful"}>
        <b>
          {ok ? "✓" : "✕"} {OUTCOME_LABEL[result.outcome]}
        </b>
        {ok && <span>{seatRange(result.seats)}</span>}
        {ok && result.bookedAtMs !== undefined && <span>in {fmtSecs(result.bookedAtMs)}</span>}
        {!ok && result.trap && <span className="bk-why">{TRAP_SHORT[result.trap]}</span>}
        <span className="bk-plus">{ok ? `+${result.points}` : result.points ? `+${result.points}` : "−1 ♥"}</span>
      </div>
    );
  }
  if (a.out)
    return (
      <div className="bk-status" data-tone="out">
        Out of lives
      </div>
    );
  if (a.busy) {
    return (
      <div className="bk-status" data-tone="browser">
        <span className="bk-dots" aria-hidden="true" />
        <b>browser {a.busy}…</b>
      </div>
    );
  }
  const last = a.log.at(-1);
  const lastHere = last && last.task === view.taskIndex ? last : undefined;
  return (
    <div className="bk-status" data-tone={a.thinkingMs !== null ? "thinking" : (lastHere?.grade ?? "idle")}>
      {a.thinkingMs !== null ? (
        <>
          <span className="bk-dots" aria-hidden="true" />
          <b>thinking</b>
          <span className="bk-ms">{fmtMs(a.thinkingMs)}</span>
        </>
      ) : lastHere ? (
        <>
          <b className="bk-last" title={lastHere.text}>
            {lastHere.status === "late" ? `Too late: ${lastHere.text}` : lastHere.text}
          </b>
          <span className="bk-ms">{fmtMs(lastHere.latencyMs)}</span>
        </>
      ) : (
        <b>opening the site…</b>
      )}
    </div>
  );
}
