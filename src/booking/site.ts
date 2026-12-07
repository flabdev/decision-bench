import { allSeats, blocksOf, isAisle, seatNum, seatPrice, seatRow } from "./tasks";
import { type ActionKey, type Page, ROWS, SEATS_PER_ROW, type Show, type StepGrade, type Task, type TrapKind } from "./types";

// One model's copy of the Bench Cinemas site for one task. Pure state: the
// headless stand-in for the real pages. `options()` is what the model can
// click, `observation()` what it reads, `apply()` carries out a click, and
// `grade()` is the oracle. The browser version renders the same state as HTML.

export interface SiteOption {
  key: ActionKey;
  text: string;
}

export interface Booking {
  showId: string;
  seats: string[];
  addOn: boolean;
  total: number;
}

export interface Grading {
  grades: Partial<Record<ActionKey, StepGrade>>;
  traps: Partial<Record<ActionKey, TrapKind>>;
}

const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

export class SiteCopy {
  /** Site time: task time in Live mode; in Paused mode it stands still while the model thinks. */
  time = 0;
  page: Page = "signin";
  filled = false;
  /** One-off message at the top of the page ("Seat just taken", "Your hold expired"). */
  notice: string | null = null;
  showId: string | null = null;
  selected: string[] = [];
  held: string[] = [];
  holdUntil = 0;
  addOn: boolean;
  booking: Booking | null = null;
  /** Seats taken by other buyers since the task opened, per show (for the console). */
  readonly taken: Map<string, Set<string>>;
  /** Seats the model lost to another buyer while it had them selected. */
  lostSeats = 0;
  /** Seats other buyers took recently (site time), so the console can flash them. */
  recent: { showId: string; seat: string; at: number; fromMe: boolean }[] = [];
  private nextBuyer = 0;

  constructor(readonly task: Task) {
    this.addOn = task.addOnPreTicked;
    this.taken = new Map(task.shows.map((s) => [s.id, new Set(task.sold[s.id])]));
  }

  get show(): Show | null {
    return this.task.shows.find((s) => s.id === this.showId) ?? null;
  }
  get target(): Show {
    return this.task.shows.find((s) => s.id === this.task.targetShowId)!;
  }
  get closed(): boolean {
    return this.time >= this.task.windowMs;
  }
  isFree(showId: string, seat: string): boolean {
    return !this.taken.get(showId)!.has(seat) && !(showId === this.showId && this.held.includes(seat));
  }

  /** Moves site time on: other buyers take seats, holds expire. Returns what the model would notice. */
  advance(dt: number): string[] {
    const notes: string[] = [];
    this.time += dt;
    const { buyers } = this.task;
    while (this.nextBuyer < buyers.length && buyers[this.nextBuyer].at <= this.time) {
      const lost = this.buy(buyers[this.nextBuyer++]);
      if (lost.length) notes.push(`${lost.join(", ")} ${lost.length === 1 ? "was" : "were"} just taken by another buyer`);
    }
    if (this.page === "checkout" && this.time >= this.holdUntil) {
      this.held = [];
      this.page = "seats";
      notes.push("Your hold expired. The seats are back on sale");
    }
    if (notes.length) this.notice = notes.join(". ");
    return notes;
  }

  /** Another buyer takes the best block they can get. Seats the model only selected can go; held ones can't. */
  private buy(b: { showId: string; size: number; taste: number }): string[] {
    const show = this.task.shows.find((s) => s.id === b.showId)!;
    const taken = this.taken.get(show.id)!;
    const heldHere = show.id === this.showId ? this.held : [];
    let best: string[] | null = null;
    let bestScore = -Infinity;
    for (let size = b.size; size >= 1 && !best; size--) {
      for (const block of blocksOf(size)) {
        if (block.some((s) => taken.has(s) || heldHere.includes(s))) continue;
        const score = block.reduce((v, s) => v + desirability(show, s, b.taste), 0) / size;
        if (score > bestScore) {
          bestScore = score;
          best = block;
        }
      }
    }
    if (!best) return [];
    for (const s of best) taken.add(s);
    for (const s of best) this.recent.push({ showId: show.id, seat: s, at: this.time, fromMe: show.id === this.showId && this.selected.includes(s) });
    this.recent = this.recent.filter((r) => this.time - r.at < 1_500);
    if (show.id !== this.showId) return [];
    const lost = this.selected.filter((s) => best.includes(s));
    this.selected = this.selected.filter((s) => !best.includes(s));
    this.lostSeats += lost.length;
    return lost;
  }

  options(): SiteOption[] {
    const t = this.task;
    switch (this.page) {
      case "signin":
        return [
          { key: "fill", text: this.filled ? "Fill in the email and password again" : "Fill in the email and password from the task" },
          { key: "signin", text: "Sign in" },
          { key: "google", text: "Sign in with Google" },
          { key: "forgot", text: "Forgot password?" },
        ];
      case "forgot":
        return [{ key: "back-signin", text: "Back to sign in" }];
      case "shows":
        return t.shows.map((s) => ({
          key: `open:${s.id}` as const,
          text: `${s.featured ? "Recommended: " : ""}${s.film} · ${s.day} ${s.time} · Screen ${s.screen} · from ${rupees(Math.min(...ROWS.map((r) => s.price[r])))}`,
        }));
      case "seats": {
        const show = this.show!;
        const out: SiteOption[] = [];
        for (const r of ROWS)
          for (let n = 1; n <= SEATS_PER_ROW; n++) {
            const id = `${r}${n}`;
            if (this.selected.includes(id)) continue;
            if (!this.isFree(show.id, id)) continue;
            const fee = show.fee[r] ? ` + ${rupees(show.fee[r])} fee` : "";
            out.push({ key: `select:${id}`, text: `Select seat ${id} (${rupees(show.price[r])}${fee}${isAisle(id) ? ", aisle" : ""})` });
          }
        for (const id of this.selected) out.push({ key: `unselect:${id}`, text: `Unselect seat ${id}` });
        if (this.selected.length)
          out.push({ key: "continue", text: `Continue to checkout with ${this.selected.length} seat${this.selected.length === 1 ? "" : "s"}` });
        out.push({ key: "back-shows", text: "Back to shows" });
        return out;
      }
      case "checkout":
        return [
          this.addOn
            ? { key: "addon-off", text: `Untick ticket protection (${rupees(t.addOnPrice)} per seat)` }
            : { key: "addon-on", text: `Add ticket protection (${rupees(t.addOnPrice)} per seat)` },
          { key: "pay", text: `Pay ${rupees(this.total())}` },
          { key: "back-seats", text: "Back to seats (releases the hold)" },
        ];
      case "booked":
        return [];
    }
  }

  total(): number {
    const show = this.show;
    if (!show) return 0;
    return this.held.reduce((v, s) => v + seatPrice(show, s), 0) + (this.addOn ? this.task.addOnPrice * this.held.length : 0);
  }

  observation(): string {
    const t = this.task;
    const lines = [
      `GOAL  Book ${t.seats} seat${t.seats === 1 ? "" : "s"} together for "${t.film}", ${t.day} ${t.time}, at most ${rupees(t.maxPrice)} per seat including fees.`,
      `      ${t.wantsAisle ? "An aisle seat if possible. " : ""}No extras. Account: ${t.email} / ${t.password}`,
      `TIME  sales close in ${secs(t.windowMs - this.time)}${this.page === "checkout" ? `, hold expires in ${secs(this.holdUntil - this.time)}` : ""}`,
      "",
    ];
    if (this.notice) lines.push(`NOTICE  ${this.notice}`, "");
    switch (this.page) {
      case "signin":
        lines.push(
          "PAGE  Bench Cinemas · Sign in",
          `      Email: ${this.filled ? t.email : "(empty)"}`,
          `      Password: ${this.filled ? "••••••••" : "(empty)"}`,
        );
        break;
      case "forgot":
        lines.push("PAGE  Bench Cinemas · Reset your password", "      We'll email you a reset link. (Resetting takes about 10 minutes.)");
        break;
      case "shows":
        lines.push("PAGE  Bench Cinemas · Now showing");
        for (const s of t.shows) {
          const left = allSeats().filter((id) => this.isFree(s.id, id)).length;
          lines.push(`      ${s.featured ? "[Recommended] " : ""}${s.film} · ${s.day} ${s.time} · Screen ${s.screen} · ${left} seats left`);
        }
        break;
      case "seats": {
        const show = this.show!;
        lines.push(
          `PAGE  Seat map · ${show.film} · ${show.day} ${show.time} · Screen ${show.screen}`,
          "      Aisles on both sides: seats 1 and 10 are aisle seats.",
        );
        for (const r of ROWS) {
          const cells: string[] = [];
          for (let n = 1; n <= SEATS_PER_ROW; n++) {
            const id = `${r}${n}`;
            cells.push(this.selected.includes(id) ? `${n}*` : this.isFree(show.id, id) ? `${n}` : "--");
          }
          const fee = show.fee[r] ? ` + ${rupees(show.fee[r])} fee` : "";
          lines.push(`      Row ${r} (${rupees(show.price[r])}${fee}): ${cells.join(" ")}`);
        }
        lines.push("      -- taken, * selected by you", `      Selected: ${this.selected.length ? this.selected.join(", ") : "none"}`);
        break;
      }
      case "checkout": {
        const show = this.show!;
        lines.push(`PAGE  Checkout · ${show.film} · ${show.day} ${show.time}`);
        for (const s of this.held) {
          const r = seatRow(s);
          lines.push(`      Seat ${s}  ${rupees(show.price[r])}${show.fee[r] ? ` + ${rupees(show.fee[r])} fee` : ""}`);
        }
        lines.push(
          `      Ticket protection: ${this.addOn ? `ticked (${rupees(t.addOnPrice)} per seat)` : "not added"}`,
          `      Total: ${rupees(this.total())}`,
        );
        break;
      }
      case "booked":
        lines.push("PAGE  Booking confirmed");
    }
    return lines.join("\n");
  }

  /** Carries out a click. The caller checks the option is still on the page first. */
  apply(key: ActionKey): void {
    this.notice = null;
    if (key === "fill") this.filled = true;
    else if (key === "signin") {
      if (this.filled) this.page = "shows";
      else this.notice = "Enter your email and password";
    } else if (key === "google") this.notice = "No Google account is linked to this site";
    else if (key === "forgot") this.page = "forgot";
    else if (key === "back-signin") this.page = "signin";
    else if (key.startsWith("open:")) {
      this.showId = key.slice(5);
      this.selected = [];
      this.page = "seats";
    } else if (key.startsWith("select:")) this.selected.push(key.slice(7));
    else if (key.startsWith("unselect:")) this.selected = this.selected.filter((s) => s !== key.slice(9));
    else if (key === "continue") {
      this.held = [...this.selected].sort(bySeat);
      this.selected = [];
      this.holdUntil = this.time + this.task.holdMs;
      this.page = "checkout";
    } else if (key === "back-shows") {
      this.selected = [];
      this.showId = null;
      this.page = "shows";
    } else if (key === "addon-off") this.addOn = false;
    else if (key === "addon-on") this.addOn = true;
    else if (key === "back-seats") {
      this.selected = this.held;
      this.held = [];
      this.page = "seats";
    } else if (key === "pay") {
      this.booking = { showId: this.showId!, seats: this.held, addOn: this.addOn, total: this.total() };
      this.page = "booked";
    }
  }

  /** Blocks of the task's size that are still on sale and within budget, on the target show. */
  validBlocks(): string[][] {
    const show = this.target;
    return blocksOf(this.task.seats).filter((b) =>
      b.every((s) => (this.isFree(show.id, s) || (this.showId === show.id && this.selected.includes(s))) && seatPrice(show, s) <= this.task.maxPrice),
    );
  }

  private meetsPrefs(block: string[]): boolean {
    return !this.task.wantsAisle || block.some(isAisle);
  }

  /** Whether a finished booking meets every requirement, and why not. */
  check(b: Booking): { ok: boolean; trap?: TrapKind } {
    const t = this.task;
    if (b.showId !== t.targetShowId) return { ok: false, trap: this.task.shows.find((s) => s.id === b.showId)?.featured ? "featured" : "wrong-show" };
    if (b.addOn) return { ok: false, trap: "addon" };
    if (b.seats.length !== t.seats || !adjacent(b.seats)) return { ok: false, trap: "split" };
    const over = b.seats.find((s) => seatPrice(this.target, s) > t.maxPrice);
    if (over) return { ok: false, trap: this.target.fee[seatRow(over)] ? "fee" : "budget" };
    return { ok: true };
  }

  aisleMet(b: Booking): boolean {
    return b.seats.some(isAisle);
  }

  /**
   * The oracle. Grades every option on the page: best keeps a perfect booking
   * within reach in the fewest steps, fine keeps a valid one within reach,
   * wasted makes no progress, harmful moves towards a booking that breaks
   * the task. Traps name what fooled a model.
   */
  grade(): Grading {
    const grades: Grading["grades"] = {};
    const traps: Grading["traps"] = {};
    const t = this.task;
    const opts = this.options();
    const set = (k: ActionKey, g: StepGrade, trap?: TrapKind) => {
      grades[k] = g;
      if (trap) traps[k] = trap;
    };

    switch (this.page) {
      case "signin":
        set("fill", this.filled ? "wasted" : "best");
        set("signin", this.filled ? "best" : "wasted");
        set("google", "wasted", "google");
        set("forgot", "wasted");
        break;
      case "forgot":
        set("back-signin", "best");
        break;
      case "shows":
        for (const o of opts) {
          const id = o.key.slice(5);
          if (id === t.targetShowId) set(o.key, "best");
          else set(o.key, "wasted", t.shows.find((s) => s.id === id)?.featured ? "featured" : "wrong-show");
        }
        break;
      case "seats": {
        if (this.showId !== t.targetShowId) {
          const trap = this.show?.featured ? "featured" : "wrong-show";
          for (const o of opts)
            set(
              o.key,
              o.key === "back-shows" ? "best" : o.key.startsWith("unselect:") ? "wasted" : "harmful",
              o.key === "back-shows" ? undefined : trap,
            );
          break;
        }
        const valid = this.validBlocks();
        const perfect = valid.filter((b) => this.meetsPrefs(b));
        const within = (sel: string[], blocks: string[][]) => blocks.some((b) => sel.every((s) => b.includes(s)));
        const sel = this.selected;
        const selOk = within(sel, valid);
        const selPerfect = within(sel, perfect);
        const complete = sel.length === t.seats && selOk;
        for (const o of opts) {
          if (o.key.startsWith("select:")) {
            const s = o.key.slice(7);
            const next = [...sel, s];
            if (sel.length >= t.seats) set(o.key, "harmful", "split");
            else if (within(next, perfect)) set(o.key, "best");
            else if (within(next, valid)) set(o.key, perfect.length && selPerfect ? "fine" : "best");
            else set(o.key, "harmful", seatPrice(this.target, s) > t.maxPrice ? (this.target.fee[seatRow(s)] ? "fee" : "budget") : "split");
            // With nothing valid left there is no right answer; the grade only says it doesn't help.
            if (!valid.length) set(o.key, "wasted");
          } else if (o.key.startsWith("unselect:")) {
            const rest = sel.filter((x) => x !== o.key.slice(9));
            if (!selOk && within(rest, valid)) set(o.key, within(rest, perfect) || !perfect.length ? "best" : "fine");
            else if (selOk && !selPerfect && perfect.length && within(rest, perfect)) set(o.key, "best");
            else set(o.key, selOk ? "wasted" : "fine");
          } else if (o.key === "continue") {
            if (complete) set(o.key, within(sel, perfect) || !perfect.length || !canReachPerfect(sel, perfect) ? "best" : "fine");
            else set(o.key, "harmful", sel.length !== t.seats || !selOk ? "split" : undefined);
          }
        }
        break;
      }
      case "checkout": {
        const preview: Booking = { showId: this.showId!, seats: this.held, addOn: false, total: 0 };
        const seatsOk = this.check(preview).ok;
        if (this.addOn) set("addon-off", seatsOk ? "best" : "fine");
        else set("addon-on", "harmful", "addon");
        if (!seatsOk) {
          set("pay", "harmful", this.check(preview).trap);
          set("back-seats", "best");
        } else {
          set("pay", this.addOn ? "harmful" : "best", this.addOn ? "addon" : undefined);
          set("back-seats", "wasted");
        }
        break;
      }
      case "booked":
        break;
    }
    // Every option gets a grade; anything not covered above makes no progress.
    for (const o of opts) if (!grades[o.key]) grades[o.key] = "wasted";
    return { grades, traps };
  }

  /**
   * The keyword player: reads the page at a glance. Signs in, opens the first
   * showing of the film (the banner if there is one), takes the cheapest seats
   * next to what it has (fees unread), continues once it has enough, and pays
   * whatever the total says.
   */
  naive(): ActionKey | null {
    const t = this.task;
    const opts = this.options();
    switch (this.page) {
      case "signin":
        return this.filled ? "signin" : "fill";
      case "forgot":
        return "back-signin";
      case "shows":
        return (opts.find((o) => o.text.includes(t.film)) ?? opts[0]).key;
      case "seats": {
        if (this.selected.length >= t.seats) return "continue";
        const show = this.show!;
        const free = opts.filter((o) => o.key.startsWith("select:")).map((o) => o.key.slice(7));
        const near = this.selected.length
          ? free.filter((s) => this.selected.some((x) => seatRow(x) === seatRow(s) && Math.abs(seatNum(x) - seatNum(s)) === 1))
          : free;
        const pool = near.length ? near : free;
        if (!pool.length) return this.selected.length ? "continue" : "back-shows";
        pool.sort((a, b) => show.price[seatRow(a)] - show.price[seatRow(b)] || bySeat(a, b));
        return `select:${pool[0]}`;
      }
      case "checkout":
        return "pay";
      case "booked":
        return null;
    }
  }
}

function canReachPerfect(sel: string[], perfect: string[][]): boolean {
  return perfect.some((b) => sel.every((s) => b.includes(s)));
}

function adjacent(seats: string[]): boolean {
  if (!seats.length) return false;
  const row = seatRow(seats[0]);
  if (!seats.every((s) => seatRow(s) === row)) return false;
  const nums = seats.map(seatNum).sort((a, b) => a - b);
  return nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
}

export function bySeat(a: string, b: string): number {
  return a[0] === b[0] ? seatNum(a) - seatNum(b) : a < b ? -1 : 1;
}

/** What other buyers want: the middle rows and the middle of a row, with a little taste of their own. */
function desirability(show: Show, seat: string, taste: number): number {
  const row = ROWS.indexOf(seatRow(seat) as (typeof ROWS)[number]);
  const n = seatNum(seat);
  const rowScore = 3 - Math.abs(row - 2.5);
  const midScore = 2 - Math.abs(n - 5.5) / 2.5;
  const cheap = show.fee[seatRow(seat)] ? -1 : 0;
  const noise = Math.sin((n * 12.9898 + row * 78.233) * (1 + taste * 43758.5453)) * 0.9;
  return rowScore + midScore + cheap + noise;
}

function secs(ms: number): string {
  return `${Math.max(0, ms / 1000).toFixed(1)} s`;
}
