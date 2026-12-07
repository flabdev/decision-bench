import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BOOKING_PROFILES } from "../../src/booking/agents";
import { BookingMatch } from "../../src/booking/simulation";
import type { BookingConfig } from "../../src/booking/types";
import { ModelStore } from "../models/store";
import type { ModelConfig } from "../models/types";
import { validateBookingRequest } from "./run";
import { bookingAgentFor, bookingSources } from "./sources";

let fake: ReturnType<typeof Bun.spawn>;
let fakePort: number;
let fakeStarted = false;

function storeWith(model: ModelConfig, env: Record<string, string | undefined> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "booking-sources-"));
  const modelsFile = join(dir, "models.json");
  writeFileSync(modelsFile, JSON.stringify({ models: [model] }));
  const store = new ModelStore({
    presetsPath: modelsFile,
    localPath: join(dir, "models.local.json"),
    env,
    defaultLineup: [],
    otherSources: BOOKING_PROFILES.map((profile) => profile.id),
  });
  return { store, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function bookingConfig(sources: string[], extra: Partial<BookingConfig> = {}): BookingConfig {
  return {
    seed: 4,
    mode: "frozen",
    tasks: 1,
    lives: 3,
    actMs: 120,
    frozenTimeoutMs: 30_000,
    maxSteps: 8,
    revealMs: 10,
    stopWhenOut: 0.75,
    ...extra,
    agents: sources.map((sourceId, i) => {
      const profile = BOOKING_PROFILES.find((p) => p.id === sourceId);
      return {
        id: `m${i + 1}`,
        name: profile?.label ?? "Fake decision model",
        kind: profile?.kind ?? "system-one",
        sourceId,
      };
    }),
  };
}

async function finish(match: BookingMatch) {
  const events = match.start();
  for (let i = 0; i < 2_000 && !match.finished; i++) {
    events.push(...match.step(100));
    await Bun.sleep(2);
  }
  expect(match.finished).toBe(true);
  return events;
}

async function startFakeProvider() {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  fakePort = probe.port ?? 0;
  probe.stop(true);
  fake = Bun.spawn(["bun", join(import.meta.dir, "../../scripts/fake-providers.ts")], {
    env: { ...process.env, FAKE_PORT: String(fakePort), FAKE_JEV_MS: "1" },
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let i = 0; i < 100; i++) {
    try {
      await fetch(`http://127.0.0.1:${fakePort}/v1/systemone`, { method: "GET" });
      fakeStarted = true;
      return;
    } catch {
      await Bun.sleep(10);
    }
  }
  throw new Error("fake provider did not start");
}

beforeAll(startFakeProvider);
afterAll(async () => {
  if (fakeStarted) {
    fake.kill();
    await fake.exited;
  }
});

describe("bookingSources", () => {
  test("lists booking mocks and configured models", () => {
    const { store, cleanup } = storeWith({
      id: "fake-model",
      label: "Fake decision model",
      adapter: "decision",
      baseUrl: `http://127.0.0.1:${fakePort}`,
      model: "fake",
    });
    try {
      const sources = bookingSources(store);
      expect(sources[0]).toMatchObject({ id: "bk-jev", available: true, live: false });
      expect(sources.some((s) => s.id === "bk-oracle" && s.kind === "baseline")).toBe(true);
      expect(sources).toContainEqual(
        expect.objectContaining({ id: "fake-model", label: "Fake decision model", kind: "system-one", live: true, available: true }),
      );
    } finally {
      cleanup();
    }
  });

  test("a configured model plays a booking match headless", async () => {
    const { store, cleanup } = storeWith({
      id: "fake-model",
      label: "Fake decision model",
      adapter: "decision",
      baseUrl: `http://127.0.0.1:${fakePort}`,
      model: "fake",
    });
    try {
      const cfg = bookingConfig(["fake-model", "bk-oracle"]);
      const match = new BookingMatch(
        cfg,
        cfg.agents.map((spec) => bookingAgentFor(spec, cfg.seed, store)),
      );
      const events = await finish(match);
      const decisions = events.filter((e) => e.t === "decision" && e.agentId === "m1");
      expect(decisions.length).toBeGreaterThan(0);
      expect(decisions.every((e) => e.t === "decision" && e.status === "ok" && e.key !== undefined)).toBe(true);
      expect(events.some((e) => e.t === "run_finished")).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("a real-model agent that errors keeps playing", async () => {
    const failing = Bun.serve({ port: 0, fetch: () => new Response("provider down", { status: 500 }) });
    const { store, cleanup } = storeWith({
      id: "broken-model",
      label: "Broken model",
      adapter: "decision",
      baseUrl: `http://127.0.0.1:${failing.port}`,
      model: "broken",
    });
    try {
      const cfg = bookingConfig(["broken-model", "bk-oracle"], { maxSteps: 3 });
      const match = new BookingMatch(
        cfg,
        cfg.agents.map((spec) => bookingAgentFor(spec, cfg.seed, store)),
      );
      const events = await finish(match);
      expect(events.some((e) => e.t === "run_finished")).toBe(true);
      expect(events.filter((e) => e.t === "decision" && e.agentId === "m1").every((e) => e.t === "decision" && e.status === "error")).toBe(true);
      expect(events).toContainEqual(expect.objectContaining({ t: "task_finished", agentId: "m1", outcome: "gave-up" }));
    } finally {
      failing.stop(true);
      cleanup();
    }
  });

  test("rejects an unavailable model with its reason", () => {
    const { store, cleanup } = storeWith(
      {
        id: "needs-key",
        label: "Needs Key",
        adapter: "decision",
        baseUrl: "https://example.invalid",
        apiKey: "${BOOKING_TEST_KEY}",
        model: "private",
      },
      {},
    );
    try {
      expect(() => validateBookingRequest({ sources: ["needs-key"] }, store)).toThrow(
        'Model "Needs Key" is not available: Set BOOKING_TEST_KEY in .env.',
      );
    } finally {
      cleanup();
    }
  });
});
