import { createRng, deriveSeed, type Rng } from "../engine/rng";
import type { AgentKind, BookingAgent, BookingConfig } from "./types";

// Stand-ins for models, and the two baselines.
//
// A mock decides at request time what it will answer and when, and delivers
// in simulated time, so a mock run is reproducible from its seed and plays at
// any speed. Skill is the chance it picks a best option; otherwise it does
// what the keyword player would (falls for the traps) half the time, and
// picks any option the rest. The numbers echo the Tetris results to make a
// believable preview; they are not measurements.

export interface BookingProfile {
  id: string;
  label: string;
  kind: AgentKind;
  description: string;
  latency: { medianMs: number; spread: number };
  skill: number;
  invalidRate: number;
  errorRate: number;
  hangRate: number;
}

const mock = (id: string, label: string, kind: AgentKind, medianMs: number, skill: number, extra: Partial<BookingProfile> = {}): BookingProfile => ({
  id,
  label,
  kind,
  description: `${kind === "system-one" ? "Decision model" : "Language model"}, mocked at about ${medianMs < 1000 ? `${medianMs} ms` : `${(medianMs / 1000).toFixed(1)} s`} per click`,
  latency: { medianMs, spread: kind === "system-one" ? 0.2 : 0.35 },
  skill,
  invalidRate: kind === "llm" ? 0.01 : 0,
  errorRate: 0.003,
  hangRate: 0,
  ...extra,
});

export const BOOKING_PROFILES: BookingProfile[] = [
  mock("bk-jev", "Jev", "system-one", 290, 0.9),
  mock("bk-clef", "Cloudflare Clef", "system-one", 440, 0.82),
  mock("bk-strands", "Strands Decider", "system-one", 435, 0.55),
  mock("bk-laya", "Laya", "system-one", 450, 0.42),
  mock("bk-gpt", "GPT-6.1 Sol", "llm", 2040, 0.95),
  mock("bk-gpt-mini", "GPT-6.1 Mini", "llm", 900, 0.86),
  mock("bk-opus", "Claude Opus 5.5", "llm", 5140, 0.97),
  mock("bk-sonnet", "Claude Sonnet 5.5", "llm", 2600, 0.95),
  mock("bk-haiku", "Claude Haiku 5.5", "llm", 1100, 0.88),
  mock("bk-gemini-pro", "Gemini 3.8 Pro", "llm", 3900, 0.95),
  mock("bk-gemini-flash", "Gemini 3.8 Flash", "llm", 800, 0.87),
  mock("bk-kimi", "Kimi K3", "llm", 2300, 0.9),
  mock("bk-qwen", "Qwen 4 Max", "llm", 1800, 0.89),
  mock("bk-deepseek", "DeepSeek V5", "llm", 2900, 0.9),
  mock("bk-flaky", "Flaky LLM", "llm", 1200, 0.85, { errorRate: 0.08, invalidRate: 0.05, hangRate: 0.02 }),
  {
    id: "bk-oracle",
    label: "Oracle",
    kind: "baseline",
    description: "Reads the ground truth and always picks a best option, in 30 ms. The ceiling.",
    latency: { medianMs: 30, spread: 0 },
    skill: 1,
    invalidRate: 0,
    errorRate: 0,
    hangRate: 0,
  },
  {
    id: "bk-keyword",
    label: "Keyword bot",
    kind: "baseline",
    description: "Signs in, opens the first showing of the film, takes the cheapest seats, pays. In 5 ms. The traps fool it.",
    latency: { medianMs: 5, spread: 0 },
    skill: 0,
    invalidRate: 0,
    errorRate: 0,
    hangRate: 0,
  },
];

export function bookingProfile(id: string): BookingProfile {
  const p = BOOKING_PROFILES.find((x) => x.id === id);
  if (!p) throw new Error(`Unknown booking mock "${id}"`);
  return p;
}

export function createBookingMock(profile: BookingProfile, seed: number): BookingAgent {
  const rng = createRng(seed);
  return {
    request(turn, deliver) {
      const d = turn.detail;
      if (rng() < profile.hangRate) return;
      const latency = Math.max(1, profile.latency.medianMs * Math.exp(profile.latency.spread * gaussian(rng)));
      const arrivesAt = turn.requestedAt + latency;
      const roll = rng();
      if (roll < profile.errorRate) return deliver({ status: "error", detail: "Request failed" }, arrivesAt);
      if (roll < profile.errorRate + profile.invalidRate) return deliver({ status: "invalid" }, arrivesAt);
      let choice: string;
      if (profile.id === "bk-keyword") choice = d.naive;
      else if (d.best.length && rng() < profile.skill) choice = d.best[Math.floor(rng() * d.best.length)];
      else if (rng() < 0.5) choice = d.naive;
      else {
        // A slip, not chaos: most wrong clicks are on something that looks reasonable.
        const sane = d.options.filter((o) => d.grades[o.id] !== "harmful");
        const pool = sane.length && rng() < 0.6 ? sane : d.options;
        choice = pool[Math.floor(rng() * pool.length)].id;
      }
      deliver({ status: "ok", choice }, arrivesAt);
    },
  };
}

/** One agent per model, each on its own random stream derived from the run seed and the model. */
export function bookingAgentsFor(config: BookingConfig): BookingAgent[] {
  return config.agents.map((spec) => createBookingMock(bookingProfile(spec.sourceId), deriveSeed(config.seed, `agent-${spec.id}`)));
}

function gaussian(rng: Rng): number {
  const u = Math.max(1e-9, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}
