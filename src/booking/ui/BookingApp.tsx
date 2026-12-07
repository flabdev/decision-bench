import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SourceInfo } from "../../arena/types";
import { ThemeToggle } from "../../ui/ThemeToggle";
import { BOOKING_PROFILES, bookingAgentsFor } from "../agents";
import { BookingMatch } from "../simulation";
import { type BookingAgentSpec, type BookingConfig, type ClockMode, DEFAULT_BOOKING_CONFIG } from "../types";
import { type MatchView, toView } from "../view";
import { fmtMs, fmtSecs, gameClock, OUTCOME_LABEL, rupees, seatRange, TRAP_LABEL } from "./format";
import { LINEUPS } from "./lineups";
import { FrameHub, LiveTab } from "./live";
import { Results } from "./Results";
import { type FeedItem, Side, standings } from "./Side";
import { Strip } from "./Strip";
import { bestFit, emptyHistory, type History, record, type Series, seriesMap } from "./series";
import { Tile } from "./Tile";

// The Grab the Seat console: every model booking on its own copy of Bench
// Cinemas, side by side, live.
//
//   Simulated: the game runs here in the page, reading and changing each
//   copy's state directly. Plays at any speed (?speed=4).
//   Real browser: the server runs the game, and a real Chromium tab per model
//   reads each page and clicks it. The page shows what the server streams, at 1×,
//   with each tile showing that model's tab live (or the drawn seat map).

const params = new URLSearchParams(location.search);
const SPEED = Math.max(0.25, Math.min(16, Number(params.get("speed")) || 1));

type Phase = "setup" | "running" | "paused" | "finished";
type Engine = "simulated" | "browser";
type Display = "browser" | "map";

/** A short run for showing it to someone; the full run climbs all twelve levels. */
const LENGTHS = [
  { tasks: 4, label: "Short", note: "4 tasks, levels 1–4, a few minutes" },
  { tasks: 12, label: "Full", note: "12 tasks, levels 1–12" },
] as const;

const MAX_MODELS = 16;

/** The mocked profiles as sources, so the picker has something before the server answers. */
const MOCK_SOURCES: SourceInfo[] = BOOKING_PROFILES.map((p) => ({
  id: p.id,
  label: p.label,
  kind: p.kind,
  description: p.description,
  live: false,
  available: true,
}));

export function BookingApp() {
  const [sources, setSources] = useState<SourceInfo[]>(MOCK_SOURCES);
  const [pick, setPick] = useState<string[]>(() => LINEUPS.find((l) => l.id === params.get("lineup"))?.sources ?? LINEUPS[0].sources);
  const [mode, setMode] = useState<ClockMode>(params.get("clock") === "paused" ? "frozen" : "realtime");
  const [engine, setEngine] = useState<Engine>(params.get("engine") === "browser" ? "browser" : "simulated");
  const [seed, setSeed] = useState(Number(params.get("seed")) || 1);
  const [tasks, setTasks] = useState(Number(params.get("tasks")) === 12 ? 12 : 4);
  const [phase, setPhase] = useState<Phase>("setup");
  const [view, setView] = useState<MatchView | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [watching, setWatching] = useState<string | null>(null);
  const [showResults, setShowResults] = useState(true);
  const [display, setDisplay] = useState<Display>("browser");
  const [error, setError] = useState<string | null>(null);
  const matchRef = useRef<BookingMatch | null>(null);
  const runIdRef = useRef<string | null>(null);
  const feedRef = useRef<FeedItem[]>([]);
  const prevRef = useRef<MatchView | null>(null);
  const historyRef = useRef<History>(emptyHistory());
  const hub = useMemo(() => new FrameHub(), []);
  useEffect(() => () => hub.close(), [hub]);

  // The server knows the configured models and whether each one can run.
  useEffect(() => {
    let live = true;
    fetch("/api/booking/sources")
      .then((r) => r.json())
      .then((list: SourceInfo[]) => {
        if (live && Array.isArray(list) && list.length) setSources(list);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const sourceById = (id: string) => sources.find((s) => s.id === id);
  const agents: BookingAgentSpec[] = pick.map((sourceId, i) => {
    const s = sourceById(sourceId);
    return { id: `m${i + 1}`, name: s?.label ?? sourceId, kind: s?.kind ?? "system-one", sourceId };
  });
  const hasLive = agents.some((a) => sourceById(a.sourceId)?.live);
  const note = hasLive
    ? "Real models run through the server, one Chromium tab each."
    : (LINEUPS.find((l) => sameLineup(l.sources, pick))?.note ?? "A custom line-up.");

  // A real model needs the server (keys live there, and each model gets a real tab).
  useEffect(() => {
    if (hasLive && engine === "simulated") setEngine("browser");
  }, [hasLive, engine]);

  // Rebuilt every render: the line-up is small, and its sources arrive from the server.
  const config: BookingConfig = { ...DEFAULT_BOOKING_CONFIG, seed, mode, tasks, agents };

  const show = (v: MatchView) => {
    feedRef.current = addToFeed(feedRef.current, prevRef.current, v);
    record(historyRef.current, v);
    prevRef.current = v;
    setView(v);
    if (v.finished) setPhase("finished");
  };

  // Simulated: real elapsed time × speed, capped per frame so a background tab doesn't fast-forward.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `show` only touches refs and setters
  useEffect(() => {
    if (phase !== "running" || engine !== "simulated") return;
    let last = performance.now();
    let raf = 0;
    const tick = () => {
      const m = matchRef.current;
      if (!m) return;
      const now = performance.now();
      const dt = Math.min(now - last, 100);
      last = now;
      m.step(dt * SPEED);
      show(toView(m));
      if (!m.finished) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [phase, engine]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== " " || engine !== "simulated" || e.target instanceof HTMLButtonElement || e.target instanceof HTMLInputElement) return;
      if (phase === "running" || phase === "paused") {
        e.preventDefault();
        setPhase(phase === "running" ? "paused" : "running");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, engine]);

  const start = async () => {
    setError(null);
    feedRef.current = [];
    historyRef.current = emptyHistory();
    prevRef.current = null;
    setShowResults(true);
    setWatching(null);
    hub.close();
    if (engine === "simulated") {
      const m = new BookingMatch(config, bookingAgentsFor(config));
      m.start();
      matchRef.current = m;
      show(toView(m));
      setPhase("running");
      return;
    }
    // Real browser: the server launches Chromium and runs the game; we follow its stream.
    setPhase("running");
    setView(null);
    try {
      const res = await fetch("/api/booking/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sources: pick, mode, seed, tasks }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      runIdRef.current = body.id;
      hub.follow(body.id);
      const es = new EventSource(`/api/booking/runs/${body.id}/events`);
      es.onmessage = (e) => {
        const v = JSON.parse(e.data) as MatchView;
        show(v);
        if (v.finished) es.close();
      };
      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) setPhase((p) => (p === "running" ? "finished" : p));
      };
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("setup");
    }
  };

  const stop = () => {
    if (engine === "simulated") {
      matchRef.current?.stop();
      if (matchRef.current) show(toView(matchRef.current));
      setPhase("finished");
    } else if (runIdRef.current) {
      void fetch(`/api/booking/runs/${runIdRef.current}/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    }
  };

  const v = phase === "setup" ? null : view;
  const editable = phase === "setup" || phase === "finished";
  const order = v ? standings(v) : [];
  const rankOf = new Map(order.map((a, i) => [a.id, i + 1]));
  const series = v ? seriesMap(v) : new Map<string, Series>();
  const live = !!v?.browser && display === "browser";

  if (v && phase === "finished" && showResults)
    return (
      <Results view={v} history={historyRef.current} series={series} mocked={!hasLive} onBack={() => setShowResults(false)} onRunAgain={start} />
    );

  return (
    <main className="page bk-stage">
      <header className="bk-bar">
        <h1 className="bk-brand">
          Grab the Seat <span>a decision-bench environment</span>
        </h1>
        {v && (
          <div className="bk-readout">
            <span>
              task <b>{Math.max(1, v.taskIndex + 1)}</b>/{v.tasks}
            </span>
            <span>
              level <b>{v.task?.level ?? 1}</b>
            </span>
            <span>
              mode <b>{v.mode === "realtime" ? "live" : "paused"}</b>
            </span>
            <span>
              <b>{v.browser ? "real browser" : "simulated"}</b>
            </span>
            <span>
              time <b>{gameClock(v.t)}</b>
            </span>
            <span>
              still in <b>{v.agents.filter((a) => !a.out).length}</b>/{v.agents.length}
            </span>
            {!v.browser && SPEED !== 1 && (
              <span>
                speed <b>{SPEED}×</b>
              </span>
            )}
          </div>
        )}
        <div className="bk-actions">
          {v?.browser && (
            // biome-ignore lint/a11y/useSemanticElements: a segmented control is a row of toggle buttons
            <div className="segmented" role="group" aria-label="Show">
              {(["browser", "map"] as const).map((d) => (
                <button key={d} type="button" aria-pressed={display === d} onClick={() => setDisplay(d)}>
                  {d === "browser" ? "Browsers" : "Seat maps"}
                </button>
              ))}
            </div>
          )}
          {editable && (
            <>
              <ModelPicker sources={sources} pick={pick} onChange={setPick} />
              {/* biome-ignore lint/a11y/useSemanticElements: a segmented control is a row of toggle buttons; a fieldset would draw its own box */}
              <div className="segmented" role="group" aria-label="Engine">
                {(["simulated", "browser"] as const).map((e) => (
                  <button key={e} type="button" aria-pressed={engine === e} onClick={() => setEngine(e)} disabled={hasLive && e === "simulated"}>
                    {e === "simulated" ? "Simulated" : "Real browser"}
                  </button>
                ))}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: as above */}
              <div className="segmented" role="group" aria-label="Mode">
                {(["realtime", "frozen"] as const).map((c) => (
                  <button key={c} type="button" aria-pressed={mode === c} onClick={() => setMode(c)}>
                    {c === "realtime" ? "Live" : "Paused"}
                  </button>
                ))}
              </div>
              {/* biome-ignore lint/a11y/useSemanticElements: as above */}
              <div className="segmented" role="group" aria-label="Length">
                {LENGTHS.map((l) => (
                  <button key={l.tasks} type="button" aria-pressed={tasks === l.tasks} title={l.note} onClick={() => setTasks(l.tasks)}>
                    {l.label}
                  </button>
                ))}
              </div>
              <label className="bk-field">
                <span>Seed</span>
                <input className="field" type="number" min={1} value={seed} onChange={(e) => setSeed(Math.max(1, Number(e.target.value) || 1))} />
              </label>
            </>
          )}
          {phase === "running" && engine === "simulated" && (
            <button type="button" className="btn" onClick={() => setPhase("paused")}>
              Pause
            </button>
          )}
          {phase === "paused" && (
            <button type="button" className="btn primary" onClick={() => setPhase("running")}>
              Resume
            </button>
          )}
          {(phase === "running" || phase === "paused") && (
            <button type="button" className="btn" onClick={stop}>
              Stop
            </button>
          )}
          {phase === "finished" && (
            <button type="button" className="btn" onClick={() => setShowResults(true)}>
              Results
            </button>
          )}
          {editable && (
            <button type="button" className="btn primary" onClick={start}>
              {phase === "finished" ? "Run again" : "Start"}
            </button>
          )}
          <a className="btn" href="/">
            Tetris
          </a>
          <ThemeToggle />
        </div>
      </header>

      {error && <p className="bk-error">Couldn't start the run: {error}</p>}
      {phase === "setup" && <Intro note={note} count={config.agents.length} live={hasLive} />}
      {phase === "running" && !v && <p className="bk-dim bk-starting">Launching Chromium, one tab per model…</p>}
      {v && (
        <>
          <Goal view={v} />
          <Strip view={v} series={series} hover={hover} onHover={setHover} />
          <div className="bk-main">
            <FitGrid count={v.agents.length} aspect={live ? 780 / 600 : 1.6}>
              {v.agents.map((a) => (
                <Tile
                  key={a.id}
                  view={v}
                  agent={a}
                  rank={rankOf.get(a.id)!}
                  series={series.get(a.id)!}
                  highlighted={hover === a.id}
                  onHover={setHover}
                  onOpen={v.browser ? setWatching : undefined}
                  live={live ? hub : undefined}
                />
              ))}
            </FitGrid>
            <Side
              match={v}
              history={historyRef.current}
              series={series}
              feed={feedRef.current}
              hover={hover}
              legend={live ? undefined : <Legend />}
            />
          </div>
        </>
      )}
      {v && watching && <BrowserPanel view={v} hub={hub} agentId={watching} onClose={() => setWatching(null)} />}
    </main>
  );
}

const TILE_CHROME = 132;
const TILE_PAD = 22;
const TILE_GAP = 10;

/** Lays the tiles out to fill the space: the column count that gives each tile's picture the most room. */
function FitGrid({ count, aspect, children }: { count: number; aspect: number; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fit = bestFit(count, size.w, size.h, aspect, TILE_CHROME, TILE_PAD, TILE_GAP);
  return (
    <div ref={ref} className="bk-grid-box">
      {size.w > 0 && (
        <div className="bk-grid" style={{ gridTemplateColumns: `repeat(${fit.cols}, ${fit.w}px)`, gridAutoRows: `${fit.h}px`, gap: `${TILE_GAP}px` }}>
          {children}
        </div>
      )}
    </div>
  );
}

/** One model's real browser tab, large and live, with what it clicked. */
function BrowserPanel({ view, hub, agentId, onClose }: { view: MatchView; hub: FrameHub; agentId: string; onClose: () => void }) {
  const a = view.agents.find((x) => x.id === agentId);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (!a) return null;
  return (
    <div className="bk-modal" role="dialog" aria-label={`${a.name}'s browser`}>
      <div className="bk-modal-box">
        <header>
          <b>{a.name}</b> · real Chromium tab on Bench Cinemas
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="bk-modal-body">
          <LiveTab hub={hub} agentId={agentId} label={`${a.name}'s browser tab`} />
          <ol className="bk-clicks">
            {[...a.log].reverse().map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the log only grows at the end
              <li key={i} data-tone={l.status === "ok" ? l.grade : "harmful"}>
                <span>{l.status === "ok" ? l.text : `${l.status}: ${l.text}`}</span>
                <em>{fmtMs(l.latencyMs)}</em>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}

let feedSeq = 0;

/** What changed since the last view, as feed lines, newest first. */
function addToFeed(feed: FeedItem[], prev: MatchView | null, next: MatchView): FeedItem[] {
  const items: Omit<FeedItem, "id">[] = [];
  if (!prev || prev.taskIndex !== next.taskIndex)
    items.push({ tone: "neutral", text: `Task ${next.taskIndex + 1} opens · level ${next.task?.level ?? 1}` });
  for (const a of next.agents) {
    const before = prev?.agents.find((x) => x.id === a.id);
    for (const r of a.results.slice(before?.results.length ?? 0)) {
      if (r.outcome === "booked")
        items.push({ tone: "best", text: `✓ ${a.name} booked ${seatRange(r.seats)} in ${fmtSecs(r.bookedAtMs ?? 0)} · +${r.points}` });
      else if (r.outcome === "bad-booking")
        items.push({ tone: "harmful", text: `✕ ${a.name} booked, but fell for ${r.trap ? TRAP_LABEL[r.trap] : "a trap"}` });
      else items.push({ tone: "harmful", text: `✕ ${a.name}: ${OUTCOME_LABEL[r.outcome].toLowerCase()}` });
    }
    const lateBefore = before?.stats.late ?? 0;
    if (a.stats.late > lateBefore && a.log.at(-1)?.page === "seats")
      items.push({ tone: "neutral", text: `${a.name} was too late: the seat had gone` });
    if (a.out && before && !before.out) items.push({ tone: "harmful", text: `${a.name} is out of lives` });
  }
  let out = feed;
  for (const item of items) out = [{ ...item, id: ++feedSeq }, ...out].slice(0, 9);
  return out;
}

function Goal({ view: v }: { view: MatchView }) {
  const t = v.task;
  if (!t) return null;
  const live = v.mode === "realtime";
  const left = Math.max(0, t.windowMs - v.taskT);
  const reveal = v.phase === "reveal" || v.phase === "done";
  const done = v.agents.filter((a) => a.results.at(-1)?.task === v.taskIndex);
  const booked = done.filter((a) => a.results.at(-1)?.outcome === "booked").length;
  return (
    <section className="bk-goal" data-reveal={reveal || undefined}>
      <div className="bk-goal-text">
        <span className="bk-goal-label">Task {t.index + 1}</span>
        <p>
          Book <b>{t.seats} seats together</b> for <b>{t.film}</b>, {t.day} {t.time}, at most <b>{rupees(t.maxPrice)}</b> a seat including fees
          {t.wantsAisle ? ", an aisle seat if possible" : ""}. No extras.
        </p>
      </div>
      <div className="bk-goal-clock">
        {reveal ? (
          <span className="bk-goal-done">
            {booked} of {done.length} booked
            {v.phase === "reveal" ? ` · next task in ${fmtSecs(v.revealLeft)}` : ""}
          </span>
        ) : live ? (
          <>
            <span>
              sales close in <b>{fmtSecs(left)}</b>
            </span>
            <span className="bk-goal-bar">
              <span style={{ width: `${(100 * left) / t.windowMs}%` }} />
            </span>
          </>
        ) : (
          <span>paused mode: the site waits while each model thinks</span>
        )}
      </div>
    </section>
  );
}

function Legend() {
  const items: [string, string][] = [
    ["free", "free"],
    ["over", "over budget"],
    ["fee", "booking fee"],
    ["taken", "sold"],
    ["flash", "just bought by someone else"],
    ["lost", "taken from under a model"],
    ["selected", "selected"],
    ["held", "held at checkout"],
    ["booked", "booked"],
  ];
  return (
    <section className="bk-panel">
      <h2>Seats</h2>
      <ul className="bk-legend" aria-label="Seat colours">
        {items.map(([state, label]) => (
          <li key={state}>
            <span className="bk-seat" data-state={state === "fee" ? "free" : state} data-fee={state === "fee" || undefined} />
            {label}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Two line-ups with the same models in the same order (a preset, not a hand-picked one). */
function sameLineup(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/**
 * Picks who plays: the configured models first (disabled with their reason when
 * they can't run), then the mocks and baselines. Ticking a model adds it to the
 * line-up, up to sixteen, in tick order.
 */
function ModelPicker({ sources, pick, onChange }: { sources: SourceInfo[]; pick: string[]; onChange: (ids: string[]) => void }) {
  const toggle = (id: string) => {
    if (pick.includes(id)) onChange(pick.filter((x) => x !== id));
    else if (pick.length < MAX_MODELS) onChange([...pick, id]);
  };
  const live = sources.filter((s) => s.live);
  const mocks = sources.filter((s) => !s.live);
  return (
    <details className="bk-picker">
      <summary title="Who plays">Models ({pick.length})</summary>
      <div className="bk-picker-list">
        {live.length > 0 && <h3>Models</h3>}
        {live.map((s) => (
          <ModelChoice key={s.id} source={s} on={pick.includes(s.id)} onToggle={toggle} />
        ))}
        <h3>Mock models</h3>
        {mocks.map((s) => (
          <ModelChoice key={s.id} source={s} on={pick.includes(s.id)} onToggle={toggle} />
        ))}
      </div>
    </details>
  );
}

function ModelChoice({ source, on, onToggle }: { source: SourceInfo; on: boolean; onToggle: (id: string) => void }) {
  return (
    <label className="bk-picker-item" title={source.available ? source.description : source.reason} data-off={!source.available || undefined}>
      <input type="checkbox" checked={on} disabled={!source.available} onChange={() => onToggle(source.id)} />
      <span>{source.label}</span>
      {!source.available && <em>{source.reason}</em>}
    </label>
  );
}

function Intro({ note, count, live }: { note: string; count: number; live: boolean }) {
  return (
    <section className="bk-intro">
      <p className="bk-kicker">A decision-bench environment</p>
      <h2 className="bk-intro-title">Every model books cinema seats. Other buyers won't wait.</h2>
      <p>
        Each task, all {count} models get the same booking to make on <b>Bench Cinemas</b>, a site we run ourselves: sign in, find the show, pick the
        seats, pay. Each model works on its own copy of the site, with the same shows and the same other buyers at the same moments, and every click
        is one decision.
      </p>
      <ul className="bk-intro-list">
        <li>
          <b>Live</b>: other buyers keep taking seats and holds count down while a model thinks. A slow model finds its seats gone.
        </li>
        <li>
          <b>Paused</b>: the site waits for each answer, so only the quality of the choices counts.
        </li>
        <li>
          Traps on the way: a "Recommended" showing at the wrong time, a row with a booking fee that breaks the budget, ticket protection ticked by
          default, seats with a gap between them.
        </li>
        <li>
          A booking that breaks the task, or none at all, costs a life. Three lives each. Tasks ask for more seats, in less time, as levels rise.
        </li>
      </ul>
      <p className="bk-dim">
        {note} {live ? "" : "Every model here is mocked."}
      </p>
    </section>
  );
}
