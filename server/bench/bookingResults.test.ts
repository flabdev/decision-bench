import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bookingProfile, createBookingMock } from "../../src/booking/agents";
import { BookingMatch } from "../../src/booking/simulation";
import { type BookingConfig, type BookingEvent, type ClockMode, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import { deriveSeed } from "../../src/engine/rng";
import { bookingBench, summarizeBooking } from "./bookingResults";
import { renderChart } from "./chart";
import { type Io, main } from "./cli";
import { summarizeBench } from "./results";

// Grab the Seat results are read from a folder the booking bench writes: one
// `<variant>-<clock>-seed<n>.jsonl` per match, a bench.json naming the booking
// environment, and a settings.json. The fixture here is played headless by
// BookingMatch itself, so it carries the real event shapes.

const TASKS = 3;
/** The fixture line-up: the two baselines, so their numbers are the design doc's fairness checks. */
const IDS = ["bk-oracle", "bk-keyword"];

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "bench-booking-"));
}

/** Plays one match headless and writes its events as a booking log, like the runner does. */
function playMatch(dir: string, mode: ClockMode, seed: number): void {
  const config: BookingConfig = {
    ...DEFAULT_BOOKING_CONFIG,
    seed,
    mode,
    tasks: TASKS,
    revealMs: 0,
    agents: IDS.map((id) => ({ id, name: bookingProfile(id).label, kind: bookingProfile(id).kind, sourceId: id })),
  };
  const agents = config.agents.map((spec) => createBookingMock(bookingProfile(spec.sourceId), deriveSeed(config.seed, `agent-${spec.id}`)));
  const match = new BookingMatch(config, agents);
  const events: BookingEvent[] = [...match.start()];
  let guard = 0;
  while (!match.finished && guard++ < 100_000) events.push(...match.step(1000));
  if (!match.finished) throw new Error("fixture match never finished");
  writeFileSync(join(dir, `standard-${mode}-seed${seed}.jsonl`), `${events.map((e) => JSON.stringify(e)).join("\n")}\n`);
}

/** A mock booking bench folder: both clocks, one seed, the two baselines. */
function fixture(): string {
  const dir = tempDir();
  playMatch(dir, "frozen", 1);
  playMatch(dir, "realtime", 1);
  const booking = { tasks: TASKS, lives: 3, maxSteps: 30, browser: false };
  writeFileSync(
    join(dir, "bench.json"),
    `${JSON.stringify(
      {
        name: "booking-fixture",
        environment: { id: "booking", version: "1" },
        createdAt: "2026-12-07T00:00:00.000Z",
        config: { name: "booking-fixture", environment: "booking", ...booking },
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(
    join(dir, "settings.json"),
    `${JSON.stringify({ stopWhenFinished: 0.75, environment: { id: "booking", version: "1" }, booking }, null, 2)}\n`,
  );
  return dir;
}

function capture() {
  const lines: string[] = [];
  const io: Io = { out: (text) => lines.push(text), confirm: async () => true };
  return { io, text: () => lines.join("\n") };
}

/** The footer's lines, joined back into one " · " list, as chart.test.ts reads them. */
function footerText(svg: string): string {
  const height = Number(svg.match(/height="(\d+)"/)?.[1]);
  return [...svg.matchAll(/<text x="24" y="(\d+)" font-size="13" fill="[^"]+">([^<]*)<\/text>/g)]
    .filter((m) => Number(m[1]) > height - 60)
    .map((m) => m[2])
    .join(" · ");
}

/** Display names by model id from models.json, as `bun bench chart` reads them. */
async function modelLabels(): Promise<Map<string, string>> {
  const { models = [] } = (await Bun.file("models.json").json()) as { models?: { id: string; label?: string }[] };
  return new Map(models.flatMap((m) => (m.label && !m.label.includes("${") ? [[m.id, m.label] as [string, string]] : [])));
}

describe("booking results", () => {
  test("summarizeBooking: the oracle books with a perfect good-move rate, the keyword bot lags and falls for traps", async () => {
    const dir = fixture();
    const summary = await summarizeBooking(dir);
    expect(summary.environment).toBe("booking v1");
    expect(summary.tasksPerRun).toBe(TASKS);
    expect(summary.games).toEqual({ frozen: 1, realtime: 1 });

    const oracle = summary.models.find((m) => m.id === "bk-oracle")!;
    const keyword = summary.models.find((m) => m.id === "bk-keyword")!;
    expect(oracle.goodMoveRate).toBe(100);
    expect(oracle.live!.late).toBe(0);
    expect(keyword.goodMoveRate).toBeLessThan(100);
    expect(keyword.live!.late).toBe(0);

    const { results } = await bookingBench(dir);
    const keywords = results.find((r) => r.id === "bk-keyword")!;
    expect(Object.values(keywords.traps).reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    const oracles = results.find((r) => r.id === "bk-oracle")!;
    expect(oracles.booked).toBe(TASKS);
    expect(Object.values(oracles.traps).reduce((a, b) => a + b, 0)).toBe(0);
  }, 30_000);

  test("a booking summary renders both charts with the Grab the Seat footer, and chart prints the table", async () => {
    const dir = fixture();
    const out = join(tempDir(), "media/results");
    const { io, text } = capture();
    expect(await main(["chart", dir, "--out", out, "--allow-mock"], io)).toBe(0);

    const choices = readFileSync(`${out}-choices-light.svg`, "utf8");
    const decisions = readFileSync(`${out}-decisions-dark.svg`, "utf8");
    expect(choices.startsWith("<svg")).toBe(true);
    expect(decisions.startsWith("<svg")).toBe(true);
    const footer = footerText(decisions);
    expect(footer).toContain("Grab the Seat ·");
    expect(footer).toContain(`${TASKS} tasks each`);
    expect(footer).toContain("no error bars yet");
    expect(renderChart(await summarizeBooking(dir), "light", "choices")).toContain("Grab the Seat");

    // The table lists every model, baselines included.
    expect(text()).toContain("| Model");
    expect(text()).toContain("Oracle");
    expect(text()).toContain("Keyword bot");
    expect(text()).toContain(`of ${TASKS}`);

    // A Tetris log dropped into the booking folder is refused, never silently dated as a booking run.
    writeFileSync(
      join(dir, "described-realtime-seed1.jsonl"),
      `${JSON.stringify({ t: "run_started", at: 0, config: { agents: [] } })}\n${JSON.stringify({ t: "spawn", at: 0, agentId: "a", pieceId: 1, deadlineMs: 1 })}\n${JSON.stringify({ t: "run_finished", at: 0, reason: "all_out" })}\n`,
    );
    const mixed = capture();
    expect(await main(["chart", dir, "--out", out, "--allow-mock"], mixed.io)).toBe(1);
    expect(mixed.text()).toContain("Logs from two environments: tetris and booking");
  }, 30_000);

  test("published Tetris folders chart byte-identically", async () => {
    const labels = await modelLabels();
    const summary = await summarizeBench("benchmarks/2026-10-28/bench", { labels });
    for (const part of ["choices", "decisions"] as const) {
      for (const theme of ["light", "dark"] as const) {
        const rendered = renderChart(summary, theme, part);
        const published = readFileSync(join("docs/media", `results-2026-10-28-${part}-${theme}.svg`), "utf8");
        expect(rendered).toBe(published);
      }
    }
  }, 30_000);
});
