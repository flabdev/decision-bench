// Records a Grab the Seat run in the /booking console to a video, for the README.
// Start `bun dev` first, with the models you want available.
//
//   bun scripts/record-booking.ts [--out docs/media/grab-the-seat] [--tasks short|full] [--mode live|paused] [--seed 1] [models…]
//
// Models are given by their label as the console lists them, in tile order. Writes <out>.webm,
// and <out>.mp4 when ffmpeg is installed. The run itself is a normal server run, logged under runs/.

import { mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const [value] = args.splice(i, 2).slice(1);
  return value;
};
const out = flag("out", "docs/media/grab-the-seat");
const tasks = flag("tasks", "short");
const mode = flag("mode", "live");
const seed = flag("seed", "1");
const url = flag("url", "http://localhost:5317/booking");
const models = args.length ? args : ["Jev", "Cloudflare Clef", "GPT-6.1 Sol", "Claude Opus 5.5", "Claude Haiku 5.5", "Oracle", "Keyword bot"];

const videoDir = join(dirname(out), ".video-tmp");
mkdirSync(videoDir, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1920, height: 1080 },
  recordVideo: { dir: videoDir, size: { width: 1920, height: 1080 } },
});
const page = await context.newPage();
try {
  await page.goto(url);
  // Wait for the server's model list, then pick exactly the requested line-up, in order.
  await page.getByText(models[0], { exact: true }).first().waitFor({ state: "attached", timeout: 15_000 });
  const picker = page.locator("details.bk-picker");
  await picker.locator("summary").click();
  // Unticking reorders nothing but changes what `:checked` matches, so take the first one each time.
  const ticked = picker.locator("input[type=checkbox]:checked");
  while ((await ticked.count()) > 0) await ticked.first().uncheck();
  for (const label of models) {
    const item = picker.locator("label.bk-picker-item", { has: page.getByText(label, { exact: true }) });
    const box = item.locator("input[type=checkbox]");
    if (await box.isDisabled()) throw new Error(`${label} is not available: ${await item.locator("em").innerText().catch(() => "")}`);
    await box.check();
  }
  await picker.locator("summary").click();

  await page.getByRole("group", { name: "Engine" }).getByRole("button", { name: "Real browser" }).click();
  await page.getByRole("group", { name: "Mode" }).getByRole("button", { name: mode === "paused" ? "Paused" : "Live" }).click();
  await page.getByRole("group", { name: "Length" }).getByRole("button", { name: tasks === "full" ? "Full" : "Short" }).click();
  await page.locator(".bk-field input").fill(seed);
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  console.log(`Started: ${models.length} models, ${mode}, ${tasks}, seed ${seed}`);

  // The run ends with "Run again"; a full live run of twelve tasks takes up to about half an hour.
  await page.getByRole("button", { name: "Run again" }).waitFor({ timeout: 45 * 60_000 });
  console.log("Run finished; holding on the results");
  await page.waitForTimeout(10_000);
} finally {
  const video = page.video();
  await context.close();
  await browser.close();
  if (video) {
    const webm = `${out}.webm`;
    renameSync(await video.path(), webm);
    console.log(`Wrote ${webm}`);
    if (Bun.which("ffmpeg")) {
      const mp4 = `${out}.mp4`;
      const ff = Bun.spawnSync(["ffmpeg", "-y", "-loglevel", "error", "-i", webm, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", "-movflags", "+faststart", mp4]);
      console.log(ff.exitCode === 0 ? `Wrote ${mp4}` : `ffmpeg failed: ${ff.stderr.toString().slice(0, 200)}`);
    }
  }
  rmSync(videoDir, { recursive: true, force: true });
}
