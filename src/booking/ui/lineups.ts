// Preset line-ups for the Grab the Seat console. Every model here is a mock
// (src/booking/agents.ts) until the real adapters and the browser are wired in.

export interface Lineup {
  id: string;
  label: string;
  note: string;
  sources: string[];
}

export const LINEUPS: Lineup[] = [
  {
    id: "eight",
    label: "Eight models (mocked)",
    note: "The Tetris line-up plus Claude Haiku 5.5 and the keyword baseline.",
    sources: ["bk-jev", "bk-clef", "bk-strands", "bk-laya", "bk-gpt", "bk-opus", "bk-haiku", "bk-keyword"],
  },
  {
    id: "sixteen",
    label: "Sixteen models (mocked)",
    note: "Four decision models, eleven language models (one of them flaky) and the keyword baseline.",
    sources: [
      "bk-jev",
      "bk-clef",
      "bk-strands",
      "bk-laya",
      "bk-gpt",
      "bk-gpt-mini",
      "bk-opus",
      "bk-sonnet",
      "bk-haiku",
      "bk-gemini-pro",
      "bk-gemini-flash",
      "bk-kimi",
      "bk-qwen",
      "bk-deepseek",
      "bk-flaky",
      "bk-keyword",
    ],
  },
  {
    id: "speed",
    label: "Fast vs smart (mocked)",
    note: "A fast decision model, a fast small language model and two slow frontier models.",
    sources: ["bk-jev", "bk-gemini-flash", "bk-gpt", "bk-opus"],
  },
  {
    id: "baselines",
    label: "Baselines",
    note: "The oracle (always right, instantly) and the keyword bot (fooled by every trap), with Jev between them.",
    sources: ["bk-oracle", "bk-jev", "bk-keyword"],
  },
];
