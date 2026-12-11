import { type Browser, type BrowserContext, type CDPSession, chromium, type Locator, type Page } from "playwright";
import type { BookingHarness, PageView } from "../../src/booking/simulation";
import type { SiteCopy } from "../../src/booking/site";
import type { ActionKey } from "../../src/booking/types";
import { type CinemaCopy, dropCopy, registerCopy } from "../cinema/registry";

// The shared Perceive and Act steps: a real Chromium, one tab per model, on
// that model's copy of Bench Cinemas.
//
//   Perceive: reload the page and read its accessibility tree, the way browser
//   agents see pages. The interactive elements become the numbered options.
//   Act: type into the fields or click the element the model chose, and let
//   the site's own form handling decide what happened.
//
// The same code runs for every model, and the match keeps its clock still
// while it runs, so none of this counts against a model.
//
// With `live` on (console runs), each tab streams its frames (Chromium's
// screencast) and every action is shown on the page the way a person would
// make it: a cursor moves to the element, the element lights up, the click
// ripples, and text is typed key by key. That takes about half a second per
// action, all of it on the browser's side of the clock.

interface Tab {
  context: BrowserContext;
  page: Page;
  copy: CinemaCopy | null;
  url: string | null;
  cdp: CDPSession | null;
  /** The latest screencast frame, base64 JPEG. */
  frame: string | null;
  frameSeq: number;
  cursor: { x: number; y: number };
}

export interface LaunchOptions {
  /** Show the Chromium windows. */
  headed?: boolean;
  /** Stream frames and show each action on the page (cursor, highlight, typing). */
  live?: boolean;
}

export interface Frame {
  agentId: string;
  seq: number;
  data: string;
}

const VIEWPORT = { width: 780, height: 600 };
const MOVE_MS = 320;
const PRESS_MS = 180;
const TYPE_DELAY_MS = 22;

// YAML wraps an entry in single quotes when its name has a colon in it.
const ELEMENT = /^\s*- ('?)(button|checkbox|textbox|link) "((?:[^"\\]|\\.)*)"(.*)$/;

/** Turns a page's accessibility snapshot into options, matched to the site's actions by their names. */
export function optionsFromSnapshot(snapshot: string, site: SiteCopy): PageView["options"] {
  const byText = new Map(site.options().map((o) => [o.text, o]));
  const out: PageView["options"] = [];
  const seen = new Set<string>();
  const add = (o: { key: ActionKey; text: string } | undefined) => {
    if (!o || seen.has(o.key)) return;
    seen.add(o.key);
    out.push(o);
  };
  for (const line of snapshot.split("\n")) {
    const m = ELEMENT.exec(line);
    if (!m) continue;
    const [, quoted, role, rawName, rest] = m;
    if (rest.includes("[disabled]")) continue;
    let name = rawName.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    if (quoted) name = name.replace(/''/g, "'");
    if (role === "textbox") add(site.options().find((o) => o.key === "fill"));
    else if (role === "checkbox") add(site.options().find((o) => o.key === (rest.includes("[checked]") ? "addon-off" : "addon-on")));
    else add(byText.get(name));
  }
  return out;
}

const SEAT_FREE = /^Select seat ([A-Z])(\d+) \((₹[\d,]+)(?: \+ (₹[\d,]+) fee)?(?:, aisle)?\)$/;
const SEAT_TAKEN = /^Seat ([A-Z])(\d+), taken$/;
const SEAT_MINE = /^Unselect seat ([A-Z])(\d+)$/;
const SEAT_NOISE = /^(Screen this way\s*)?(₹[\d,]+(\s*\+ ₹[\d,]+ booking fee)?\s*)?[A-Z]?$/;

interface SeatRow {
  price: string | null;
  fee: string | null;
  free: number[];
  taken: number[];
  mine: number[];
}

/** "1–4, 6, 8–10" */
function runs(nums: number[]): string {
  const out: string[] = [];
  const xs = [...nums].sort((a, b) => a - b);
  for (let i = 0; i < xs.length; ) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
    out.push(i === j ? `${xs[i]}` : `${xs[i]}–${xs[j]}`);
    i = j + 1;
  }
  return out.join(", ");
}

/**
 * The accessibility snapshot, condensed for a model to read: one line per
 * element with its role, without the YAML punctuation, and the seat buttons
 * gathered into one line per row. Nothing on the page is left out; every
 * model gets the same text.
 */
export function compactPage(snapshot: string): string {
  const out: string[] = [];
  const rows = new Map<string, SeatRow>();
  let seatsAt = -1;
  const row = (r: string) => {
    const x = rows.get(r) ?? { price: null, fee: null, free: [], taken: [], mine: [] };
    rows.set(r, x);
    return x;
  };
  // Labels the page prints next to a field or checkbox repeat its name; the field line says it already.
  const labels = new Set([...snapshot.matchAll(/- (?:textbox|checkbox) "((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]));
  const unq = (v: string) =>
    v
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .replace(/^'(.*)'$/, "$1");
  for (const line of snapshot.split("\n")) {
    const m = /^\s*- (?:'?)([a-z]+)(?: "((?:[^"\\]|\\.)*)")?([^:]*?)(?::\s*(.*))?$/.exec(line);
    if (!m) continue;
    const [, role, rawName = "", attrs, rawValue = ""] = m;
    const name = rawName.replace(/\\"/g, '"');
    const value = unq(rawValue);
    if (role === "button") {
      const free = SEAT_FREE.exec(name);
      const taken = SEAT_TAKEN.exec(name);
      const mine = SEAT_MINE.exec(name);
      if (free || taken || mine) {
        if (seatsAt < 0) seatsAt = out.length;
        if (free) {
          const r = row(free[1]);
          r.free.push(Number(free[2]));
          r.price = free[3];
          r.fee = free[4] ?? null;
        } else if (taken) row(taken[1]).taken.push(Number(taken[2]));
        else if (mine) row(mine[1]).mine.push(Number(mine[2]));
        continue;
      }
      out.push(`[button] ${name}${attrs.includes("[disabled]") ? " (disabled)" : ""}`);
    } else if (role === "heading") out.push(`# ${name || value}`);
    else if (role === "textbox") out.push(`[field] ${name}: ${value || "(empty)"}`);
    else if (role === "checkbox") out.push(`[checkbox] ${name}: ${attrs.includes("[checked]") ? "ticked" : "not ticked"}`);
    else if (role === "alert") out.push(`NOTICE ${name || value}`);
    else if (role === "row") out.push(`  ${name}`);
    else if (role === "text" || role === "paragraph") {
      if (!value || labels.has(value) || /^Screen this way/.test(value) || (seatsAt >= 0 && SEAT_NOISE.test(value))) continue;
      out.push(value);
    }
    // banner, main, table, rowgroup, cell, separator: structure only
  }
  if (seatsAt >= 0) {
    const lines = [...rows].map(([r, x]) => {
      const parts = [x.free.length ? `free ${runs(x.free)}` : "no free seats"];
      if (x.mine.length) parts.push(`selected by you ${runs(x.mine)}`);
      if (x.taken.length) parts.push(`taken ${runs(x.taken)}`);
      const price = x.price ? ` · ${x.price}${x.fee ? ` + ${x.fee} fee` : ""} a seat` : "";
      return `Row ${r}${price} · ${parts.join(" · ")}`;
    });
    out.splice(seatsAt, 0, "SEATS (screen at the front, row A nearest)", ...lines);
  }
  return out.join("\n");
}

export class BrowserHarness implements BookingHarness {
  private tabs = new Map<string, Tab>();

  private constructor(
    private browser: Browser,
    private baseUrl: string,
    private live: boolean,
  ) {}

  static async launch(baseUrl: string, agentIds: string[], opts: LaunchOptions = {}): Promise<BrowserHarness> {
    const browser = await chromium.launch({ headless: !opts.headed });
    const h = new BrowserHarness(browser, baseUrl, !!opts.live);
    for (const id of agentIds) {
      const context = await browser.newContext({ viewport: VIEWPORT });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      const tab: Tab = { context, page, copy: null, url: null, cdp: null, frame: null, frameSeq: 0, cursor: { x: VIEWPORT.width / 2, y: 80 } };
      if (opts.live) {
        const cdp = await context.newCDPSession(page);
        cdp.on("Page.screencastFrame", (f) => {
          tab.frame = f.data;
          tab.frameSeq++;
          cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {});
        });
        await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, maxWidth: 800, maxHeight: 608 });
        tab.cdp = cdp;
      }
      h.tabs.set(id, tab);
    }
    return h;
  }

  /** Each tab's latest frame (live runs only). */
  frames(): Frame[] {
    const out: Frame[] = [];
    for (const [agentId, t] of this.tabs) if (t.frame) out.push({ agentId, seq: t.frameSeq, data: t.frame });
    return out;
  }

  url(agentId: string): string | null {
    return this.tabs.get(agentId)?.url ?? null;
  }

  async open(agentId: string, site: SiteCopy): Promise<void> {
    const tab = this.tab(agentId);
    if (tab.copy) dropCopy(tab.copy.id);
    tab.copy = registerCopy(site);
    tab.url = `${this.baseUrl}/cinema/${tab.copy.id}`;
    await tab.page.goto(tab.url);
    await this.restCursor(tab);
  }

  async perceive(agentId: string, site: SiteCopy): Promise<PageView> {
    const tab = this.tab(agentId);
    // A fresh load, so the page shows the site as it is now.
    await tab.page.goto(tab.url!);
    const snapshot = await tab.page.locator("body").ariaSnapshot();
    await this.restCursor(tab);
    const header = site.observation().split("\n").slice(0, 3).join("\n");
    return { text: `${header}\n\nPAGE (from the accessibility tree)\n${compactPage(snapshot)}`, options: optionsFromSnapshot(snapshot, site) };
  }

  async act(agentId: string, site: SiteCopy, key: ActionKey, text: string): Promise<"ok" | "late"> {
    const tab = this.tab(agentId);
    const { page } = tab;
    const copy = tab.copy!;
    copy.last = null;
    if (key === "fill") {
      await this.type(tab, page.getByRole("textbox", { name: "Email", exact: true }), site.task.email);
      await this.type(tab, page.getByRole("textbox", { name: "Password", exact: true }), site.task.password);
      site.filled = true;
      return "ok";
    }
    const target = key === "addon-on" || key === "addon-off" ? page.getByRole("checkbox") : page.getByRole("button", { name: text, exact: true });
    await this.point(tab, target);
    // Each action is a form post that redirects back to the page.
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), target.click()]);
    await page.waitForLoadState("domcontentloaded");
    await this.restCursor(tab);
    return copy.last ?? "ok";
  }

  async close(): Promise<void> {
    for (const t of this.tabs.values()) {
      if (t.copy) dropCopy(t.copy.id);
      t.cdp?.send("Page.stopScreencast").catch(() => {});
    }
    await this.browser.close().catch(() => {});
  }

  /** True once the whole browser is gone (closed or crashed), so the runner can cut the match short. */
  disconnected(): boolean {
    return !this.browser.isConnected();
  }

  private tab(agentId: string): Tab {
    const t = this.tabs.get(agentId);
    if (!t) throw new Error(`No browser tab for ${agentId}`);
    return t;
  }

  /** Types into a field key by key (live) or fills it at once. */
  private async type(tab: Tab, field: Locator, text: string) {
    if (!this.live) return field.fill(text);
    await this.point(tab, field);
    await field.fill("");
    await field.pressSequentially(text, { delay: TYPE_DELAY_MS });
  }

  /** Live runs: moves the cursor to the element, lights it up and shows the press. */
  private async point(tab: Tab, target: Locator) {
    if (!this.live) return;
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    if (!box) return;
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await tab.page.evaluate(drawPointer, { from: tab.cursor, to, box, moveMs: MOVE_MS, pressMs: PRESS_MS }).catch(() => {});
    tab.cursor = to;
    await tab.page.waitForTimeout(MOVE_MS + PRESS_MS);
  }

  /** Live runs: puts the cursor back where it was after a page load. */
  private async restCursor(tab: Tab) {
    if (!this.live) return;
    await tab.page.evaluate(drawPointer, { from: tab.cursor, to: tab.cursor, box: null, moveMs: 0, pressMs: 0 }).catch(() => {});
  }
}

/** Runs in the page: draws the cursor, moves it, and rings and ripples the target. */
function drawPointer(a: {
  from: { x: number; y: number };
  to: { x: number; y: number };
  box: { x: number; y: number; width: number; height: number } | null;
  moveMs: number;
  pressMs: number;
}) {
  const top = "2147483647";
  for (const id of ["__bench_cursor", "__bench_ring"]) document.getElementById(id)?.remove();
  const cursor = document.createElement("div");
  cursor.id = "__bench_cursor";
  cursor.innerHTML =
    '<svg width="26" height="30" viewBox="0 0 26 30"><path d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13 17 L21 17 Z" fill="#111" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
  Object.assign(cursor.style, {
    position: "fixed",
    left: "0",
    top: "0",
    zIndex: top,
    pointerEvents: "none",
    transform: `translate(${a.from.x - 3}px, ${a.from.y - 2}px)`,
    transition: `transform ${a.moveMs}ms cubic-bezier(.3,.7,.3,1)`,
    filter: "drop-shadow(0 2px 3px rgba(0,0,0,.35))",
  });
  document.body.appendChild(cursor);
  if (!a.box) return;
  const b = a.box;
  const ring = document.createElement("div");
  ring.id = "__bench_ring";
  Object.assign(ring.style, {
    position: "fixed",
    left: `${b.x - 5}px`,
    top: `${b.y - 5}px`,
    width: `${b.width + 10}px`,
    height: `${b.height + 10}px`,
    border: "3px solid #2563eb",
    borderRadius: "9px",
    boxShadow: "0 0 0 5px rgba(37,99,235,.22)",
    zIndex: String(Number(top) - 1),
    pointerEvents: "none",
    opacity: "0",
    transition: "opacity 160ms",
  });
  document.body.appendChild(ring);
  cursor.getBoundingClientRect();
  cursor.style.transform = `translate(${a.to.x - 3}px, ${a.to.y - 2}px)`;
  ring.style.opacity = "1";
  setTimeout(() => {
    const ripple = document.createElement("div");
    Object.assign(ripple.style, {
      position: "fixed",
      left: `${a.to.x - 18}px`,
      top: `${a.to.y - 18}px`,
      width: "36px",
      height: "36px",
      borderRadius: "50%",
      background: "rgba(37,99,235,.45)",
      zIndex: String(Number(top) - 1),
      pointerEvents: "none",
      transform: "scale(.2)",
      opacity: "1",
      transition: `transform ${a.pressMs}ms ease-out, opacity ${a.pressMs}ms ease-out`,
    });
    document.body.appendChild(ripple);
    ripple.getBoundingClientRect();
    ripple.style.transform = "scale(1.6)";
    ripple.style.opacity = "0";
  }, a.moveMs);
}
