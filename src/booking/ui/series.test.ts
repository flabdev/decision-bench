import { describe, expect, test } from "bun:test";
import { bestFit, seriesOf } from "./series";

describe("bestFit", () => {
  test("eight wide tiles on a wide screen sit four by two", () => {
    expect(bestFit(8, 1250, 760, 1.3, 120, 24, 12)).toMatchObject({ cols: 4, rows: 2 });
  });
  test("sixteen tiles use more columns", () => {
    expect(bestFit(16, 1250, 760, 1.3, 120, 24, 12).cols).toBeGreaterThanOrEqual(4);
  });
  test("a tall space stacks tiles", () => {
    expect(bestFit(4, 500, 1600, 1.3, 120, 24, 12)).toMatchObject({ cols: 1, rows: 4 });
  });
  test("tiles fill the space", () => {
    const f = bestFit(6, 1200, 800, 1.3, 120, 24, 10);
    expect(f.cols * f.w + (f.cols - 1) * 10).toBeCloseTo(1200);
    expect(f.rows * f.h + (f.rows - 1) * 10).toBeCloseTo(800);
  });
});

describe("seriesOf", () => {
  test("no two of sixteen models share colour and marker", () => {
    const keys = Array.from({ length: 16 }, (_, i) => {
      const s = seriesOf(i);
      return `${s.color}/${s.shape}`;
    });
    expect(new Set(keys).size).toBe(16);
  });
});
