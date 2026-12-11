import type { BunRequest } from "bun";
import booking from "../booking.html";
import index from "../index.html";
import { createBookingRun, getBookingRun, validateBookingRequest } from "./booking/run";
import { bookingSources } from "./booking/sources";
import { cinemaRoutes } from "./cinema/routes";
import { config } from "./config";
import { allowedHosts, protect } from "./guard";
import { modelRoutes } from "./routes/models";
import { createRun, getRun, isRunId, listRuns, logPath, validateConfig } from "./runs";
import { health, listSources, models, refreshHealth } from "./sources";

// One Bun process serves the React app (bundled from index.html, hot reloaded
// in development) and the arena API.
//
//   GET  /booking               the Grab the Seat console
//   /cinema/:copy               Bench Cinemas, the booking site the models use (one copy per model per task)
//   POST /api/booking/runs      start a Grab the Seat run with real browser tabs   body: { sources, mode, seed, tasks }
//   GET  /api/booking/sources   booking mocks and configured models, with availability
//   GET  /api/booking/runs/:id/events             the run as it happens (server-sent events)
//   GET  /api/booking/runs/:id/frames             each model's browser tab, live (server-sent events)
//   POST /api/booking/runs/:id/stop
//   GET  /api/sources           decision sources and whether each is usable
//   /api/models, /api/lineup    configured models and the live line-up (server/routes/models.ts)
//   POST /api/runs              start a live run        body: RunConfig
//   GET  /api/runs              saved run logs, newest first
//   GET  /api/runs/:id/events   server-sent events for a run (catches up first)
//   GET  /api/runs/:id/log      the run as JSONL, for replay
//   POST /api/runs/:id/stop     stop a run

const hosts = allowedHosts(config.host, config.allowedHosts);
// Where the browser tabs find the cinema site: this server, seen from this machine.
const selfUrl = `http://${["0.0.0.0", "::", ""].includes(config.host) ? "127.0.0.1" : config.host}:${config.port}`;

const server = Bun.serve({
  port: config.port,
  hostname: config.host,
  // Event streams stay open for minutes; the clock heartbeat keeps them busy.
  idleTimeout: 255,
  development: !config.production && { hmr: true, console: true },
  // Model settings and run configs are small; nothing legitimate comes near this.
  maxRequestBodySize: 1024 * 1024,

  // Every /api/ route checks the Host and, for changes, Origin and Content-Type first (server/guard.ts).
  routes: protect(
    {
      "/": index,
      "/booking": booking,
      ...cinemaRoutes(hosts),

      "/api/booking/sources": async () => {
        await refreshHealth();
        return Response.json(bookingSources());
      },

      "/api/booking/runs": {
        POST: async (req: Request) => {
          try {
            await refreshHealth(); // a self-hosted model that went away can't start a run
            const run = await createBookingRun(validateBookingRequest(await req.json()), selfUrl);
            return Response.json({ id: run.id }, { status: 201 });
          } catch (err) {
            return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
          }
        },
      },
      "/api/booking/runs/:id/events": (req: BunRequest<"/api/booking/runs/:id/events">) => {
        const run = getBookingRun(req.params.id);
        return run ? run.stream() : Response.json({ error: "No run with that id" }, { status: 404 });
      },
      "/api/booking/runs/:id/frames": (req: BunRequest<"/api/booking/runs/:id/frames">) => {
        const run = getBookingRun(req.params.id);
        return run ? run.frameStream() : Response.json({ error: "No run with that id" }, { status: 404 });
      },
      "/api/booking/runs/:id/stop": {
        POST: (req: BunRequest<"/api/booking/runs/:id/stop">) => {
          const run = getBookingRun(req.params.id);
          if (!run) return Response.json({ error: "No run with that id" }, { status: 404 });
          run.stop();
          return Response.json({ ok: true });
        },
      },

      "/api/health": () => Response.json({ ok: true }),

      "/api/sources": async () => {
        await refreshHealth();
        return Response.json(listSources());
      },

      ...modelRoutes(models, undefined, {
        refresh: refreshHealth,
        apply: (info) => health.apply(info),
        problem: (id) => health.problem(id),
      }),

      "/api/runs": {
        GET: () => Response.json(listRuns()),
        POST: async (req: Request) => {
          try {
            await refreshHealth(); // a self-hosted model that went away can't start a run
            const run = createRun(validateConfig(await req.json()));
            return Response.json({ id: run.id, config: run.config }, { status: 201 });
          } catch (err) {
            return Response.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
          }
        },
      },

      "/api/runs/:id/events": (req: BunRequest<"/api/runs/:id/events">) => {
        const run = getRun(req.params.id);
        if (!run) return Response.json({ error: "No live run with that id" }, { status: 404 });
        const header = req.headers.get("Last-Event-ID");
        const last = header === null ? NaN : Number(header);
        return run.stream(Number.isInteger(last) && last >= 0 ? last + 1 : 0);
      },

      "/api/runs/:id/log": async (req: BunRequest<"/api/runs/:id/log">) => {
        const { id } = req.params;
        if (!isRunId(id)) return Response.json({ error: "Bad run id" }, { status: 400 });
        const file = Bun.file(logPath(id));
        if (!(await file.exists())) return Response.json({ error: "No saved run with that id" }, { status: 404 });
        return new Response(file, { headers: { "Content-Type": "application/x-ndjson" } });
      },

      "/api/runs/:id/stop": {
        POST: (req: BunRequest<"/api/runs/:id/stop">) => {
          const run = getRun(req.params.id);
          if (!run) return Response.json({ error: "No live run with that id" }, { status: 404 });
          run.stop();
          return Response.json({ ok: true });
        },
      },
    },
    hosts,
  ),

  fetch() {
    return Response.json({ error: "Not found" }, { status: 404 });
  },
});

await refreshHealth();
const live = listSources().filter((s) => s.live);
console.log(`Deadline Tetris on ${server.url}`);
console.log(`  Line-up  ${models.lineup().join(", ")}`);
for (const s of live) console.log(`  ${s.label.padEnd(18)} ${s.available ? "ready" : `off (${s.reason})`}`);
