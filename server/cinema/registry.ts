import type { SiteCopy } from "../../src/booking/site";

// Every live copy of the Bench Cinemas site, by its unguessable id. A run
// registers one copy per model per task; the pages and the browser harness
// both find it here. Copies only exist while their run needs them.

export interface CinemaCopy {
  id: string;
  site: SiteCopy;
  /** What the last form post did: carried out, or refused because the page had moved on. */
  last: "ok" | "late" | null;
}

const copies = new Map<string, CinemaCopy>();

export function registerCopy(site: SiteCopy): CinemaCopy {
  const copy: CinemaCopy = { id: crypto.randomUUID(), site, last: null };
  copies.set(copy.id, copy);
  return copy;
}

export function getCopy(id: string): CinemaCopy | undefined {
  return copies.get(id);
}

export function dropCopy(id: string): void {
  copies.delete(id);
}
