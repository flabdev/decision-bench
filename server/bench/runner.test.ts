import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArenaEvent, RunConfig, TetrisAgent } from "../../src/arena/types";
import type { SiteCopy } from "../../src/booking/site";
import { mockSourceFor } from "../../src/mock/mockSource";
import { bookingSources } from "../booking/sources";
import { type BookingBenchConfig, parseBench } from "./config";
import { type BenchEntrant, resolveEntrants } from "./entrants";
import { type MatchPlan, planMatches } from "./plan";
import { type MatchOutcome, outcomeOf, quorum, ResumeMismatchError, type RunnerHarness, type RunOptions, runMatches, writeManifest } from "./runner";

const entrant = (id: string, label: string, kind: BenchEntrant["kind"]): BenchEntrant => ({ id, label, kind, live: false });
const MOCKS = [
  entrant("jev", "Jev", "system-one"),
  entrant("llm-fast", "LLM Fast", "llm"),
  entrant("heuristic", "Heuristic", "baseline"),
  entrant("random", "Random", "baseline"),
];
const NEVER: TetrisAgent = { request() {} };

/** The Tetris config of a plan; the booking helpers below never see a booking plan. */
function tetrisConfig(plan: MatchPlan): RunConfig {
  if (plan.environment !== "tetris") throw new Error("expected a tetris plan");
  return plan.config;
}

function mockAgents(plan: MatchPlan) {
  const cfg = tetrisConfig(plan);
  return cfg.agents.map((spec) => mockSourceFor(cfg, spec));
}

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "bench-runner-"));
}

function readEvents(file: string): ArenaEvent[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as ArenaEvent);
}

/** Booking events, read loosely: they carry fields the Tetris union above does not. */
type BookingEventRecord = { t: string; agentId?: string; status?: string; outcome?: string };

function readBookingEvents(file: string): BookingEventRecord[] {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as BookingEventRecord);
}

function fastOpts(outDir: string, overrides: Partial<RunOptions> = {}): RunOptions {
  // browser: false keeps booking benches headless unless a test opts into a real (or injected) browser.
  return { outDir, agentsFor: mockAgents, pace: "fast", stopWhenFinished: 0.75, browser: false, ...overrides };
}

/** A harness that carries clicks out on the site directly, rejecting the act calls `reject` marks. */
function directHarness(reject?: (call: number) => boolean): RunnerHarness {
  let acts = 0;
  return {
    async open() {},
    async perceive(_id: string, site: SiteCopy) {
      return { text: site.observation(), options: site.options() };
    },
    async act(_id: string, site: SiteCopy, key) {
      if (reject?.(++acts)) throw new Error("the page changed under the click");
      if (!site.options().some((o) => o.key === key)) return "late";
      site.apply(key);
      return "ok";
    },
  };
}

/** A local stand-in for the Decisions API: every turn is answered with its first option. */
function fakeDecisionServer() {
  return Bun.serve({
    port: 0,
    fetch: async (req) => {
      if (new URL(req.url).pathname !== "/v1/systemone") return new Response("Not found", { status: 404 });
      const body = (await req.json()) as { questions: { choice: { criteria: Record<string, string> } } };
      const choice = Object.keys(body.questions.choice.criteria)[0];
      return Response.json({ answers: { choice: { choice, probabilities: {}, confidence: 1 } }, usage: { input_tokens: 1, output_tokens: 1 } });
    },
  });
}

describe("planMatches", () => {
  const cfg = parseBench({ name: "t", seeds: [1], clocks: ["frozen", "realtime"], tetris: { maxPieces: 40 }, models: ["jev"] });

  test("one match per clock and seed, with the entrants as agents", () => {
    const plans = planMatches(cfg, MOCKS.slice(0, 2));
    expect(plans.map((p) => p.key)).toEqual(["described-frozen-seed1", "described-realtime-seed1"]);
    const first = tetrisConfig(plans[0]);
    expect(plans[0].variant).toBe("described");
    expect(first.mode).toBe("frozen");
    expect(first.seed).toBe(1);
    expect(first.maxPieces).toBe(100);
    expect(first.targetLines).toBe(0);
    expect(first.agents).toEqual([
      { id: "jev", name: "Jev", kind: "system-one", sourceId: "jev" },
      { id: "llm-fast", name: "LLM Fast", kind: "llm", sourceId: "llm-fast" },
    ]);
  });

  test("a frozen match gives every board frozenPieces and ends when all are done; a realtime one keeps the stop share", () => {
    const sized = parseBench({
      name: "t",
      seeds: [1],
      clocks: ["frozen", "realtime"],
      tetris: { frozenPieces: 30 },
      limits: { stopWhenFinished: 0.5 },
      models: ["jev"],
    });
    const [frozenPlan, realtimePlan] = planMatches(sized, MOCKS.slice(0, 2));
    const frozen = tetrisConfig(frozenPlan);
    const realtime = tetrisConfig(realtimePlan);
    expect(frozen.mode).toBe("frozen");
    expect(frozen.maxPieces).toBe(30);
    expect(frozen.maxDurationMs).toBe(30 * 31_000);
    expect(frozenPlan.stopShare).toBe(1);
    expect(realtime.mode).toBe("realtime");
    expect(realtime.maxPieces).toBe(sized.maxPieces);
    expect(realtimePlan.stopShare).toBe(0.5);
  });

  test("a frozen sprint40 keeps maxPieces, so 40 lines can be reached, and runs for that many pieces", () => {
    const sprint = parseBench({
      name: "t",
      seeds: [1],
      clocks: ["frozen", "realtime"],
      tetris: { goal: "sprint40", maxPieces: 200, frozenPieces: 100 },
      models: ["jev"],
    });
    const [frozenPlan] = planMatches(sprint, MOCKS.slice(0, 2));
    const frozen = tetrisConfig(frozenPlan);
    expect(frozen.targetLines).toBe(40);
    expect(frozen.maxPieces).toBe(200);
    expect(frozen.maxDurationMs).toBe(200 * 31_000);
    expect(frozenPlan.stopShare).toBe(1);
  });

  test("sprint40 sets the line target to 40", () => {
    const sprint = parseBench({ name: "t", tetris: { goal: "sprint40" }, models: ["jev"] });
    expect(tetrisConfig(planMatches(sprint, MOCKS)[0]).targetLines).toBe(40);
  });
});

describe("booking benches", () => {
  const bookingCfg = (over: Partial<BookingBenchConfig> = {}): BookingBenchConfig => ({
    ...parseBench({ name: "bk", environment: "booking", booking: { tasks: 2, browser: false }, models: ["bk-oracle"] }),
    ...over,
  });
  const BOOKING_MOCKS = [entrant("bk-oracle", "Oracle", "baseline"), entrant("bk-keyword", "Keyword bot", "baseline")];
  /** The booking settings recorded in settings.json, so a resume can compare them. */
  const settings = { tasks: 2, lives: 3, maxSteps: 30, browser: false };

  test("plays a mock booking bench headless and writes one log per match", async () => {
    const outDir = tempDir();
    const cfg = bookingCfg({ seeds: [1, 2], clocks: ["frozen", "realtime"] });
    const plans = planMatches(cfg, BOOKING_MOCKS);
    // variants, then clocks, then seeds.
    expect(plans.map((p) => p.key)).toEqual(["standard-frozen-seed1", "standard-frozen-seed2", "standard-realtime-seed1", "standard-realtime-seed2"]);
    const outcomes = await runMatches(plans, fastOpts(outDir, { booking: settings }));
    expect(outcomes.map((o) => o.status)).toEqual(["played", "played", "played", "played"]);
    for (const plan of plans) {
      const events = readEvents(join(outDir, `${plan.key}.jsonl`));
      expect(events[events.length - 1].t).toBe("run_finished");
    }
    await writeManifest(outDir, cfg, outcomes);
    expect(JSON.parse(readFileSync(join(outDir, "bench.json"), "utf8")).environment.id).toBe("booking");
  }, 30_000);

  test("a step the browser rejects ends that model's task, not the match", async () => {
    const plans = planMatches(bookingCfg({ seeds: [1], clocks: ["frozen"] }), BOOKING_MOCKS);
    // The browser rejects the second click of the match: the model whose click it was loses
    // that task as gave-up, but the browser is up, so the match plays on to run_finished.
    const outDir = tempDir();
    // The rejected click is logged as an error on purpose; keep it out of the test output.
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    const outcomes = await runMatches(
      plans,
      fastOpts(outDir, { pace: "wall", browser: true, booking: settings, harnessFor: async () => directHarness((n) => n === 2) }),
    ).finally(() => quiet.mockRestore());
    expect(outcomes.map((o) => o.status)).toEqual(["played"]);
    const events = readBookingEvents(outcomes[0].file);
    expect(events.at(-1)?.t).toBe("run_finished");
    expect(events.some((e) => e.t === "task_finished" && e.outcome === "gave-up")).toBe(true);

    // Only a browser that is gone cuts the match short: its log has no run_finished, so a re-run plays it again.
    const cut = tempDir();
    const dead: RunnerHarness = { ...directHarness(), disconnected: () => true };
    const cutOutcomes = await runMatches(plans, fastOpts(cut, { pace: "wall", browser: true, booking: settings, harnessFor: async () => dead }));
    expect(cutOutcomes.map((o) => o.status)).toEqual(["played"]);
    expect(readBookingEvents(cutOutcomes[0].file).some((e) => e.t === "run_finished")).toBe(false);
  }, 30_000);

  test("an inline model plays a booking match headless through its own config", async () => {
    const server = fakeDecisionServer();
    try {
      const outDir = tempDir();
      const cfg = parseBench({
        name: "bk-inline",
        environment: "booking",
        seeds: [1],
        clocks: ["frozen"],
        booking: { tasks: 1, browser: false },
        models: [
          { id: "local-fake", label: "Local fake", adapter: "decision", baseUrl: `http://127.0.0.1:${server.port}`, model: "fake" },
          "bk-oracle",
        ],
      });
      // The inline model has no models.json entry; resolveEntrants carries its config, and the
      // runner passes it to bookingAgentFor, so no store lookup (and no "Unknown model") happens.
      const entrants = resolveEntrants(cfg.models, bookingSources(), {});
      expect(entrants[0].model).toBeDefined();
      const outcomes = await runMatches(
        planMatches(cfg, entrants),
        fastOpts(outDir, { pace: "wall", booking: { tasks: 1, lives: 3, maxSteps: 30, browser: false }, bookingEntrants: entrants }),
      );
      expect(outcomes.map((o) => o.status)).toEqual(["played"]);
      const events = readBookingEvents(outcomes[0].file);
      expect(events.at(-1)?.t).toBe("run_finished");
      const decisions = events.filter((e) => e.t === "decision" && e.agentId === "local-fake");
      expect(decisions.length).toBeGreaterThan(0);
      expect(decisions.every((e) => e.status === "ok")).toBe(true);
    } finally {
      server.stop(true);
    }
  }, 30_000);
});

describe("quorum", () => {
  test("rounds the share of boards up, and never below one", () => {
    expect(quorum(1, 0.75)).toBe(1);
    expect(quorum(4, 0.75)).toBe(3);
    expect(quorum(12, 0.75)).toBe(9);
    expect(quorum(2, 0.75)).toBe(2);
    expect(quorum(3, 1)).toBe(3);
  });
});

describe("frozen fairness", () => {
  test("both boards place the same pieces on the frozen clock, and nobody is stopped early", async () => {
    const fair = parseBench({ name: "t", seeds: [1], clocks: ["frozen"], tetris: { frozenPieces: 30 }, models: ["jev"] });
    const pair = [entrant("jev", "Jev", "system-one"), entrant("llm-frontier", "Frontier LLM", "llm")];
    const [plan] = planMatches(fair, pair);
    const [outcome] = await runMatches([plan], fastOpts(tempDir()));
    expect(outcome.status).toBe("played");
    const events = readEvents(outcome.file);
    expect(events[events.length - 1]).toMatchObject({ t: "run_finished" });
    expect(events[events.length - 1]).not.toMatchObject({ reason: "stopped" });
    for (const id of ["jev", "llm-frontier"]) {
      const locks = events.filter((e) => e.t === "lock" && e.agentId === id).length;
      const finished = events.find((e) => e.t === "episode_finished" && e.agentId === id);
      expect(finished?.t === "episode_finished" && finished.outcome).toBe("survived");
      expect(locks).toBe(30);
    }
  }, 20_000);
});

describe("runMatches", () => {
  const cfg = parseBench({ name: "t", seeds: [1], clocks: ["frozen", "realtime"], tetris: { maxPieces: 40 }, models: ["jev"] });

  test("plays every match to the end, writing one JSONL file each", async () => {
    const outDir = join(tempDir(), "nested");
    const plans = planMatches(cfg, MOCKS);
    const seen: number[] = [];
    const outcomes = await runMatches(
      plans,
      fastOpts(outDir, {
        onMatch: (o, index, total) => {
          expect(total).toBe(2);
          seen.push(index);
          expect(o.status).toBe("played");
        },
      }),
    );

    expect(outcomes.map((o) => o.status)).toEqual(["played", "played"]);
    expect(seen).toEqual([0, 1]);
    for (const plan of plans) {
      const file = join(outDir, `${plan.key}.jsonl`);
      const events = readEvents(file);
      expect(events[events.length - 1].t).toBe("run_finished");
    }
  });

  test("the stop rule ends a match once three of four boards are done", async () => {
    const stop = parseBench({ name: "t", seeds: [1], clocks: ["frozen", "realtime"], tetris: { maxPieces: 1000 }, models: ["jev"] });
    const stopEntrants = [
      entrant("s1", "S1", "baseline"),
      entrant("s2", "S2", "baseline"),
      entrant("s3", "S3", "baseline"),
      entrant("heuristic", "Heuristic", "baseline"),
    ];
    const plans = planMatches(stop, stopEntrants);
    const agentsFor = (plan: MatchPlan): TetrisAgent[] => {
      const cfg = tetrisConfig(plan);
      return [NEVER, NEVER, NEVER, mockSourceFor(cfg, cfg.agents[3])];
    };
    const outcomes = await runMatches(plans, fastOpts(tempDir(), { agentsFor }));
    const realtime = outcomes[1];
    expect(realtime.status).toBe("played");
    expect(realtime.stoppedEarly).toBe(true);
    expect(realtime.unfinished).toHaveLength(1);
    const events = readEvents(realtime.file);
    expect(events[events.length - 1]).toMatchObject({ t: "run_finished", reason: "stopped" });
  }, 20_000);

  test("resumes a finished log and replays one cut short", async () => {
    const outDir = tempDir();
    const plans = planMatches(cfg, MOCKS);
    const full = await runMatches(plans, fastOpts(outDir));
    const frozenFile = join(outDir, `${plans[0].key}.jsonl`);
    const realtimeFile = join(outDir, `${plans[1].key}.jsonl`);
    const fullLines = readFileSync(frozenFile, "utf8").split("\n").filter(Boolean);
    writeFileSync(frozenFile, `${fullLines.slice(0, 10).join("\n")}\n`);
    const realtimeMtime = statSync(realtimeFile).mtimeMs;

    const again = await runMatches(plans, fastOpts(outDir));
    expect(again.map((o) => o.status)).toEqual(["played", "resumed"]);
    expect(again[1].costUsd).toBe(full[1].costUsd);
    expect(statSync(realtimeFile).mtimeMs).toBe(realtimeMtime);
    const replayed = readFileSync(frozenFile, "utf8").split("\n").filter(Boolean);
    expect(replayed).toHaveLength(fullLines.length);
    expect(JSON.parse(replayed[replayed.length - 1]).t).toBe("run_finished");
  });

  test("a finished log played with other models is refused, and the file is not changed", async () => {
    const outDir = tempDir();
    const plans = planMatches(cfg, MOCKS);
    await runMatches(plans, fastOpts(outDir));
    const file = join(outDir, `${plans[0].key}.jsonl`);
    const mtime = statSync(file).mtimeMs;

    const other = planMatches(cfg, MOCKS.slice(0, 2));
    const err = await runMatches(other, fastOpts(outDir)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResumeMismatchError);
    expect((err as Error).message).toBe(`${file} was played with different models or settings; use --out <new folder> or delete it`);
    expect(statSync(file).mtimeMs).toBe(mtime);
  });

  test("a second run into the same folder with another stopWhenFinished is refused", async () => {
    const outDir = tempDir();
    const plans = planMatches(cfg, MOCKS);
    await runMatches(plans, fastOpts(outDir));
    const err = await runMatches(plans, fastOpts(outDir, { stopWhenFinished: 0.5 })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResumeMismatchError);
    expect((err as Error).message).toBe(`${outDir} was run with stopWhenFinished 0.75; use --out <new folder> or delete it`);
  });

  test("refuses a folder made before the Tetris version was recorded", async () => {
    const outDir = tempDir();
    writeFileSync(join(outDir, "settings.json"), `${JSON.stringify({ stopWhenFinished: 0.75 }, null, 2)}\n`);
    const plans = planMatches(cfg, MOCKS);
    const err = await runMatches(plans, fastOpts(outDir)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResumeMismatchError);
    expect((err as Error).message).toBe(`${outDir} was run with tetris version 1; use --out <new folder> or delete it`);
  });

  test("refuses a folder made by another Tetris version", async () => {
    const outDir = tempDir();
    writeFileSync(
      join(outDir, "settings.json"),
      `${JSON.stringify({ stopWhenFinished: 0.75, environment: { id: "tetris", version: "1" } }, null, 2)}\n`,
    );
    const plans = planMatches(cfg, MOCKS);
    const err = await runMatches(plans, fastOpts(outDir)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResumeMismatchError);
    expect((err as Error).message).toBe(`${outDir} was run with tetris version 1; use --out <new folder> or delete it`);
  });

  test("a fresh folder records the stop share and the Tetris version", async () => {
    const outDir = tempDir();
    await runMatches(planMatches(cfg, MOCKS), fastOpts(outDir));
    const saved = JSON.parse(readFileSync(join(outDir, "settings.json"), "utf8"));
    expect(saved).toEqual({ stopWhenFinished: 0.75, environment: { id: "tetris", version: "3" } });
  });

  test("skips the matches after the cost limit is passed", async () => {
    const costly = parseBench({ name: "t", seeds: [1], clocks: ["frozen", "realtime"], tetris: { maxPieces: 40 }, models: ["jev"] });
    const plans = planMatches(costly, MOCKS);
    const payer: TetrisAgent = {
      request(turn, deliver) {
        deliver(
          { status: "ok", choice: turn.detail.candidates[0].id, usage: { inputTokens: 0, outputTokens: 0, costUsd: 1 } },
          turn.requestedAt + 10,
        );
      },
    };
    const agentsFor = (plan: MatchPlan): TetrisAgent[] => {
      const cfg = tetrisConfig(plan);
      return [payer, ...cfg.agents.slice(1).map((s) => mockSourceFor(cfg, s))];
    };
    const outcomes = await runMatches(plans, fastOpts(tempDir(), { agentsFor, maxCostUsd: 0.5, paidAgents: ["jev"] }));
    expect(outcomes[0].status).toBe("played");
    expect(outcomes[0].costUsd).toBeGreaterThan(0.5);
    expect(outcomes[1]).toMatchObject({ status: "skipped", costUsd: 0, unfinished: [], stoppedEarly: false });
  });

  test("mock costs do not count toward the cost limit when no agent is paid", async () => {
    const costly = parseBench({ name: "t", seeds: [1], clocks: ["frozen", "realtime"], tetris: { maxPieces: 40 }, models: ["jev"] });
    const plans = planMatches(costly, MOCKS);
    const mock = (plan: MatchPlan) => {
      const cfg = tetrisConfig(plan);
      return cfg.agents.map((s) => mockSourceFor(cfg, s));
    };
    const outcomes = await runMatches(plans, fastOpts(tempDir(), { agentsFor: mock, maxCostUsd: 0.5, paidAgents: [] }));
    expect(outcomes.map((o) => o.status)).toEqual(["played", "played"]);
    expect(outcomes[0].costUsd).toBe(0);
  });
});

describe("outcomeOf", () => {
  test("sums decision cost and lists boards still playing", () => {
    const config = { agents: [{ id: "a" }, { id: "b" }, { id: "c" }] };
    const events = [
      { t: "run_started", at: 0, config },
      { t: "decision", at: 1, agentId: "a", pieceId: 1, status: "ok", latencyMs: 1, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.25 } },
      { t: "decision", at: 2, agentId: "b", pieceId: 1, status: "ok", latencyMs: 1 },
      { t: "episode_finished", at: 3, agentId: "a", outcome: "topped_out" },
      { t: "episode_finished", at: 4, agentId: "b", outcome: "survived" },
      { t: "run_finished", at: 5, reason: "stopped" },
    ] as ArenaEvent[];
    const o = outcomeOf("k", "f.jsonl", events);
    expect(o).toEqual({ key: "k", file: "f.jsonl", stoppedEarly: true, unfinished: ["c"], costUsd: 0.25 });
  });

  test("sums late-answer cost events without changing decision counting", () => {
    const events = [
      {
        t: "run_started",
        at: 0,
        config: {
          agents: [
            { id: "a", name: "A" },
            { id: "b", name: "B" },
          ],
        },
      },
      { t: "decision", at: 1, agentId: "a", status: "timeout", latencyMs: 30_000, usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.25 } },
      { t: "cost", at: 2, agentId: "a", usage: { inputTokens: 5, outputTokens: 1, costUsd: 0.125 } },
      { t: "cost", at: 3, agentId: "b", usage: { inputTokens: 5, outputTokens: 1, costUsd: 0.5 } },
      { t: "run_finished", at: 4, reason: "all_out" },
    ];
    expect(outcomeOf("k", "f.jsonl", events).costUsd).toBe(0.875);
    expect(outcomeOf("k", "f.jsonl", events, new Set(["a"])).costUsd).toBe(0.375);
  });

  test("counts a board done from episode_finished alone, and ignores a board that only has its Tetris event", () => {
    const config = { agents: [{ id: "a" }, { id: "b" }] };
    const onlyEpisode = [
      { t: "run_started", at: 0, config },
      { t: "episode_finished", at: 1, agentId: "a", outcome: "goal" },
      { t: "run_finished", at: 2, reason: "stopped" },
    ];
    expect(outcomeOf("k", "f.jsonl", onlyEpisode).unfinished).toEqual(["b"]);
    const onlyTetris = [
      { t: "run_started", at: 0, config },
      { t: "topout", at: 1, agentId: "a", level: 1 },
      { t: "run_finished", at: 2, reason: "stopped" },
    ];
    expect(outcomeOf("k", "f.jsonl", onlyTetris).unfinished).toEqual(["a", "b"]);
  });

  test("a match that hit the time limit lists no unfinished boards, since the engine says nothing per board", () => {
    const config = { agents: [{ id: "a" }, { id: "b" }] };
    const events = [
      { t: "run_started", at: 0, config },
      { t: "episode_finished", at: 1, agentId: "a", outcome: "topped_out" },
      { t: "run_finished", at: 2, reason: "time_limit" },
    ] as ArenaEvent[];
    expect(outcomeOf("k", "f.jsonl", events)).toEqual({ key: "k", file: "f.jsonl", stoppedEarly: false, unfinished: [], costUsd: 0 });
  });

  test("with paid, only the listed agents' decision costs count", () => {
    const config = { agents: [{ id: "a" }, { id: "b" }] };
    const events = [
      { t: "run_started", at: 0, config },
      { t: "decision", at: 1, agentId: "a", pieceId: 1, status: "ok", latencyMs: 1, usage: { inputTokens: 0, outputTokens: 0, costUsd: 0.25 } },
      { t: "decision", at: 2, agentId: "b", pieceId: 1, status: "ok", latencyMs: 1, usage: { inputTokens: 0, outputTokens: 0, costUsd: 1 } },
      { t: "run_finished", at: 3, reason: "all_out" },
    ] as ArenaEvent[];
    expect(outcomeOf("k", "f.jsonl", events).costUsd).toBe(1.25);
    expect(outcomeOf("k", "f.jsonl", events, new Set(["a"])).costUsd).toBe(0.25);
  });
});

describe("writeManifest", () => {
  test("stores the config as written, placeholders included", async () => {
    const outDir = join(tempDir(), "out");
    const cfg = parseBench({
      name: "t",
      models: [{ id: "my-model", label: "My", adapter: "completion", model: "m-1", baseUrl: "https://x.test/v1", apiKey: "${K}" }],
    });
    const outcomes: MatchOutcome[] = [
      { key: "a", file: "a.jsonl", status: "played", stoppedEarly: false, unfinished: [], costUsd: 0 },
      { key: "b", file: "b.jsonl", status: "skipped", stoppedEarly: false, unfinished: [], costUsd: 0 },
    ];
    await writeManifest(outDir, cfg, outcomes);
    const text = readFileSync(join(outDir, "bench.json"), "utf8");
    expect(text).toContain('"${K}"');
    const manifest = JSON.parse(text);
    expect(manifest.name).toBe("t");
    expect(manifest.environment.id).toBe("tetris");
    expect(typeof manifest.createdAt).toBe("string");
    expect(manifest.matches).toHaveLength(2);
  });
});
