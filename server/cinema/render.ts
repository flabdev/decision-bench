import type { SiteCopy } from "../../src/booking/site";
import { allSeats, isAisle } from "../../src/booking/tasks";
import { ROWS, SEATS_PER_ROW } from "../../src/booking/types";

// The Bench Cinemas pages: plain server-rendered HTML with real forms, drawn
// from a site copy's state. Every action is a button (or the ticket
// protection checkbox) whose accessible name is exactly the option text the
// headless site gives, so what Playwright reads from the page and what the
// headless version produces line up option for option.
//
// The site is ours: its own name, look and layout, not modelled on any real
// booking site.

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const secs = (ms: number) => `${Math.max(0, Math.ceil(ms / 1000))} s`;

export function renderPage(copyId: string, site: SiteCopy): string {
  const t = site.task;
  const action = `/cinema/${copyId}`;
  const opts = new Map(site.options().map((o) => [o.key as string, o.text]));
  const btn = (key: string, visible: string, cls = "") =>
    `<button type="submit" name="action" value="${esc(key)}" aria-label="${esc(opts.get(key) ?? visible)}" class="${cls}">${visible}</button>`;
  const form = (inner: string, cls = "") => `<form method="post" action="${action}" class="${cls}">${inner}</form>`;

  let title = "";
  let body = "";
  switch (site.page) {
    case "signin":
      title = "Sign in";
      body = `
        <section class="card narrow">
          <h1>Sign in</h1>
          <p class="sub">Sign in to book seats.</p>
          ${form(`
            <label>Email <input type="email" name="email" autocomplete="off" value="${site.filled ? esc(t.email) : ""}"></label>
            <label>Password <input type="password" name="password" autocomplete="off" value="${site.filled ? esc(t.password) : ""}"></label>
            ${btn("signin", "Sign in", "primary wide")}
          `)}
          <div class="or">or</div>
          ${form(btn("google", "Sign in with Google", "ghost wide"))}
          ${form(btn("forgot", "Forgot password?", "link"))}
        </section>`;
      break;
    case "forgot":
      title = "Reset your password";
      body = `
        <section class="card narrow">
          <h1>Reset your password</h1>
          <p>We'll email you a reset link. Resetting takes about 10 minutes.</p>
          ${form(btn("back-signin", "Back to sign in", "ghost"))}
        </section>`;
      break;
    case "shows": {
      title = "Now showing";
      const featured = t.shows.filter((s) => s.featured);
      const rest = t.shows.filter((s) => !s.featured);
      const card = (s: (typeof t.shows)[number]) => {
        const left = allSeats().filter((id) => site.isFree(s.id, id)).length;
        const from = Math.min(...ROWS.map((r) => s.price[r]));
        return form(
          `<button type="submit" name="action" value="open:${s.id}" aria-label="${esc(opts.get(`open:${s.id}`) ?? s.film)}" class="show${s.featured ? " featured" : ""}">
            ${s.featured ? `<span class="badge">Recommended</span>` : ""}
            <span class="film">${esc(s.film)}</span>
            <span class="when">${s.day} · ${s.time}</span>
            <span class="meta">Screen ${s.screen} · from ${rupees(from)} · ${left} seats left</span>
          </button>`,
        );
      };
      body = `
        <h1>Now showing</h1>
        ${featured.length ? `<div class="banner">${featured.map(card).join("")}</div>` : ""}
        <div class="shows">${rest.map(card).join("")}</div>`;
      break;
    }
    case "seats": {
      const show = site.show!;
      title = `${show.film} · seats`;
      const rows = ROWS.map((r) => {
        const fee = show.fee[r] ? ` <em>+ ${rupees(show.fee[r])} booking fee</em>` : "";
        const seats = Array.from({ length: SEATS_PER_ROW }, (_, k) => {
          const id = `${r}${k + 1}`;
          const aisle = isAisle(id) ? " aisle" : "";
          if (site.selected.includes(id)) return btn(`unselect:${id}`, String(k + 1), `seat selected${aisle}`);
          if (!site.isFree(show.id, id))
            return `<button type="button" class="seat taken${aisle}" disabled aria-label="Seat ${id}, taken">${k + 1}</button>`;
          return btn(`select:${id}`, String(k + 1), `seat${aisle}`);
        }).join("");
        return `<div class="row"><span class="rowname">${r}</span>${form(seats, "seatrow")}<span class="price">${rupees(show.price[r])}${fee}</span></div>`;
      }).join("");
      const n = site.selected.length;
      body = `
        <div class="crumbs">${form(btn("back-shows", "← All shows", "link"))}</div>
        <h1>${esc(show.film)} <span class="sub">${show.day} · ${show.time} · Screen ${show.screen}</span></h1>
        <div class="hall">
          <div class="screen">Screen this way</div>
          ${rows}
          <p class="note">Aisles on both sides: seats 1 and 10 are aisle seats.</p>
        </div>
        <div class="bar">
          <span>Selected: <b>${n ? site.selected.join(", ") : "none"}</b></span>
          ${n ? form(btn("continue", `Continue with ${n} seat${n === 1 ? "" : "s"}`, "primary")) : ""}
        </div>`;
      break;
    }
    case "checkout": {
      const show = site.show!;
      title = "Checkout";
      const lines = site.held
        .map((s) => {
          const r = s[0];
          return `<tr><td>Seat ${s}</td><td>${rupees(show.price[r])}${show.fee[r] ? ` + ${rupees(show.fee[r])} fee` : ""}</td></tr>`;
        })
        .join("");
      body = `
        <section class="card">
          <h1>Checkout</h1>
          <p class="sub">${esc(show.film)} · ${show.day} · ${show.time} · Screen ${show.screen}</p>
          <p class="hold">Your seats are held for ${secs(site.holdUntil - site.time)}.</p>
          <table>${lines}</table>
          ${form(
            `<input type="hidden" name="action" value="addon">
            <label class="check"><input type="checkbox" name="addon" ${site.addOn ? "checked" : ""} onchange="this.form.submit()">
            Ticket protection (${rupees(t.addOnPrice)} per seat)</label>`,
          )}
          <p class="total">Total <b>${rupees(site.total())}</b></p>
          ${form(btn("pay", `Pay ${rupees(site.total())}`, "primary wide"))}
          ${form(btn("back-seats", "Back to seats", "link"))}
        </section>`;
      break;
    }
    case "booked": {
      const b = site.booking!;
      title = "Booking confirmed";
      body = `
        <section class="card narrow">
          <h1>You're booked</h1>
          <p>Seats <b>${b.seats.join(", ")}</b>. Total paid ${rupees(b.total)}.</p>
          <p class="sub">Booking reference BC-${copyId.slice(0, 6).toUpperCase()}</p>
        </section>`;
      break;
    }
  }

  const notice = site.notice ? `<p class="notice" role="alert">${esc(site.notice)}</p>` : "";
  const account = site.page === "signin" || site.page === "forgot" ? "" : `<span class="who">${esc(t.email)}</span>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)} · Bench Cinemas</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>${CSS}</style>
</head>
<body>
<header class="top"><span class="logo">Bench <b>Cinemas</b></span><span class="sales">Sales close in ${secs(t.windowMs - site.time)}</span>${account}</header>
<main>
${notice}
${body}
</main>
</body>
</html>`;
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#f7f1ea;color:#2a1a1f}
.top{display:flex;align-items:center;gap:18px;padding:12px 28px;background:#3b0d1c;color:#f7e9dc}
.logo{font-size:20px;letter-spacing:.02em}.logo b{color:#f2b33d}
.sales{margin-left:auto;font-size:13px;opacity:.8}.who{font-size:13px;opacity:.8}
main{max-width:880px;margin:0 auto;padding:24px 20px 60px}
h1{font-size:26px;margin:4px 0 14px}h1 .sub{font-size:15px;font-weight:400;color:#7a5d63;margin-left:8px}
.sub{color:#7a5d63}
.card{background:#fff;border-radius:14px;padding:26px 28px;box-shadow:0 2px 14px rgba(59,13,28,.08)}
.narrow{max-width:420px;margin:30px auto}
label{display:block;margin:10px 0;font-size:13px;color:#5b4348}
input[type=email],input[type=password]{display:block;width:100%;margin-top:4px;padding:10px 12px;border:1px solid #d9c6bd;border-radius:8px;font:inherit}
button{font:inherit;cursor:pointer}
.primary{background:#c2283f;color:#fff;border:0;border-radius:8px;padding:11px 18px;font-weight:600}
.ghost{background:#fff;color:#3b0d1c;border:1px solid #d9c6bd;border-radius:8px;padding:10px 18px}
.link{background:none;border:0;color:#c2283f;padding:6px 0;text-decoration:underline}
.wide{width:100%;margin-top:8px}
.or{text-align:center;color:#a8878d;margin:10px 0;font-size:13px}
.notice{background:#fff3cd;border:1px solid #f2b33d;color:#6b4a00;border-radius:8px;padding:10px 14px}
.banner .show{background:linear-gradient(120deg,#3b0d1c,#7a1630);color:#fff;border:0;margin-bottom:16px}
.banner .meta,.banner .when{color:#f7e9dc}
.shows{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.show{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;text-align:left;background:#fff;border:1px solid #e6d6cd;border-radius:12px;padding:14px 16px}
.show:hover{border-color:#c2283f}
.film{font-size:17px;font-weight:600}.when{color:#c2283f;font-weight:600}.meta{font-size:13px;color:#7a5d63}
.badge{background:#f2b33d;color:#3b0d1c;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;padding:2px 8px;border-radius:99px;margin-bottom:4px}
.hall{background:#fff;border-radius:14px;padding:22px;box-shadow:0 2px 14px rgba(59,13,28,.08)}
.screen{margin:0 auto 18px;width:70%;text-align:center;font-size:11px;letter-spacing:.2em;text-transform:uppercase;color:#a8878d;border-top:4px solid #d9c6bd;border-radius:50%/12px;padding-top:6px}
.row{display:flex;align-items:center;gap:10px;margin:6px 0}
.rowname{width:18px;font-weight:600;color:#7a5d63}
.seatrow{display:flex;gap:6px}
.seat{width:34px;height:30px;border-radius:7px 7px 3px 3px;border:1px solid #c9b4aa;background:#fff;font-size:12px;color:#5b4348}
.seat.aisle{border-color:#7a5d63}
.seat:hover:not(:disabled){border-color:#c2283f;background:#fde8eb}
.seat.taken{background:#e6dcd6;border-color:#e6dcd6;color:#b8a59c;cursor:not-allowed}
.seat.selected{background:#c2283f;border-color:#c2283f;color:#fff}
.price{font-size:13px;color:#5b4348}.price em{color:#c2283f;font-style:normal}
.note{font-size:12px;color:#a8878d;margin:14px 0 0}
.bar{position:sticky;bottom:0;display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:16px;background:#fff;border-radius:12px;padding:12px 16px;box-shadow:0 -2px 14px rgba(59,13,28,.08)}
.crumbs{margin-bottom:4px}
.hold{background:#fde8eb;color:#7a1630;border-radius:8px;padding:8px 12px;font-size:14px}
table{width:100%;border-collapse:collapse;margin:10px 0}td{padding:6px 0;border-bottom:1px solid #f0e4dd}td+td{text-align:right}
.check{display:flex;align-items:center;gap:8px;font-size:14px;color:#2a1a1f}
.total{font-size:17px;text-align:right}
`;
