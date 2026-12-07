import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Server } from "bun";
import { bookingAgentsFor, bookingProfile } from "../../src/booking/agents";
import { type BookingHarness, BookingMatch, INSTRUCTIONS } from "../../src/booking/simulation";
import { SiteCopy } from "../../src/booking/site";
import { makeTask } from "../../src/booking/tasks";
import { type BookingConfig, DEFAULT_BOOKING_CONFIG } from "../../src/booking/types";
import { systemText, userText } from "../adapters/shared";
import { cinemaRoutes } from "../cinema/routes";
import { BrowserHarness, compactPage } from "./browser";

// Real Chromium against the real Bench Cinemas pages.

let server: Server<unknown>;
let base: string;

beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", routes: cinemaRoutes(null), fetch: () => new Response(null, { status: 404 }) });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => {
  server.stop(true);
});

function configFor(sources: string[], extra: Partial<BookingConfig> = {}): BookingConfig {
  return {
    ...DEFAULT_BOOKING_CONFIG,
    ...extra,
    agents: sources.map((sourceId, i) => {
      const p = bookingProfile(sourceId);
      return { id: `m${i + 1}`, name: p.label, kind: p.kind, sourceId };
    }),
  };
}

describe("compactPage", () => {
  test("gathers seat buttons into one line per row and keeps everything else", () => {
    const snapshot = [
      "- main:",
      '  - button "Back to shows": ← All shows',
      '  - heading "Paper Moons Fri · 4:00 pm" [level=1]',
      "  - text: Screen this way A",
      '  - button "Select seat A1 (₹700, aisle)": "1"',
      '  - button "Seat A2, taken" [disabled]: "2"',
      '  - button "Select seat A3 (₹700)": "3"',
      '  - button "Select seat A4 (₹700)": "4"',
      "  - text: ₹700 B",
      '  - button "Unselect seat B1": "1"',
      '  - button "Select seat B2 (₹1,200 + ₹350 fee)": "2"',
      "  - text: ₹1,200 + ₹350 booking fee",
      '  - paragraph: "Aisles on both sides: seats 1 and 10 are aisle seats."',
      '  - button "Continue to checkout with 1 seat"',
    ].join("\n");
    expect(compactPage(snapshot).split("\n")).toEqual([
      "[button] Back to shows",
      "# Paper Moons Fri · 4:00 pm",
      "SEATS (screen at the front, row A nearest)",
      "Row A · ₹700 a seat · free 1, 3–4 · taken 2",
      "Row B · ₹1,200 + ₹350 fee a seat · free 2 · selected by you 1",
      "Aisles on both sides: seats 1 and 10 are aisle seats.",
      "[button] Continue to checkout with 1 seat",
    ]);
  });

  test("shows fields, checkboxes and notices with their state", () => {
    const snapshot = [
      '- alert: "Seat C5 was just taken. Please pick another seat"',
      "- text: Email",
      '- textbox "Email": guest1@bench.test',
      '- checkbox "Ticket protection (₹99 per seat)" [checked]',
      "- text: Ticket protection (₹99 per seat)",
    ].join("\n");
    expect(compactPage(snapshot).split("\n")).toEqual([
      "NOTICE Seat C5 was just taken. Please pick another seat",
      "[field] Email: guest1@bench.test",
      "[checkbox] Ticket protection (₹99 per seat): ticked",
    ]);
  });
});

describe("browser", () => {
  test("the page offers exactly what the headless site offers, on every page", async () => {
    const h = await BrowserHarness.launch(base, ["m1"]);
    try {
      for (const index of [0, 4, 9]) {
        const site = new SiteCopy(makeTask(3, index));
        await h.open("m1", site);
        for (let i = 0; i < 40 && site.page !== "booked"; i++) {
          const view = await h.perceive("m1", site);
          expect(view.options.map((o) => o.key).sort()).toEqual(
            site
              .options()
              .map((o) => o.key)
              .sort(),
          );
          // Follow the oracle through the real page.
          const { grades } = site.grade();
          const best = view.options.find((o) => grades[o.key] === "best")!;
          expect(await h.act("m1", site, best.key, best.text)).toBe("ok");
        }
        expect(site.page).toBe("booked");
        expect(site.check(site.booking!).ok).toBe(true);
      }
    } finally {
      await h.close();
    }
  }, 60_000);

  test("live mode streams frames and shows each action without changing what the model reads", async () => {
    const h = await BrowserHarness.launch(base, ["m1"], { live: true });
    try {
      const site = new SiteCopy(makeTask(3, 1));
      await h.open("m1", site);
      let seen = 0;
      for (let i = 0; i < 40 && site.page !== "booked"; i++) {
        const view = await h.perceive("m1", site);
        expect(view.options.map((o) => o.key).sort()).toEqual(
          site
            .options()
            .map((o) => o.key)
            .sort(),
        );
        const { grades } = site.grade();
        const best = view.options.find((o) => grades[o.key] === "best")!;
        expect(await h.act("m1", site, best.key, best.text)).toBe("ok");
        seen = Math.max(seen, h.frames()[0]?.seq ?? 0);
      }
      expect(site.page).toBe("booked");
      expect(seen).toBeGreaterThan(5);
      expect(h.frames()[0].data.length).toBeGreaterThan(1000);
    } finally {
      await h.close();
    }
  }, 60_000);

  test("clicking a seat someone else just took is refused as late", async () => {
    const h = await BrowserHarness.launch(base, ["m1"]);
    try {
      const site = new SiteCopy(makeTask(5, 2));
      await h.open("m1", site);
      await h.act("m1", site, "fill", "");
      await h.act("m1", site, "signin", "Sign in");
      const open = site.options().find((o) => o.key === `open:${site.task.targetShowId}`)!;
      await h.act("m1", site, open.key, open.text);
      const view = await h.perceive("m1", site);
      const seat = view.options.find((o) => o.key.startsWith("select:"))!;
      // Another buyer takes it while the model is thinking; the tab still shows the old page.
      site.taken.get(site.task.targetShowId)!.add(seat.key.slice(7));
      expect(await h.act("m1", site, seat.key, seat.text)).toBe("late");
      expect(site.notice).toContain("just taken");
    } finally {
      await h.close();
    }
  }, 30_000);

  test("a match played through the browser books like the headless one", async () => {
    const cfg = configFor(["bk-oracle", "bk-keyword"], { seed: 2, tasks: 2, revealMs: 0 });
    const h = await BrowserHarness.launch(
      base,
      cfg.agents.map((a) => a.id),
    );
    try {
      const m = new BookingMatch(cfg, bookingAgentsFor(cfg), h as BookingHarness);
      m.start();
      const until = Date.now() + 60_000;
      while (!m.finished && Date.now() < until) {
        m.step(20);
        await Bun.sleep(5);
      }
      expect(m.finished).toBe(true);
      expect(m.agents[0].results.map((r) => r.outcome)).toEqual(["booked", "booked"]);
      expect(m.agents[1].results.some((r) => r.outcome !== "booked")).toBe(true);
      expect(m.agents[0].harnessMs).toBeGreaterThan(0);
    } finally {
      await h.close();
    }
  }, 90_000);

  test("bk-oracle browser prompts for seeds 1 and 2 stay under 9,000 characters", async () => {
    const h = await BrowserHarness.launch(base, ["m1"]);
    let longest = { size: 0, prompt: "", seed: 0, task: 0, turn: 0 };
    try {
      for (const seed of [1, 2]) {
        const cfg = configFor(["bk-oracle"], { seed, tasks: 12, mode: "frozen", revealMs: 0 });
        let turnNumber = 0;
        const recorder: BookingHarness = {
          open: (id, site) => h.open(id, site),
          perceive: async (id, site) => {
            const view = await h.perceive(id, site);
            turnNumber++;
            const turn = {
              id: `browser-${seed}-${turnNumber}`,
              instructions: INSTRUCTIONS,
              observation: [{ type: "text" as const, text: view.text }],
              action: { kind: "choice" as const, options: view.options.map((option, index) => ({ id: String(index + 1), text: option.text })) },
              deadlineMs: 30_000,
              requestedAt: 0,
              detail: {},
            };
            // This is the exact system + user prompt sent by the chat adapters.
            const prompt = `${systemText(turn)}\n\n${userText(turn)}`;
            if (prompt.length > longest.size) longest = { size: prompt.length, prompt, seed, task: site.task.index, turn: turnNumber };
            return view;
          },
          act: (id, site, key, text) => h.act(id, site, key, text),
        };
        const match = new BookingMatch(cfg, bookingAgentsFor(cfg), recorder);
        match.start();
        const until = Date.now() + 120_000;
        while (!match.finished && Date.now() < until) {
          match.step(20);
          await Bun.sleep(5);
        }
        expect(match.finished).toBe(true);
        expect(match.agents[0].results).toHaveLength(12);
      }
    } finally {
      await h.close();
    }
    console.log(`Longest browser prompt: ${longest.size} characters (seed ${longest.seed}, task ${longest.task}, turn ${longest.turn})`);
    expect(
      longest.size,
      `Longest prompt (${longest.size} chars, seed ${longest.seed}, task ${longest.task}, turn ${longest.turn}):\n${longest.prompt}`,
    ).toBeLessThan(9_000);
  }, 180_000);

  test("same seed, same site through the browser", async () => {
    const cfg = configFor(["bk-oracle"], { seed: 3, tasks: 3, revealMs: 0 });
    const h = await BrowserHarness.launch(base, ["m1"]);
    try {
      const first = await perceiveTexts(h, cfg);
      const second = await perceiveTexts(h, cfg);
      expect(second).toEqual(first);
    } finally {
      await h.close();
    }
  }, 120_000);
});

/** Plays a whole match through a harness, collecting every page a model read. */
async function perceiveTexts(h: BrowserHarness, cfg: BookingConfig): Promise<string[]> {
  const texts: string[] = [];
  const recording: BookingHarness = {
    open: (id, site) => h.open(id, site),
    perceive: async (id, site) => {
      const view = await h.perceive(id, site);
      texts.push(view.text);
      return view;
    },
    act: (id, site, key, text) => h.act(id, site, key, text),
  };
  const m = new BookingMatch(cfg, bookingAgentsFor(cfg), recording);
  m.start();
  const until = Date.now() + 60_000;
  while (!m.finished && Date.now() < until) {
    m.step(20);
    await Bun.sleep(5);
  }
  expect(m.finished).toBe(true);
  return texts;
}
