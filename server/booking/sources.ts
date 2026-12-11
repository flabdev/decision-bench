import type { SourceInfo } from "../../src/arena/types";
import { BOOKING_PROFILES, bookingProfile, createBookingMock } from "../../src/booking/agents";
import type { BookingAgent, BookingAgentSpec } from "../../src/booking/types";
import { deriveSeed } from "../../src/engine/rng";
import { sourceFor } from "../adapters";
import type { ModelStore } from "../models/store";
import type { ModelConfig } from "../models/types";
import { health, models } from "../sources";

// What can play Grab the Seat: the mocked profiles and baselines, then every
// configured model, each with its availability. Real models answer the same
// choice turns as the mocks, through the same adapters the Tetris boards use.

/** A booking source as the console sees it: a mock profile, a baseline, or a configured model. */
export type BookingSourceInfo = SourceInfo;

const isBookingMock = (id: string) => BOOKING_PROFILES.some((p) => p.id === id);

/** The booking mocks and baselines first, then the configured models with their health applied. */
export function bookingSources(store: ModelStore = models): BookingSourceInfo[] {
  const mocks: BookingSourceInfo[] = BOOKING_PROFILES.map((p) => ({
    id: p.id,
    label: p.label,
    kind: p.kind,
    description: p.description,
    live: false,
    available: true,
  }));
  const live = store
    .list()
    .map((m) => health.apply(m))
    .map(({ id, label, kind, description, live, available, reason }) => ({ id, label, kind, description, live, available, reason }));
  return [...mocks, ...live];
}

/**
 * The agent for one model. A mock profile runs in-process, seeded from the run
 * seed and the model's slot as before; anything else goes through its adapter.
 * An inline bench model has no entry in the store, so its config is passed in.
 */
export function bookingAgentFor(spec: BookingAgentSpec, seed: number, store: ModelStore = models, inline?: ModelConfig): BookingAgent {
  if (isBookingMock(spec.sourceId)) return createBookingMock(bookingProfile(spec.sourceId), deriveSeed(seed, `agent-${spec.id}`));
  return sourceFor(inline ?? store.resolve(spec.sourceId));
}
