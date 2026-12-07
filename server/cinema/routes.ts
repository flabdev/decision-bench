import type { BunRequest } from "bun";
import type { ActionKey } from "../../src/booking/types";
import { getCopy } from "./registry";
import { renderPage } from "./render";

// The Bench Cinemas site: GET draws a copy's current page, POST carries out a
// form action and redirects back (post/redirect/get), like any server-rendered
// site. A click on something the page no longer offers (a seat someone else
// just took) is refused with a notice and recorded as "late".

const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });

function sameSite(req: Request, allowed: Set<string> | null): boolean {
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (allowed && !allowed.has(host.startsWith("[") ? host.slice(1, host.indexOf("]")) : host.split(":")[0])) return false;
  const origin = req.headers.get("origin");
  if (!origin || origin === "null") return true;
  try {
    return new URL(origin).host.toLowerCase() === host;
  } catch {
    return false;
  }
}

export function cinemaRoutes(allowed: Set<string> | null) {
  return {
    "/cinema/:copy": {
      GET: (req: BunRequest<"/cinema/:copy">) => {
        const copy = getCopy(req.params.copy);
        if (!copy) return html("<h1>This booking session has ended.</h1>", 404);
        return html(renderPage(copy.id, copy.site));
      },
      POST: async (req: BunRequest<"/cinema/:copy">) => {
        const copy = getCopy(req.params.copy);
        if (!copy) return html("<h1>This booking session has ended.</h1>", 404);
        if (!sameSite(req, allowed)) return html("<h1>Forbidden</h1>", 403);
        const form = await req.formData();
        const site = copy.site;
        let key = String(form.get("action") ?? "") as ActionKey | "addon";
        if (key === "addon") key = form.get("addon") ? "addon-on" : "addon-off";
        if (key === "signin" && site.filled && (form.get("email") !== site.task.email || form.get("password") !== site.task.password)) {
          site.notice = "Wrong email or password";
          copy.last = "ok";
        } else if (site.options().some((o) => o.key === key)) {
          site.apply(key);
          copy.last = "ok";
        } else {
          site.notice = key.startsWith("select:")
            ? `Seat ${key.slice(7)} was just taken. Please pick another seat`
            : "That option is no longer available";
          copy.last = "late";
        }
        return new Response(null, { status: 303, headers: { Location: `/cinema/${copy.id}` } });
      },
    },
  };
}
