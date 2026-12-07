import { describe, expect, test } from "bun:test";
import type { BookingHarness } from "../../src/booking/simulation";
import { type BookingConfig, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import { bookingMatchFor } from "./run";

describe("server run", () => {
  test("the match reads and clicks every page through the browser", async () => {
    const calls = { open: 0, perceive: 0, act: 0 };
    // A stand-in browser that reads and changes the site's state directly, counting what the match asks of it.
    const harness: BookingHarness = {
      async open() {
        calls.open++;
      },
      async perceive(_id, site) {
        calls.perceive++;
        return { text: site.observation(), options: site.options() };
      },
      async act(_id, site, key) {
        calls.act++;
        if (!site.options().some((o) => o.key === key)) return "late";
        site.apply(key);
        return "ok";
      },
    };
    const cfg: BookingConfig = {
      ...DEFAULT_BOOKING_CONFIG,
      mode: "frozen",
      tasks: 1,
      revealMs: 0,
      agents: [{ id: "m1", name: "Oracle", kind: "baseline", sourceId: "bk-oracle" }],
    };
    const match = bookingMatchFor(cfg, harness);
    match.start();
    for (let i = 0; i < 20_000 && !match.finished; i++) {
      match.step(50);
      await Promise.resolve();
    }

    expect(match.finished).toBe(true);
    expect(calls.open).toBe(1);
    expect(calls.perceive).toBeGreaterThan(3);
    expect(calls.act).toBeGreaterThan(3);
  });
});
