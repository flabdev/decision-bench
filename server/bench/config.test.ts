import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MOCK_SOURCES } from "../../src/mock/mockSource";
import { BenchConfigError, loadBench, parseBench } from "./config";
import { resolveEntrants } from "./entrants";

const EXAMPLE = join(import.meta.dir, "../../bench.example.yaml");

function fieldOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof BenchConfigError) return err.field;
    throw err;
  }
  throw new Error("expected a BenchConfigError");
}

describe("parseBench defaults", () => {
  test("fills in every default", () => {
    const c = parseBench({ name: "a", models: ["jev"] });
    expect(c.name).toBe("a");
    expect(c.environment).toBe("tetris");
    expect(c.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(c.clocks).toEqual(["frozen", "realtime"]);
    expect(c.variants).toEqual(["described"]);
    expect(c.goal).toBe("survive");
    expect(c.maxDurationMs).toBe(600000);
    expect(c.maxPieces).toBe(1000);
    expect(c.frozenPieces).toBe(100);
    expect(c.stopWhenFinished).toBe(0.75);
    expect(c.maxCostUsd).toBeUndefined();
    expect(c.models).toEqual(["jev"]);
  });
});

describe("seeds", () => {
  test("a number n means 1..n", () => {
    expect(parseBench({ name: "a", seeds: 3, models: ["jev"] }).seeds).toEqual([1, 2, 3]);
  });

  test("a list is kept as given", () => {
    expect(parseBench({ name: "a", seeds: [7, 9], models: ["jev"] }).seeds).toEqual([7, 9]);
  });

  test("zero, duplicates and out-of-range values are refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", seeds: 0, models: ["jev"] }))).toBe("seeds");
    expect(fieldOf(() => parseBench({ name: "a", seeds: 101, models: ["jev"] }))).toBe("seeds");
    expect(fieldOf(() => parseBench({ name: "a", seeds: [1, 1], models: ["jev"] }))).toBe("seeds");
    expect(fieldOf(() => parseBench({ name: "a", seeds: [-1], models: ["jev"] }))).toBe("seeds");
    expect(fieldOf(() => parseBench({ name: "a", seeds: [], models: ["jev"] }))).toBe("seeds");
  });
});

describe("clocks and variants", () => {
  test("clocks are normalised to frozen, realtime", () => {
    expect(parseBench({ name: "a", clocks: ["realtime", "frozen"], models: ["jev"] }).clocks).toEqual(["frozen", "realtime"]);
  });

  test("an empty or unknown clock set is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", clocks: [], models: ["jev"] }))).toBe("clocks");
    expect(fieldOf(() => parseBench({ name: "a", clocks: ["slow"], models: ["jev"] }))).toBe("clocks");
  });

  test("a variant the environment does not have is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", variants: ["board-only"], models: ["jev"] }))).toBe("variants");
  });

  test("a repeated variant is refused, since two matches would share a log file", () => {
    expect(fieldOf(() => parseBench({ name: "a", variants: ["described", "described"], models: ["jev"] }))).toBe("variants");
  });
});

describe("models", () => {
  test("an inline model with a literal key is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", models: [{ id: "x", apiKey: "sk-live-123" }] }))).toBe("models[0].apiKey");
  });

  test("an api key whose placeholder default is a literal key is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", models: [{ id: "x", apiKey: "${K:-sk-live-abc}" }] }))).toBe("models[0].apiKey");
  });

  test("an api key may default to nothing, or to another placeholder", () => {
    const empty = { id: "x", apiKey: "${K:-}" };
    const nested = { id: "x", apiKey: "${K:-${J}}" };
    expect(parseBench({ name: "a", models: [empty] }).models).toEqual([empty]);
    expect(parseBench({ name: "a", models: [nested] }).models).toEqual([nested]);
  });

  test("an inline model with an env placeholder is kept as written", () => {
    const entry = { id: "x", apiKey: "${OPENROUTER_API_KEY}", prices: { inputPerM: 1 } };
    expect(parseBench({ name: "a", models: [entry] }).models).toEqual([entry]);
  });

  test("duplicate ids are refused at the later entry", () => {
    expect(fieldOf(() => parseBench({ name: "a", models: ["jev", "jev"] }))).toBe("models[1]");
  });

  test("accepts 16 models, refuses 17", () => {
    const sixteen = Array.from({ length: 16 }, (_, i) => `m${i}`);
    expect(parseBench({ name: "a", models: sixteen }).models).toHaveLength(16);
    const seventeen = Array.from({ length: 17 }, (_, i) => `m${i}`);
    expect(fieldOf(() => parseBench({ name: "a", models: seventeen }))).toBe("models");
  });

  test("an empty list is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", models: [] }))).toBe("models");
  });

  test("ids must match the id pattern", () => {
    expect(fieldOf(() => parseBench({ name: "a", models: ["Has Spaces"] }))).toBe("models[0]");
    expect(fieldOf(() => parseBench({ name: "a", models: [{ label: "no id" }] }))).toBe("models[0].id");
  });
});

describe("names and unknown keys", () => {
  test("name must match the id pattern", () => {
    expect(fieldOf(() => parseBench({ name: "Bad Name", models: ["jev"] }))).toBe("name");
    expect(fieldOf(() => parseBench({ models: ["jev"] }))).toBe("name");
  });

  test("environment, if present, must be tetris", () => {
    expect(fieldOf(() => parseBench({ name: "a", environment: "chess", models: ["jev"] }))).toBe("environment");
  });

  test("unknown top-level keys are refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", concurrency: 2, models: ["jev"] }))).toBe("concurrency");
  });

  test("unknown keys inside tetris and limits are refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", tetris: { speed: 2 }, models: ["jev"] }))).toBe("tetris.speed");
    expect(fieldOf(() => parseBench({ name: "a", limits: { retries: 1 }, models: ["jev"] }))).toBe("limits.retries");
  });
});

describe("limits and tetris settings", () => {
  test("maxDurationMs, maxPieces and goal are checked", () => {
    expect(fieldOf(() => parseBench({ name: "a", tetris: { maxDurationMs: 9999 }, models: ["jev"] }))).toBe("tetris.maxDurationMs");
    expect(fieldOf(() => parseBench({ name: "a", tetris: { maxDurationMs: 3600001 }, models: ["jev"] }))).toBe("tetris.maxDurationMs");
    expect(fieldOf(() => parseBench({ name: "a", tetris: { maxPieces: 0 }, models: ["jev"] }))).toBe("tetris.maxPieces");
    expect(fieldOf(() => parseBench({ name: "a", tetris: { goal: "clear" }, models: ["jev"] }))).toBe("tetris.goal");
    expect(fieldOf(() => parseBench({ name: "a", tetris: { frozenPieces: 9 }, models: ["jev"] }))).toBe("tetris.frozenPieces");
    expect(fieldOf(() => parseBench({ name: "a", tetris: { frozenPieces: 1001 }, models: ["jev"] }))).toBe("tetris.frozenPieces");
    expect(parseBench({ name: "a", tetris: { frozenPieces: 10 }, models: ["jev"] }).frozenPieces).toBe(10);
    const c = parseBench({ name: "a", tetris: { goal: "sprint40", maxDurationMs: 10000, maxPieces: 10000 }, models: ["jev"] });
    expect([c.goal, c.maxDurationMs, c.maxPieces]).toEqual(["sprint40", 10000, 10000]);
  });

  test("stopWhenFinished must be in (0, 1]", () => {
    expect(fieldOf(() => parseBench({ name: "a", limits: { stopWhenFinished: 0 }, models: ["jev"] }))).toBe("limits.stopWhenFinished");
    expect(fieldOf(() => parseBench({ name: "a", limits: { stopWhenFinished: 1.5 }, models: ["jev"] }))).toBe("limits.stopWhenFinished");
    expect(parseBench({ name: "a", limits: { stopWhenFinished: 1 }, models: ["jev"] }).stopWhenFinished).toBe(1);
  });

  test("maxCostUsd must be greater than 0", () => {
    expect(fieldOf(() => parseBench({ name: "a", limits: { maxCostUsd: 0 }, models: ["jev"] }))).toBe("limits.maxCostUsd");
    expect(parseBench({ name: "a", limits: { maxCostUsd: 5 }, models: ["jev"] }).maxCostUsd).toBe(5);
  });
});

function parseFailure(field: string): string {
  return new BenchConfigError(field, "must be an ${ENV} placeholder; put the key itself in .env").message;
}

describe("booking benches", () => {
  test("reads a booking bench with defaults", () => {
    const c = parseBench({ name: "a", environment: "booking", models: ["bk-oracle"] });
    expect(c.environment).toBe("booking");
    expect(c.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(c.clocks).toEqual(["frozen", "realtime"]);
    expect(c.variants).toEqual(["standard"]);
    expect(c.tasks).toBe(12);
    expect(c.lives).toBe(3);
    expect(c.maxSteps).toBe(30);
    expect(c.browser).toBe(true);
    expect(c.stopWhenFinished).toBe(0.75);
    expect(c.maxCostUsd).toBeUndefined();
    expect(c.models).toEqual(["bk-oracle"]);
  });

  test("reads the booking section, and limits stay shared", () => {
    const c = parseBench({
      name: "a",
      environment: "booking",
      booking: { tasks: 3, lives: 2, maxSteps: 10, browser: false },
      limits: { stopWhenFinished: 0.5, maxCostUsd: 5 },
      models: ["bk-oracle"],
    });
    expect([c.tasks, c.lives, c.maxSteps, c.browser]).toEqual([3, 2, 10, false]);
    expect(c.stopWhenFinished).toBe(0.5);
    expect(c.maxCostUsd).toBe(5);
  });

  test("checks every booking field", () => {
    const at = (booking: Record<string, unknown>) => fieldOf(() => parseBench({ name: "a", environment: "booking", booking, models: ["bk-oracle"] }));
    expect(at({ tasks: 0 })).toBe("booking.tasks");
    expect(at({ tasks: 13 })).toBe("booking.tasks");
    expect(at({ lives: 6 })).toBe("booking.lives");
    expect(at({ maxSteps: 4 })).toBe("booking.maxSteps");
    expect(at({ browser: "yes" })).toBe("booking.browser");
    expect(at({ speed: 2 })).toBe("booking.speed");
  });

  test("a booking variant the environment does not have is refused", () => {
    expect(fieldOf(() => parseBench({ name: "a", environment: "booking", variants: ["described"], models: ["bk-oracle"] }))).toBe("variants");
  });

  test("refuses a tetris section in a booking bench", () => {
    expect(fieldOf(() => parseBench({ name: "a", environment: "booking", tetris: { goal: "survive" }, models: ["bk-oracle"] }))).toBe("tetris");
    // And the other way round: a booking section under a tetris bench.
    expect(fieldOf(() => parseBench({ name: "a", booking: { tasks: 3 }, models: ["jev"] }))).toBe("booking");
  });

  test("the bounds of a booking bench are accepted as given", () => {
    const c = parseBench({
      name: "a",
      environment: "booking",
      booking: { tasks: 12, lives: 5, maxSteps: 100 },
      variants: ["standard"],
      models: ["bk-oracle"],
    });
    expect([c.tasks, c.lives, c.maxSteps]).toEqual([12, 5, 100]);
  });
});

describe("loadBench", () => {
  test("parses the example file", async () => {
    const c = await loadBench(EXAMPLE);
    expect(c.name).toBe("my-first-bench");
    expect(c.models).toHaveLength(5);
    expect(c.models.every((m) => typeof m === "string")).toBe(true);
  });

  test("the example file runs on mock models only, with no keys", async () => {
    const c = await loadBench(EXAMPLE);
    const entrants = resolveEntrants(c.models, MOCK_SOURCES, {});
    expect(entrants.filter((e) => e.unavailable)).toEqual([]);
    expect(entrants.filter((e) => e.live)).toEqual([]);
  });

  test("a JSON file with the same content gives the same config", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const json = join(dir, "bench.json");
    const raw = Bun.YAML.parse(readFileSync(EXAMPLE, "utf8"));
    writeFileSync(json, JSON.stringify(raw));
    expect(await loadBench(json)).toEqual(await loadBench(EXAMPLE));
  });

  test("a validation failure keeps its class and field", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const bad = join(dir, "bench.yaml");
    writeFileSync(bad, "name: a\nmodels:\n  - id: x\n    apiKey: sk-live-123\n");
    const err = await loadBench(bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BenchConfigError);
    expect((err as BenchConfigError).field).toBe("models[0].apiKey");
    expect((err as BenchConfigError).message).toBe(parseFailure("models[0].apiKey"));
  });

  test("a YAML syntax error is a BenchConfigError whose field is the path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const bad = join(dir, "bench.yaml");
    writeFileSync(bad, "name: [unclosed\n");
    const err = await loadBench(bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BenchConfigError);
    expect((err as BenchConfigError).field).toBe(bad);
    expect((err as BenchConfigError).message.startsWith(`${bad}: `)).toBe(true);
  });

  test("a JSON syntax error is a BenchConfigError whose field is the path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "bench-"));
    const bad = join(dir, "bench.json");
    writeFileSync(bad, "{ not json");
    const err = await loadBench(bad).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BenchConfigError);
    expect((err as BenchConfigError).field).toBe(bad);
  });

  test("a missing file is a BenchConfigError whose field is the path", async () => {
    const missing = join(mkdtempSync(join(tmpdir(), "bench-")), "nope.yaml");
    const err = await loadBench(missing).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BenchConfigError);
    expect((err as BenchConfigError).field).toBe(missing);
  });
});
