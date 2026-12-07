import { useEffect, useRef } from "react";

// Live browser frames for a real-browser run. Frames arrive many times a
// second, so they skip React: each <LiveTab> subscribes to its model and
// swaps its image's source directly.

type Listener = (src: string) => void;

export class FrameHub {
  private latest = new Map<string, string>();
  private listeners = new Map<string, Set<Listener>>();
  private source: EventSource | null = null;

  /** Follows a run's frame stream. */
  follow(runId: string) {
    this.close();
    this.latest.clear();
    const es = new EventSource(`/api/booking/runs/${runId}/frames`);
    es.onmessage = (e) => {
      const { a, d } = JSON.parse(e.data) as { a: string; d: string };
      this.set(a, `data:image/jpeg;base64,${d}`);
    };
    this.source = es;
  }

  close() {
    this.source?.close();
    this.source = null;
  }

  subscribe(agentId: string, fn: Listener): () => void {
    const set = this.listeners.get(agentId) ?? new Set<Listener>();
    this.listeners.set(agentId, set);
    set.add(fn);
    const now = this.latest.get(agentId);
    if (now) fn(now);
    return () => set.delete(fn);
  }

  private set(agentId: string, src: string) {
    this.latest.set(agentId, src);
    for (const fn of this.listeners.get(agentId) ?? []) fn(src);
  }
}

/** A model's browser tab, as it looks right now. */
export function LiveTab({ hub, agentId, label }: { hub: FrameHub; agentId: string; label: string }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(
    () =>
      hub.subscribe(agentId, (src) => {
        if (!img.current) return;
        img.current.src = src;
        img.current.dataset.ready = "";
      }),
    [hub, agentId],
  );
  return <img ref={img} className="bk-live" alt={label} />;
}
