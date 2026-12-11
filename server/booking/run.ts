import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { FileSink } from "bun";
import { type BookingHarness, BookingMatch } from "../../src/booking/simulation";
import { type BookingConfig, type BookingEvent, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import { toView } from "../../src/booking/view";
import { config } from "../config";
import type { ModelStore } from "../models/store";
import { models } from "../sources";
import { BrowserHarness, type Frame } from "./browser";
import { bookingAgentFor, bookingSources } from "./sources";

// A Grab the Seat run on the server, with real browser tabs. The game clock is
// the server's wall clock at 1×. Events go to runs/booking-<id>.jsonl; the
// console gets the whole picture (toView) a few times a second over
// server-sent events, and each tab's live frames on a second stream.

const TICK_MS = 10;
const VIEW_MS = 150;
const FRAME_MS = 80;
const KEEP_FINISHED_MS = 10 * 60_000;
const MAX_MODELS = 16;
const MAX_TASKS = 12;

const encoder = new TextEncoder();
const runs = new Map<string, BookingRun>();

export class BookingRun {
  finished = false;
  private match!: BookingMatch;
  private harness!: BrowserHarness;
  private clients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private frameClients = new Set<ReadableStreamDefaultController<Uint8Array>>();
  private sentFrames = new Map<string, number>();
  private log: FileSink;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private viewTimer: ReturnType<typeof setInterval> | null = null;
  private frameTimer: ReturnType<typeof setInterval> | null = null;
  private lastWall = 0;
  private lastView = "";

  constructor(
    readonly id: string,
    readonly config: BookingConfig,
  ) {
    this.log = Bun.file(join(runsDir(), `booking-${id}.jsonl`)).writer();
  }

  async start(baseUrl: string, headed: boolean) {
    this.harness = await BrowserHarness.launch(
      baseUrl,
      this.config.agents.map((a) => a.id),
      { headed, live: true },
    );
    this.match = bookingMatchFor(this.config, this.harness);
    this.push(this.match.start());
    this.lastWall = performance.now();
    this.tickTimer = setInterval(() => this.tick(), TICK_MS);
    this.viewTimer = setInterval(() => this.sendView(), VIEW_MS);
    this.frameTimer = setInterval(() => this.sendFrames(), FRAME_MS);
  }

  stop() {
    if (this.finished || !this.match) return;
    this.push(this.match.stop());
    void this.end();
  }

  /** The run as it happens: a MatchView per message. */
  stream(): Response {
    return this.sse(this.clients, () => (this.lastView ? [encoder.encode(`data: ${this.lastView}\n\n`)] : []));
  }

  /** Each tab's live frames: `{ a: agentId, d: base64 JPEG }` per message, only when a tab changes. */
  frameStream(): Response {
    return this.sse(this.frameClients, () => (this.harness?.frames() ?? []).map(frameMessage));
  }

  private sse(clients: Set<ReadableStreamDefaultController<Uint8Array>>, first: () => Uint8Array[]): Response {
    let self: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        self = controller;
        for (const m of first()) controller.enqueue(m);
        if (this.finished) controller.close();
        else clients.add(controller);
      },
      cancel: () => {
        clients.delete(self);
      },
    });
    return new Response(body, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" } });
  }

  private tick() {
    const now = performance.now();
    const dt = Math.min(now - this.lastWall, 250);
    this.lastWall = now;
    this.push(this.match.step(dt));
    if (this.match.finished) void this.end();
  }

  private push(events: BookingEvent[]) {
    for (const e of events) this.log.write(`${JSON.stringify(e)}\n`);
  }

  private sendView() {
    if (!this.match) return;
    this.lastView = JSON.stringify(toView(this.match, true));
    broadcast(this.clients, [encoder.encode(`data: ${this.lastView}\n\n`)]);
  }

  private sendFrames() {
    if (!this.harness || this.frameClients.size === 0) return;
    const fresh = this.harness.frames().filter((f) => this.sentFrames.get(f.agentId) !== f.seq);
    for (const f of fresh) this.sentFrames.set(f.agentId, f.seq);
    if (fresh.length) broadcast(this.frameClients, fresh.map(frameMessage));
  }

  private async end() {
    if (this.finished) return;
    this.finished = true;
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.viewTimer) clearInterval(this.viewTimer);
    if (this.frameTimer) clearInterval(this.frameTimer);
    this.sendFrames();
    this.sendView();
    void this.log.end();
    for (const set of [this.clients, this.frameClients]) {
      for (const c of set) {
        try {
          c.close();
        } catch {
          // already closed
        }
      }
      set.clear();
    }
    await this.harness.close();
    setTimeout(() => runs.delete(this.id), KEEP_FINISHED_MS);
  }
}

function frameMessage(f: Frame): Uint8Array {
  return encoder.encode(`data: {"a":${JSON.stringify(f.agentId)},"d":"${f.data}"}\n\n`);
}

function broadcast(clients: Set<ReadableStreamDefaultController<Uint8Array>>, messages: Uint8Array[]) {
  for (const c of clients) {
    try {
      for (const m of messages) c.enqueue(m);
    } catch {
      clients.delete(c);
    }
  }
}

/** The match a server run plays: one agent per model, every page read and clicked through `harness`. */
export function bookingMatchFor(cfg: BookingConfig, harness: BookingHarness): BookingMatch {
  return new BookingMatch(
    cfg,
    cfg.agents.map((s) => bookingAgentFor(s, cfg.seed)),
    harness,
  );
}

function runsDir(): string {
  mkdirSync(config.runsDir, { recursive: true });
  return config.runsDir;
}

/** Checks a run request from the console. Every model it names must be a known, available source. */
export function validateBookingRequest(input: unknown, store: ModelStore = models): BookingConfig {
  const body = (input ?? {}) as { sources?: unknown; mode?: unknown; seed?: unknown; tasks?: unknown };
  const sources = Array.isArray(body.sources) ? body.sources : [];
  if (sources.length < 1 || sources.length > MAX_MODELS) throw new Error(`A run needs between 1 and ${MAX_MODELS} models.`);
  const known = new Map(bookingSources(store).map((s) => [s.id, s]));
  const seed = Number.isInteger(body.seed) && (body.seed as number) >= 1 ? (body.seed as number) : 1;
  const tasks =
    Number.isInteger(body.tasks) && (body.tasks as number) >= 1 && (body.tasks as number) <= MAX_TASKS
      ? (body.tasks as number)
      : DEFAULT_BOOKING_CONFIG.tasks;
  return {
    ...DEFAULT_BOOKING_CONFIG,
    seed,
    tasks,
    mode: body.mode === "frozen" ? "frozen" : "realtime",
    agents: (sources as string[]).map((sourceId, i) => {
      const source = typeof sourceId === "string" ? known.get(sourceId) : undefined;
      if (!source) throw new Error(`Unknown model "${String(sourceId)}".`);
      if (!source.available) throw new Error(`Model "${source.label}" is not available: ${source.reason ?? "not available"}.`);
      return { id: `m${i + 1}`, name: source.label, kind: source.kind, sourceId };
    }),
  };
}

export async function createBookingRun(cfg: BookingConfig, baseUrl: string): Promise<BookingRun> {
  // One browser run at a time keeps the machine responsive; stop the old one first.
  for (const r of runs.values()) r.stop();
  const id = `${new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "")}-seed${cfg.seed}-${crypto.randomUUID().slice(0, 4)}`;
  const run = new BookingRun(id, cfg);
  runs.set(id, run);
  await run.start(baseUrl, Bun.env.BOOKING_HEADED === "1");
  return run;
}

export function getBookingRun(id: string): BookingRun | undefined {
  return runs.get(id);
}
