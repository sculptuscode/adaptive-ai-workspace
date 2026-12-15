// Records the replay demo video from the static public replay. No model is called: the page it records
// is the static build (scripts/build_replay.py), which has no live mode and no backend.
//
//   python3 scripts/build_replay.py && python3 -m http.server -d replay 8000 &
//   npm i playwright-core
//   node scripts/record_video.mjs http://127.0.0.1:8000/ video/adaptive-workspace-replay.mp4
//
// Needs a local Chrome (CHROME env var, default /usr/bin/google-chrome) and ffmpeg. Frames are captured
// one by one on a fixed timeline (1920x1080) and joined with ffmpeg, so timing does not depend on speed.
import { chromium } from "playwright-core";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = process.argv[2] || "http://127.0.0.1:8000/";
const outFile = process.argv[3] || "video/adaptive-workspace-replay.mp4";
const FPS = 30;
const frames = mkdtempSync(join(tmpdir(), "aw-frames-"));
const list = []; // [file, seconds]
let n = 0, total = 0;

const browser = await chromium.launch({ executablePath: process.env.CHROME || "/usr/bin/google-chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5, colorScheme: "light", reducedMotion: "reduce" });
const page = await ctx.newPage();
const failures = [];
page.on("request", (r) => { if (/\/api\//.test(r.url()) || r.method() !== "GET") failures.push(r.method() + " " + r.url()); });

async function frame(seconds) {
  const f = join(frames, `f${String(n++).padStart(5, "0")}.png`);
  await page.screenshot({ path: f });
  list.push([f, seconds]);
  total += seconds;
}
const hold = (s) => frame(s);
async function animate(seconds, step) {
  const k = Math.max(2, Math.round(seconds * FPS));
  for (let i = 1; i <= k; i++) { await step(i / k); await frame(1 / FPS); }
}
const ease = (t) => 1 - Math.pow(1 - t, 3);

// Overlays: captions and cards live in a manual popover so they stay above an open modal dialog.
await page.addInitScript(() => {
  window.__ov = () => {
    let el = document.getElementById("vcap");
    if (!el) {
      const st = document.createElement("style");
      st.textContent = `#vcap{position:fixed;inset:auto 0 26px 0;margin:0 auto;width:fit-content;max-width:1000px;border:0;padding:13px 22px;border-radius:10px;background:rgba(17,17,17,.9);color:#f5f5f5;font:500 21px/30px 'IBM Plex Sans',system-ui,sans-serif;text-align:center;overflow:visible}
        #vcap.card{inset:0;width:100%;max-width:none;height:100%;border-radius:0;background:#fafafa;color:#171717;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:0 120px}
        #vcap.card h1{font:500 46px/1.15 'IBM Plex Sans',system-ui,sans-serif;letter-spacing:-.02em;margin:0}
        #vcap.card p{font:400 22px/32px 'IBM Plex Sans',system-ui,sans-serif;color:#525252;margin:0;max-width:820px}
        #vcap.card .tag{font:500 15px/20px 'IBM Plex Mono',monospace;color:#0b5f58;border:1px solid rgba(15,118,110,.35);background:rgba(15,118,110,.08);padding:6px 12px;border-radius:999px}
        .vspot{outline:3px solid #0f766e !important;outline-offset:4px;border-radius:12px}`;
      document.head.appendChild(st);
      el = document.createElement("div");
      el.id = "vcap";
      el.setAttribute("popover", "manual");
      document.body.appendChild(el);
    }
    return el;
  };
});
async function caption(text) {
  await page.evaluate((t) => {
    const el = window.__ov();
    el.className = ""; el.textContent = t;
    if (el.matches(":popover-open")) el.hidePopover();
    if (t) el.showPopover();
  }, text);
}
async function card(html) {
  await page.evaluate((h) => {
    const el = window.__ov();
    el.className = "card"; el.innerHTML = h;
    if (el.matches(":popover-open")) el.hidePopover();
    el.showPopover();
  }, html);
}
async function spot(sel) {
  await page.evaluate((s) => {
    document.querySelectorAll(".vspot").forEach((e) => e.classList.remove("vspot"));
    if (s) document.querySelector(s)?.classList.add("vspot");
  }, sel);
}
async function scrollTo(sel, offset = 90, seconds = 0.8) {
  const [from, to] = await page.evaluate(([s, o]) => {
    const el = document.querySelector(s);
    const max = document.documentElement.scrollHeight - innerHeight;
    return [scrollY, Math.max(0, Math.min(max, el.getBoundingClientRect().top + scrollY - o))];
  }, [sel, offset]);
  if (Math.abs(to - from) < 4) return;
  await animate(seconds, (t) => page.evaluate((y) => window.scrollTo(0, y), from + (to - from) * ease(t)));
}
async function scrollIn(container, sel, offset = 80, seconds = 0.7) {
  const [from, to] = await page.evaluate(([c, s, o]) => {
    const box = document.querySelector(c), el = box.querySelector(s);
    return [box.scrollTop, el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - o];
  }, [container, sel, offset]);
  await animate(seconds, (t) => page.evaluate(([c, y]) => { document.querySelector(c).scrollTop = y; }, [container, from + (to - from) * ease(t)]));
}
async function tab(name) {
  await page.click(`.tabs a[data-tab="${name}"]`);
  await page.waitForTimeout(150);
  await page.evaluate(() => document.activeElement?.blur());
}

await page.goto(base);
await page.waitForSelector("#headline li");
await page.evaluate(() => document.fonts.ready);

// 0. Title: this is a replay
await card(`<span class="tag">Replay of recorded runs · pilot evaluation · 13 Dec 2026</span><h1>Adaptive AI Workspace</h1><p>An agent memory that learns from finished work. Everything you see is recorded. No model runs in this video.</p>`);
await hold(4);

// 1. The problem
await caption("");
await hold(0.4);
await caption("A user corrects a coding agent. The next session makes the same mistake again.");
await hold(4.5);
await caption("This memory layer turns finished tasks into lessons with evidence, and uses each one only where it fits.");
await hold(5);

// 2. Learning from finished work
await caption("");
await scrollTo("#chain", 150);
await spot("#chain .link:nth-child(1)");
await caption("Learning task L1: the agent counted postage and fees as revenue. Wrong.");
await hold(4.5);
await spot("#chain .link:nth-child(2)");
await caption("The user corrected it once, and the answer became right.");
await hold(4);
await spot("#chain .link:nth-child(3)");
await caption("From that transcript the system extracted lesson L-001: a rule, when it applies, and when it does not.");
await hold(5.5);
await spot(null);
await caption("");
await tab("memory");
await page.click("#lessons .lesson:first-child details summary");
await page.evaluate(() => document.activeElement?.blur());
await scrollTo("#lessons .lesson:first-child", 90, 0.5);
await spot("#lessons .lesson:first-child");
await caption("Every lesson keeps a verbatim evidence quote, here the user's own words. Unverified ones wait for a person.");
await hold(5.5);

// 3. Using it on a new task
await spot(null);
await caption("");
await tab("evaluation");
await scrollTo("#selections", 150, 0.9);
await page.click("#selections .sel:nth-child(1) details summary");
await page.evaluate(() => document.activeElement?.blur());
await spot("#selections .sel:nth-child(1)");
await caption("A new question, with no hints. The selector picks the lessons that fit, revenue included, and records why.");
await hold(5);
await spot(null);
await page.click('#selections .sel:nth-child(1) [data-run="test-adaptive-T1-r1"]');
await page.evaluate(() => document.activeElement?.blur());
await caption("Only the selected lessons go into the prompt. Recorded answer: 48,081.27, right.");
await hold(5);
await page.keyboard.press("Escape");

// 4. Leaving out what does not fit
await caption("");
await page.click("#selections .sel:nth-child(5) details summary");
await page.evaluate(() => document.activeElement?.blur());
await scrollTo("#selections .sel:nth-child(5) li.out:nth-last-child(2)", 330, 0.8);
await spot("#selections .sel:nth-child(5)");
await caption("A company-wide total: the per-customer lesson is left out, with the reason recorded.");
await hold(5.5);
await caption("");
await scrollTo("#selections .sel:nth-child(6)", 150, 0.6);
await spot("#selections .sel:nth-child(6)");
await caption("A control question that needs no lesson: nothing is injected.");
await hold(4);

// 5. Measured results and limits
await spot(null);
await caption("");
await scrollTo("#eval-table", 150, 1.0);
await spot("#eval-table");
await caption("Six held-out questions, two runs each. Adaptive memory 12/12. Claude Code auto memory and memory off 6/12.");
await hold(6);
await scrollTo("#read-first", 110, 0.6);
await spot("#read-first");
await caption("Not a level field: only the adaptive track was told the complete-months rule, so T4 is not evidence of a better design.");
await hold(6.5);
await caption("On the revenue rule every track was told, adaptive and full context both scored 4/4. Curated notes also hit 12/12.");
await hold(6);
await caption("");
await scrollTo("#eval-table", 150, 0.6);
await spot("#eval-table");
await caption("Memory is not free: about 7% more input tokens and 4 s more per task. One small pilot, one dataset, one model.");
await hold(6);

// End
await card(`<span class="tag">Replay · no model was called</span><h1>Adaptive AI Workspace</h1><p>Code, tasks, answer key, recorded transcripts and the technical report are in the repository.</p>`);
await hold(4.5);

await browser.close();
if (failures.length) { console.error("unexpected requests:", failures); process.exit(1); }

// Join frames: concat demuxer with per-frame durations (the last entry is repeated, as ffmpeg requires)
const txt = list.map(([f, s]) => `file '${f}'\nduration ${s.toFixed(4)}`).join("\n") + `\nfile '${list.at(-1)[0]}'\n`;
writeFileSync(join(frames, "list.txt"), txt);
execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(frames, "list.txt"),
  "-vf", `fps=${FPS},format=yuv420p`, "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-tune", "stillimage",
  "-movflags", "+faststart", "-an", "-t", total.toFixed(3), outFile], { stdio: "inherit" });
rmSync(frames, { recursive: true, force: true });
console.log(JSON.stringify({ out: outFile, seconds: Number(total.toFixed(2)), frames: n }));
