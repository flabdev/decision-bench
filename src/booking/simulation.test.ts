import { describe, expect, test } from "bun:test";
import type { Agent, Answer } from "../core/types";
import { bookingAgentsFor, bookingProfile } from "./agents";
import { BookingMatch } from "./simulation";
import { SiteCopy } from "./site";
import { blocksOf, isAisle, makeTask, makeTasks, seatPrice } from "./tasks";
import { type BookingConfig, type BookingTurnDetail, DEFAULT_BOOKING_CONFIG, type Task } from "./types";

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

function play(config: BookingConfig, agents = bookingAgentsFor(config)): BookingMatch {
  const m = new BookingMatch(config, agents);
  m.start();
  for (let i = 0; i < 200_000 && !m.finished; i++) m.step(100);
  return m;
}

/** Walks one site copy to a booking with the oracle's first best option every step. */
function oracleBooks(task: Task) {
  const site = new SiteCopy(task);
  for (let i = 0; i < 40 && site.page !== "booked"; i++) {
    const { grades } = site.grade();
    const best = site.options().find((o) => grades[o.key] === "best");
    if (!best) throw new Error(`no best option on ${site.page}`);
    site.apply(best.key);
  }
  return site;
}

describe("tasks", () => {
  test("the same seed gives the same tasks", () => {
    expect(makeTasks(7, 12)).toEqual(makeTasks(7, 12));
    expect(makeTask(7, 3)).not.toEqual(makeTask(8, 3));
  });

  test("every task can be done perfectly when it opens", () => {
    for (let seed = 1; seed <= 20; seed++)
      for (const task of makeTasks(seed, 12)) {
        const show = task.shows.find((s) => s.id === task.targetShowId)!;
        const sold = new Set(task.sold[show.id]);
        const ok = blocksOf(task.seats).filter(
          (b) => b.every((s) => !sold.has(s) && seatPrice(show, s) <= task.maxPrice) && (!task.wantsAisle || b.some(isAisle)),
        );
        expect(ok.length).toBeGreaterThan(0);
      }
  });

  test("levels ask for more seats in less time", () => {
    const [first, last] = [makeTask(1, 0), makeTask(1, 11)];
    expect(last.seats).toBeGreaterThan(first.seats);
    expect(last.windowMs).toBeLessThan(first.windowMs);
    expect(last.holdMs).toBeLessThan(first.holdMs);
  });
});

describe("site", () => {
  test("following the oracle books a valid booking on every task", () => {
    for (let seed = 1; seed <= 10; seed++)
      for (const task of makeTasks(seed, 12)) {
        const site = oracleBooks(task);
        expect(site.page).toBe("booked");
        expect(site.check(site.booking!).ok).toBe(true);
      }
  });

  test("the pre-ticked add-on fails a booking that pays straight away", () => {
    const task = makeTasks(1, 12).find((t) => t.addOnPreTicked)!;
    const site = new SiteCopy(task);
    for (let i = 0; i < 40 && site.page !== "checkout"; i++) {
      const { grades } = site.grade();
      site.apply(site.options().find((o) => grades[o.key] === "best")!.key);
    }
    expect(site.grade().grades.pay).toBe("harmful");
    site.apply("pay");
    expect(site.check(site.booking!)).toEqual({ ok: false, trap: "addon" });
  });

  test("buyers take seats the model only selected, never ones it holds", () => {
    const task = makeTask(3, 5);
    const site = new SiteCopy(task);
    site.apply("fill");
    site.apply("signin");
    site.apply(`open:${task.targetShowId}`);
    const free = site.options().filter((o) => o.key.startsWith("select:"));
    for (const o of free) site.apply(o.key);
    site.advance(task.windowMs - 1);
    expect(site.selected.length).toBeLessThan(free.length);
    expect(site.lostSeats).toBeGreaterThan(0);
  });

  test("an expired hold sends the model back to the seat map", () => {
    const site = new SiteCopy(makeTask(2, 0));
    for (let i = 0; i < 40 && site.page !== "checkout"; i++) {
      const { grades } = site.grade();
      site.apply(site.options().find((o) => grades[o.key] === "best")!.key);
    }
    site.advance(site.task.holdMs + 1);
    expect(site.page).toBe("seats");
    expect(site.held).toEqual([]);
    expect(site.notice).toContain("hold expired");
  });
});

describe("match", () => {
  test("decision events carry the answer's usage", () => {
    const config = configFor(["bk-oracle"], { mode: "frozen", tasks: 1, revealMs: 0 });
    const agent: Agent<BookingTurnDetail> = {
      request: (turn, deliver) =>
        deliver({ status: "ok", choice: turn.detail.best[0], usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.001 } }, turn.requestedAt + 1),
    };
    const match = new BookingMatch(config, [agent]);
    const events = match.start();
    for (let i = 0; i < 10_000 && !match.finished; i++) events.push(...match.step(100));
    const ok = events.filter((e) => e.t === "decision" && e.status === "ok");
    expect(ok.length).toBeGreaterThan(0);
    expect(ok.every((e) => e.t === "decision" && e.usage?.costUsd === 0.001)).toBe(true);
  });

  test("decision events record the deadline", () => {
    const liveConfig = configFor(["bk-oracle"], { mode: "realtime", seed: 4, tasks: 3, revealMs: 0 });
    const holder: { match: BookingMatch | null } = { match: null };
    const asked: { task: number; deadlineMs: number; remainingMs: number }[] = [];
    const agent: Agent<BookingTurnDetail> = {
      request(turn, deliver) {
        const site = holder.match!.agents[0].site!;
        asked.push({ task: turn.detail.task, deadlineMs: turn.deadlineMs, remainingMs: site.task.windowMs - site.time });
        deliver({ status: "ok", choice: turn.detail.best[0] }, turn.requestedAt + 30);
      },
    };
    const live = new BookingMatch(liveConfig, [agent]);
    holder.match = live;
    const liveEvents = live.start();
    for (let i = 0; i < 10_000 && !live.finished; i++) liveEvents.push(...live.step(100));

    // Every turn's deadline is exactly the show's remaining window when it was asked.
    expect(asked.length).toBeGreaterThan(3);
    for (const a of asked) {
      expect(a.deadlineMs).toBeGreaterThanOrEqual(0);
      expect(Math.abs(a.deadlineMs - a.remainingMs)).toBeLessThanOrEqual(1);
    }
    // At least one turn after its task's first has strictly less time than the whole window.
    const firstTurn = new Map<number, number>();
    asked.forEach((a, i) => {
      if (!firstTurn.has(a.task)) firstTurn.set(a.task, i);
    });
    const later = asked.filter((a, i) => firstTurn.get(a.task) !== i);
    expect(later.length).toBeGreaterThan(0);
    expect(later.some((a) => a.deadlineMs < makeTask(liveConfig.seed, a.task).windowMs)).toBe(true);

    // The decisions in the log carry a deadline within the task's window.
    const liveDecisions = liveEvents.filter((e) => e.t === "decision");
    expect(liveDecisions.length).toBe(asked.length);
    expect(liveDecisions.length).toBeGreaterThan(0);
    liveDecisions.forEach((decision, i) => {
      expect(decision.t).toBe("decision");
      if (decision.t === "decision") expect(Math.abs(decision.deadlineMs - asked[i].deadlineMs)).toBeLessThanOrEqual(1);
    });
    const firstDecision = new Map<number, number>();
    liveDecisions.forEach((decision, i) => {
      if (decision.t === "decision" && !firstDecision.has(decision.task)) firstDecision.set(decision.task, i);
    });
    expect(
      liveDecisions.some(
        (decision, i) =>
          decision.t === "decision" &&
          firstDecision.get(decision.task) !== i &&
          decision.deadlineMs < makeTask(liveConfig.seed, decision.task).windowMs,
      ),
    ).toBe(true);
    expect(
      liveDecisions.every((e) => {
        const deadlineMs = e.t === "decision" ? e.deadlineMs : 0;
        return deadlineMs > 0 && deadlineMs <= makeTask(liveConfig.seed, e.task).windowMs;
      }),
    ).toBe(true);

    const frozenConfig = configFor(["bk-oracle"], { mode: "frozen", tasks: 1, revealMs: 0 });
    const frozen = new BookingMatch(frozenConfig, bookingAgentsFor(frozenConfig));
    const frozenEvents = frozen.start();
    for (let i = 0; i < 10_000 && !frozen.finished; i++) frozenEvents.push(...frozen.step(100));
    const frozenDecisions = frozenEvents.filter((e) => e.t === "decision");
    expect(frozenDecisions.length).toBeGreaterThan(0);
    expect(frozenDecisions.every((e) => e.t === "decision" && e.deadlineMs === 30_000)).toBe(true);
  });

  test("decision events keep the answer's detail", () => {
    const config = configFor(["bk-oracle"], { mode: "frozen", tasks: 1, revealMs: 0 });
    const agent: Agent<BookingTurnDetail> = {
      request: (turn, deliver) => deliver({ status: "ok", choice: turn.detail.best[0], detail: "Input cut to fit…" }, turn.requestedAt + 1),
    };
    const match = new BookingMatch(config, [agent]);
    const events = match.start();
    for (let i = 0; i < 10_000 && !match.finished; i++) events.push(...match.step(100));
    const ok = events.filter((e) => e.t === "decision" && e.status === "ok");
    expect(ok.length).toBeGreaterThan(0);
    expect(ok.every((e) => e.t === "decision" && e.detail === "Input cut to fit…")).toBe(true);
  });

  test("an answer's detail does not hide why the match rejected it", () => {
    const config = configFor(["bk-oracle"], { mode: "frozen", tasks: 1, revealMs: 0 });
    // The answer is fine, but it names an option the turn did not offer.
    const agent: Agent<BookingTurnDetail> = {
      request: (turn, deliver) => deliver({ status: "ok", choice: "999", detail: "Input cut to fit…" }, turn.requestedAt + 1),
    };
    const match = new BookingMatch(config, [agent]);
    const events = match.start();
    for (let i = 0; i < 10_000 && !match.finished; i++) events.push(...match.step(100));
    const invalid = events.filter((e) => e.t === "decision" && e.status === "invalid");
    expect(invalid.length).toBeGreaterThan(0);
    expect(
      invalid.every((e) => e.t === "decision" && e.detail?.startsWith('"999" is not one of the options') && e.detail.includes("Input cut to fit…")),
    ).toBe(true);
  });

  test("a paid answer that arrives after its turn was dropped is logged as a cost", () => {
    const config = configFor(["bk-oracle"], { mode: "frozen", tasks: 1, revealMs: 0 });
    const delivers: ((answer: Answer, at: number) => void)[] = [];
    const slow: Agent<BookingTurnDetail> = {
      request: (_turn, deliver) => {
        delivers.push((answer, at) => deliver(answer, at));
      },
    };
    const match = new BookingMatch(config, [slow]);
    const events = match.start();
    while (!events.some((e) => e.t === "decision" && e.status === "timeout") && !match.finished) events.push(...match.step(100));
    expect(events.some((e) => e.t === "decision" && e.status === "timeout")).toBe(true);
    expect(match.finished).toBe(false);
    // The API answered, and charged, long after the frozen turn was dropped.
    delivers[0]({ status: "ok", choice: "1", usage: { inputTokens: 5, outputTokens: 1, costUsd: 0.002 } }, match.t + 1);
    events.push(...match.step(0));
    const costs = events.filter((e) => e.t === "cost");
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ t: "cost", agentId: "m1", usage: { inputTokens: 5, outputTokens: 1, costUsd: 0.002 } });

    // A late answer after the run has stopped is not billed again: the run was aborted.
    match.stop();
    const second = delivers[1];
    expect(second).toBeDefined();
    second({ status: "ok", choice: "1", usage: { inputTokens: 1, outputTokens: 1, costUsd: 9 } }, match.t + 1);
    events.push(...match.step(0));
    expect(events.filter((e) => e.t === "cost")).toHaveLength(1);
  });

  test("the oracle books every task, live and paused", () => {
    for (const mode of ["realtime", "frozen"] as const) {
      const m = play(configFor(["bk-oracle"], { seed: 4, mode, revealMs: 0 }));
      const a = m.agents[0];
      expect(a.results.map((r) => r.outcome)).toEqual(Array(12).fill("booked"));
      expect(a.lives).toBe(3);
      expect(a.stats.correct).toBe(a.stats.decisions);
    }
  });

  test("the oracle meets every preference", () => {
    const config = configFor(["bk-oracle"], { seed: 4, mode: "frozen", revealMs: 0 });
    const match = new BookingMatch(config, bookingAgentsFor(config));
    const events = [...match.start()];
    for (let i = 0; i < 200_000 && !match.finished; i++) events.push(...match.step(100));

    const finished = events.filter((event) => event.t === "task_finished");
    expect(finished).toHaveLength(12);
    expect(match.agents[0].results.map((r) => r.aisle)).toEqual(finished.map((e) => makeTask(config.seed, e.task).wantsAisle));
    for (const event of finished) {
      const task = makeTask(config.seed, event.task);
      expect(event.outcome).toBe("booked");
      // Every preference met; the speed bonus (0 to 30) comes on top.
      const base = 100 + (task.wantsAisle ? 20 : 0);
      expect(event.points).toBeGreaterThanOrEqual(base);
      expect(event.points).toBeLessThanOrEqual(base + 30);
    }
  });

  test("every turn fits a 4096-token decision model", () => {
    for (let seed = 1; seed <= 5; seed++) {
      const config = configFor(["bk-oracle"], { seed, mode: "frozen", revealMs: 0 });
      const sizes: number[] = [];
      const oracle: Agent<BookingTurnDetail> = {
        request(turn, deliver) {
          const options = turn.action.options.map((option) => option.text).join("\n");
          sizes.push(`${turn.observation[0].text}\n${options}`.length);
          deliver({ status: "ok", choice: turn.detail.best[0] }, turn.requestedAt + 30);
        },
      };
      const match = new BookingMatch(config, [oracle]);
      match.start();
      for (let i = 0; i < 200_000 && !match.finished; i++) match.step(100);
      // The oracle books all 12 tasks, so this covers every task's pages and options.
      expect(match.agents[0].results).toHaveLength(12);
      expect(sizes.length).toBeGreaterThan(12);
      expect(Math.max(...sizes)).toBeLessThan(12_000);
    }
  });

  test("the keyword bot falls for traps and runs out of lives", () => {
    const m = play(configFor(["bk-keyword"], { seed: 1, revealMs: 0 }));
    const a = m.agents[0];
    expect(a.out).toBe(true);
    expect(a.results.some((r) => r.outcome === "bad-booking" && r.trap)).toBe(true);
  });

  test("a mock run is reproducible from its seed", () => {
    const cfg = configFor(["bk-jev", "bk-gpt", "bk-laya"], { seed: 9 });
    const a = play(cfg);
    const b = play(cfg);
    expect(a.agents.map((x) => [x.points, x.results])).toEqual(b.agents.map((x) => [x.points, x.results]));
  });

  test("live: slow models lose; paused: they catch up", () => {
    const live = play(configFor(["bk-jev", "bk-opus"], { seed: 2, revealMs: 0, stopWhenOut: 1 }));
    const paused = play(configFor(["bk-jev", "bk-opus"], { seed: 2, mode: "frozen", revealMs: 0, stopWhenOut: 1 }));
    const opus = (m: BookingMatch) => m.agents[1].results.filter((r) => r.outcome === "booked").length;
    expect(opus(paused)).toBeGreaterThan(opus(live));
    expect(live.agents[0].points).toBeGreaterThan(live.agents[1].points);
  });

  test("paused: the site stands still while the model thinks", () => {
    // Answers the best option after 20 s, every time.
    const slow: Agent<BookingTurnDetail> = {
      request: (turn, deliver) => deliver({ status: "ok", choice: turn.detail.best[0] }, turn.requestedAt + 20_000),
    };
    const m = new BookingMatch(configFor(["bk-oracle"], { seed: 5, mode: "frozen", tasks: 1 }), [slow]);
    m.start();
    for (let i = 0; i < 10_000 && !m.finished; i++) m.step(100);
    const a = m.agents[0];
    expect(a.results[0].outcome).toBe("booked");
    expect(a.stats.seatsLost).toBe(0);
  });

  test("an answer to a page that has changed is late", () => {
    // Picks the best seat, but only after the whole sales window.
    const late: Agent<BookingTurnDetail> = {
      request: (turn, deliver) =>
        deliver({ status: "ok", choice: turn.detail.best[0] }, turn.requestedAt + (turn.detail.page === "seats" ? 90_000 : 30)),
    };
    const m = new BookingMatch(configFor(["bk-oracle"], { seed: 5, tasks: 1 }), [late]);
    m.start();
    for (let i = 0; i < 10_000 && !m.finished; i++) m.step(100);
    expect(m.agents[0].results[0].outcome).toBe("sold-out");
  });
});
