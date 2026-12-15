"use strict";
// Replay views. Reads one recorded-evaluation JSON payload from the URL in <body data-replay-src>.
// Nothing in this file can start a run or change memory. The static public build ships only this file.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => Number(n || 0).toLocaleString("en-GB");
const COND = { off: "Memory off", full: "Full context", notes: "Curated notes", native: "Claude Code auto memory", adaptive: "Adaptive memory" };
const ORDER = ["off", "full", "notes", "native", "adaptive"];
const STATIC = document.body.dataset.mode === "static";
let R = null; // replay payload

/* ---------- tabs ---------- */
function currentTab() {
  const tab = (location.hash || "#overview").slice(1);
  return document.querySelector(`.tabs a[data-tab="${CSS.escape(tab)}"]`) ? tab : "overview";
}
function show(fromNavigation) {
  const tab = currentTab();
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== tab));
  document.querySelectorAll(".tabs a").forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const live = tab === "live";
  const when = R?.meta?.date ? ` · ${esc(R.meta.date)}` : "";
  $("#mode-pill").innerHTML = live
    ? `<span class="dot live"></span>Live<span class="mode-detail"> · Claude Code on this machine</span>`
    : `<span class="dot"></span>Replay<span class="mode-detail"> · recorded run ${esc(R?.tag || "")}${when}</span>`;
  if (fromNavigation) {
    // A tab is a page: start it at the top (the browser would otherwise keep, or jump to, an old offset)
    window.scrollTo({ top: 0, behavior: "instant" });
    const h = $(`#${tab} h1, #${tab} h2`);
    if (h) { h.setAttribute("tabindex", "-1"); h.focus({ preventScroll: true }); }
  }
  document.dispatchEvent(new CustomEvent("aw:tab", { detail: tab }));
}
window.addEventListener("hashchange", () => show(true));

/* ---------- helpers ---------- */
const totalIn = (t) => (t?.input || 0) + (t?.cache_creation || 0) + (t?.cache_read || 0);
const runById = (id) => R.runs.find((r) => r.id === id);
const lessonById = (id) => R.lessons.find((l) => l.id === id);
const statusLabel = { active: "Active", needs_review: "Needs review", rejected: "Rejected", superseded: "Superseded" };
const originLabel = { user_feedback: "user feedback", user_feedback_unverified: "claimed user feedback, not verified", agent_verified: "agent, verified", agent_unverified: "agent, unverified" };
const ansText = (a) => (a == null ? "no answer" : typeof a === "object" ? JSON.stringify(a) : String(a));
const runLink = (id, label) => `<button type="button" class="linkish" data-run="${esc(id)}">${esc(label)}</button>`;

function firstAnswer(run) {
  // The first tool call that writes answer.json, whether via Write, a heredoc or a Python one-liner
  const w = (run.transcript || []).find((it) => it.kind === "tool" && /answer\.json/.test(it.text) && /["']answer["']\s*:/.test(it.text));
  const m = w && w.text.match(/["']answer["']\s*:\s*([^,}\n]+)/);
  return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
}

// Who sent a user-role turn. Runs recorded after the provenance check carry `source`; pilot1 runs predate
// it, so there the first user turn is the harness's task prompt and later ones are the scripted feedback.
function turnLabel(it, i, firstUser) {
  if (it.source === "task_prompt") return "task prompt · sent by the harness";
  if (it.source === "user_feedback") return "user feedback";
  return i === firstUser ? "task prompt · sent by the harness" : "user feedback · scripted";
}

let lastOpener = null;
function openTranscript(runId, opener) {
  const r = runById(runId);
  if (!r) return;
  lastOpener = opener || document.activeElement;
  const task = R.tasks[r.task_id] || {};
  const firstUser = (r.transcript || []).findIndex((it) => it.role === "user");
  $("#tr-title").textContent = `${r.task_id} · ${COND[r.condition] || r.condition} · ${r.correct ? "correct" : "incorrect"}`;
  const items = (r.transcript || []).map((it, i) => {
    const who = it.kind === "tool" ? `tool call · ${it.tool}` : it.kind === "result" ? "tool result" : it.role === "user" ? turnLabel(it, i, firstUser) : "assistant";
    const cls = it.kind === "text" ? it.role : it.kind;
    return `<div class="tr ${esc(cls)}"><span class="who">${esc(who)}</span>${esc(it.text)}</div>`;
  });
  const head = `<p class="tr-note small">Recorded transcript, condensed: each tool result is cut to 400 characters and file contents the agent wrote to 600; the local home path and account name are replaced. It is not the raw session.</p>
    <p class="muted small">Expected: ${esc(ansText(task.expected?.value))} · Agent answered: ${esc(ansText(r.answer?.answer))} · ${fmt(totalIn(r.tokens))} input tokens · ${(r.duration_ms / 1000).toFixed(0)} s</p>`;
  $("#tr-body").innerHTML = head + items.join("");
  const d = $("#transcript");
  d.showModal();
  d.scrollTop = 0;
  $("#tr-close").focus();
}
function closeTranscript() {
  $("#transcript").close();
}
$("#tr-close").addEventListener("click", closeTranscript);
$("#transcript").addEventListener("click", (e) => { if (e.target === e.currentTarget) closeTranscript(); }); // backdrop
$("#transcript").addEventListener("close", () => { if (lastOpener?.isConnected) lastOpener.focus({ preventScroll: true }); });

// First sentence of the rule, so a card reads at a glance; the full text stays in the details
function shortRule(rule) {
  const m = String(rule || "").match(/^.+?[.;](\s|$)/);
  return (m ? m[0] : String(rule || "")).trim();
}

function lessonCard(l, opts = {}) {
  const src = (l.sources || [])[0] || {};
  const run = R.runs && runById(src.run_id);
  const srcLink = run ? runLink(run.id, `source: ${run.task_id} transcript`) : `<span>source: ${esc(src.run_id || "")}</span>`;
  const review = opts.review && l.status === "needs_review"
    ? `<div class="review"><button class="btn small" data-approve="${esc(l.id)}">Approve</button><button class="btn small" data-reject="${esc(l.id)}">Reject</button></div>` : "";
  return `<article class="lesson">
    <div class="lesson-head"><span class="tag">${esc(l.id)}</span><span class="status"><span class="dot ${esc(l.status)}"></span>${statusLabel[l.status] || esc(l.status)}</span></div>
    <h3>${esc(l.title)}</h3>
    <p class="rule-short">${esc(shortRule(l.rule))}</p>
    <details class="more"><summary>Evidence, conditions and status</summary>
      <dl><dt>Full rule</dt><dd>${esc(l.rule)}</dd><dt>Applies when</dt><dd>${esc(l.applies_when)}</dd><dt>Not when</dt><dd>${esc(l.not_when)}</dd>
      <dt>Evidence</dt><dd><div class="quote">${esc(src.evidence)}</div></dd><dt>Why this status</dt><dd>${esc(l.status_reason)}</dd></dl>
      <div class="meta">${srcLink}<span>origin: ${esc(originLabel[src.origin] || (src.origin || "").replace(/_/g, " "))}</span>${l.sources?.length > 1 ? `<span>${l.sources.length} sources</span>` : ""}<span>selected ${l.selected_count} · left out ${l.excluded_count}</span></div>
    </details>
    ${review}</article>`;
}

/* ---------- overview ---------- */
function renderChain() {
  const l = lessonById("L-001") || R.lessons.find((x) => x.status === "active");
  if (!l) return;
  const src = l.sources[0];
  const lr = runById(src.run_id);
  const tests = R.runs.filter((r) => r.kind === "test" && r.condition === "adaptive");
  const used = tests.find((r) => r.selections.some((s) => s.lesson_id === l.id && s.selected));
  const left = tests.find((r) => r.selections.some((s) => s.lesson_id === l.id && !s.selected));
  const leftReason = left?.selections.find((s) => s.lesson_id === l.id)?.reason;
  const fa = lr ? firstAnswer(lr) : null;
  $("#chain-caption").textContent = `Lesson ${l.id}, traced from the task that taught it to the tasks that used it or left it out`;
  $("#chain").innerHTML = `
    <div class="link"><span class="k">Learning task ${esc(lr?.task_id)}</span><span class="t">${esc(R.tasks[lr?.task_id]?.prompt)}</span>
      <span class="verdict fail">First answer ${esc(ansText(fa))} · wrong</span>${lr ? runLink(lr.id, "Read transcript") : ""}</div>
    <div class="link"><span class="k">User correction (scripted)</span><div class="quote">${esc(src.evidence)}</div>
      <span class="verdict pass">Corrected answer ${esc(ansText(lr?.answer?.answer))} · right</span></div>
    <div class="link focus"><span class="k">Extracted lesson <span class="tag">${esc(l.id)}</span></span><span class="t">${esc(l.title)}</span>
      <span class="small"><span class="muted">Not when:</span> ${esc(l.not_when)}</span></div>
    <div class="link"><span class="k">Later, without being told again</span>
      ${used ? `<span class="small">${esc(used.task_id)}: ${esc(R.tasks[used.task_id]?.prompt)}</span><span class="verdict ${used.correct ? "pass" : "fail"}">Selected · answer ${esc(ansText(used.answer?.answer))} · ${used.correct ? "right" : "wrong"}</span>` : ""}
      ${left ? `<span class="small">${esc(left.task_id)}: left out, “${esc(leftReason)}”</span>` : ""}</div>`;
}

function renderHeadline() {
  const t = R.summary.test || {};
  const matrix = R.summary.matrix || {};
  const lflTasks = ["T1", "T5"].filter((tid) => matrix[tid]);
  const lflLabel = {
    adaptive: "Adaptive memory",
    full: "Full context",
    notes: "Curated notes (upper-bound control)",
    off: "Memory off",
    native: "Claude Code auto memory (headless, 1 config)",
  };
  const lflRank = { adaptive: 0, full: 1, notes: 2, native: 3, off: 4 };
  const lflRows = ORDER.filter((c) => t[c]).map((c) => {
    const runs = lflTasks.flatMap((tid) => matrix[tid]?.[c] || []);
    return { c, correct: runs.filter((x) => x.correct).length, runs: runs.length };
  }).sort((a, b) => b.correct - a.correct || lflRank[a.c] - lflRank[b.c]);

  $("#headline").innerHTML = lflRows.map((d) => `<li class="${d.c === "adaptive" ? "lead" : d.c === "full" ? "matched" : ""}">
      <span class="bar-label">${esc(lflLabel[d.c] || COND[d.c])}</span><span class="bar-fig">${d.correct}/${d.runs}</span>
      <span class="bar" aria-hidden="true"><span style="width:${d.runs ? (100 * d.correct / d.runs).toFixed(1) : 0}%"></span></span></li>`).join("");

  const lflCount = lflTasks.length;
  const reps = R.meta?.reps || 2;
  $("#result-scope").textContent = `Shared revenue rule given identically to every track · ${lflCount} questions × ${reps} runs · no hints`;

  const allRows = ORDER.filter((c) => t[c]).map((c) => ({ c, ...t[c] }))
    .sort((a, b) => b.correct - a.correct || lflRank[a.c] - lflRank[b.c]);
  const allEl = $("#headline-all");
  if (allEl) {
    allEl.innerHTML = allRows.map((d) => {
      const star = d.c === "adaptive" ? "*" : "";
      return `<li><span class="pa-label">${esc(COND[d.c])}</span><span class="pa-fig">${d.correct}/${d.runs}${star}</span></li>`;
    }).join("");
  }

  const a = t.adaptive, o = t.off;
  if (a && o) {
    const tok = Math.round(100 * ((a.mean_input_tokens + a.mean_overhead_input_tokens) / o.mean_input_tokens - 1));
    const sec = (a.mean_seconds + a.mean_overhead_seconds - o.mean_seconds).toFixed(0);
    $("#result-cost").textContent = `Dataset: UCI Online Retail (541,909 retail line items across 25,900 invoices). Same model and tools in every condition; adaptive selection added ${tok}% input tokens and ${sec} s/task vs memory off.`;
  }
  $("#result-caveat").innerHTML = `*Not a headline ranking: only the adaptive track missed L4 and received the complete-months correction needed for T4, and curated notes hold all four rules. <a href="#evaluation">Read full matrix &amp; limits</a>`;
  $("#replay-note").textContent = STATIC
    ? "Recorded replay from a small pre-registered pilot (4 learning tasks, 6 held-out questions × 2 runs)."
    : "Overview, Memory and Evaluation replay recorded runs. Only the Live run tab runs a model, on this machine.";
}

/* ---------- memory ---------- */
function renderMemory() {
  $("#lessons").innerHTML = R.lessons.map((l) => lessonCard(l)).join("");
  $("#provenance-note").textContent = "Lessons marked “user feedback” must quote a turn the workflow recorded as user feedback, not the task prompt, injected lessons, assistant text or tool output. That structural check was added after this pilot. A read-only audit of the recording found the quotes of both user-feedback lessons (L-001, L-007) inside the scripted feedback turns.";
  const rows = R.runs.filter((r) => r.kind === "learning");
  const tracks = ["off", "native", "adaptive"];
  const tids = [...new Set(rows.map((r) => r.task_id))].sort();
  const trackName = { off: "No memory", native: "Claude Code auto memory", adaptive: "Adaptive memory" };
  $("#learning").innerHTML = `<table><thead><tr><th scope="col">Task</th>${tracks.map((t) => `<th scope="col">${trackName[t]}</th>`).join("")}</tr></thead><tbody>${tids.map((tid) => `
    <tr><th scope="row"><span class="tag">${esc(tid)}</span><div class="probe">${esc(R.tasks[tid]?.prompt)}</div></th>${tracks.map((t) => {
      const r = rows.find((x) => x.task_id === tid && x.condition === t);
      if (!r) return "<td></td>";
      const txt = r.first_try_correct ? "right first try" : r.correct ? `right after ${r.corrections} correction${r.corrections > 1 ? "s" : ""}` : "wrong";
      return `<td><button type="button" class="cell" data-run="${esc(r.id)}"><span class="mk ${r.first_try_correct ? "p" : "f"}"></span>${txt}</button></td>`;
    }).join("")}</tr>`).join("")}</tbody></table>`;
  const files = Object.entries(R.native_memory || {});
  const v = R.meta?.claude_code_version ? `Claude Code ${esc(R.meta.claude_code_version.replace(/\s*\(Claude Code\)/, ""))}` : "Claude Code";
  $("#native").innerHTML = files.length
    ? files.map(([n, c]) => `<div class="mono">${esc(n)}</div><pre>${esc(c)}</pre>`).join("")
    : `<p><b>Nothing.</b> In this pilot (headless runs, ${v}, model ${esc(R.meta?.model_alias || "")}) the auto memory wrote no file during the four learning tasks, including the one user correction its track received. Its test results equal memory off. This is what was observed in one pilot, not a statement about how the product behaves in general.</p>`;
}

/* ---------- evaluation ---------- */
function renderEval() {
  const t = R.summary.test || {};
  const m = R.meta || {};
  $("#eval-caption").textContent = `Model ${m.model_id || R.summary.model} for every condition · ${m.reps || ""} runs per question · tokens as reported by Claude Code`;
  $("#read-first").innerHTML = `<h3>How to read these numbers</h3>
    <ul>
      <li><b>Unequal information.</b> Feedback was sent only after a wrong answer. In learning task L4 the adaptive track answered wrong and was told to use complete months only; the plain and auto-memory tracks answered right and were never told. Full context is built from the plain track, so its history never contains that rule. The T4 gap (adaptive 2/2, full context and auto memory 0/2) reflects this, not a better retrieval or memory design.</li>
      <li><b>The like-for-like signal is the revenue rule.</b> All three tracks received the same revenue correction in L1. On T1 and T5, which need it: adaptive 4/4, full context 4/4, auto memory 0/4, memory off 0/4.</li>
      <li><b>Curated notes are not an independent human.</b> The author copied the scripted feedback messages, all four of them, including two that no learning track was ever sent. They are an upper-bound control.</li>
    </ul>`;
  $("#eval-table").innerHTML = `<table><thead><tr><th scope="col">Condition</th><th scope="col" class="num">Correct</th><th scope="col" class="num">Would need a correction</th><th scope="col" class="num">Input tokens / task</th><th scope="col" class="num">Output tokens / task</th><th scope="col" class="num">Time / task</th><th scope="col" class="num">Memory overhead / task</th></tr></thead><tbody>${ORDER.filter((c) => t[c]).map((c) => {
    const d = t[c];
    return `<tr class="${c === "adaptive" ? "lead" : ""}"><th scope="row">${esc(COND[c])}</th><td class="num">${d.correct}/${d.runs}</td><td class="num">${d.corrections_needed}</td><td class="num">${fmt(d.mean_input_tokens)}</td><td class="num">${fmt(d.mean_output_tokens)}</td><td class="num">${d.mean_seconds.toFixed(1)} s</td><td class="num">${d.mean_overhead_input_tokens ? fmt(d.mean_overhead_input_tokens) + " tok · " + d.mean_overhead_seconds.toFixed(1) + " s" : "none"}</td></tr>`;
  }).join("")}</tbody></table>`;
  const conds = ORDER.filter((c) => t[c]);
  const tids = Object.keys(R.summary.matrix || {}).sort();
  $("#matrix").innerHTML = `<table class="matrix"><thead><tr><th scope="col">Question</th>${conds.map((c) => `<th scope="col">${esc(COND[c])}</th>`).join("")}</tr></thead><tbody>${tids.map((tid) => `
    <tr><th scope="row"><span class="tag">${esc(tid)}</span><div class="q-text">${esc(R.tasks[tid]?.prompt)}</div><div class="probe">${esc(R.tasks[tid]?.probes)}</div><div class="probe mono">expected ${esc(ansText(R.tasks[tid]?.expected?.value))}</div></th>${conds.map((c) => `<td><div class="cells">${(R.summary.matrix[tid][c] || []).map((x) =>
      `<button type="button" class="cell" data-run="${esc(x.run)}" title="${esc(ansText(x.answer))}" aria-label="${esc(`${tid}, ${COND[c]}: ${x.correct ? "right" : "wrong, answered " + ansText(x.answer)}. Open transcript`)}"><span class="mk ${x.correct ? "p" : "f"}"></span>${x.correct ? "right" : esc(ansText(x.answer)).slice(0, 18)}</button>`).join("")}</div></td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const ad = R.runs.filter((r) => r.kind === "test" && r.condition === "adaptive" && r.id.endsWith("-r1"));
  $("#selections").innerHTML = ad.map((r) => {
    const sel = r.selections.filter((s) => s.selected), out = r.selections.filter((s) => !s.selected);
    const tags = (xs) => xs.map((s) => `<span class="tag">${esc(s.lesson_id)}</span>`).join(" ") || `<span class="muted">none</span>`;
    return `<div class="sel"><div class="row"><span class="tag">${esc(r.task_id)}</span><span class="verdict ${r.correct ? "pass" : "fail"}">${r.correct ? "right" : "wrong"}</span><span class="spacer"></span><button type="button" class="cell" data-run="${esc(r.id)}">transcript</button></div>
      <div class="q">${esc(R.tasks[r.task_id]?.prompt)}</div>
      <div class="sel-line"><span class="sel-k">Used</span><span class="sel-tags">${tags(sel)}</span></div>
      <div class="sel-line out"><span class="sel-k">Left out</span><span class="sel-tags">${tags(out)}</span></div>
      <details class="more"><summary>Reasons</summary><ul>${sel.map((s) => `<li><span class="tag">${esc(s.lesson_id)}</span><span>${esc(s.reason)}</span></li>`).join("")}
      ${out.map((s) => `<li class="out"><span class="tag">${esc(s.lesson_id)}</span><span>${esc(s.reason)}</span></li>`).join("")}</ul></details></div>`;
  }).join("");
  const runs = R.summary.test?.adaptive?.runs || 0;
  $("#limits").innerHTML = `
    <ul class="limits-short">
      <li>Tasks, user feedback and expected answers were committed before any run</li>
      <li>Small pilot: ${runs} runs per condition, one dataset, one model. No general performance or cost claim</li>
      <li>Conditions did not receive equal information (see above). The headline numbers are not a ranking of memory designs</li>
      <li>Isolation is partial, not a sandbox. The leakage scan of every transcript found 0 hits in this run</li>
    </ul>
    <details class="more"><summary>Full method and limits</summary>
    <p><b>What was fixed in advance.</b> Four learning tasks with scripted user feedback and six held-out test questions with reference SQL and expected answers were committed before any evaluation run. The answer key is recomputed from the SQL by a script.</p>
    <p><b>Isolation, partial.</b> Each run starts in an empty folder outside the repository, holding only the database and the public data dictionary. Claude Code permission rules deny its file tools and simple Bash reads on the repository, but the agent has Bash as the local user, so a script it writes could still read other files. This is not a sandbox. Every transcript was therefore scanned for references to the repository and the answer key: 0 hits in this run, and tool calls touched only the run folder, the shared read-only database and the agent's own scratch scripts. Memory is frozen during the test phase: native memory is restored from its post-learning snapshot before each run and the adaptive store is not written.</p>
    <p><b>Conditions.</b> Memory off: no prior context. Full context: the four plain-track learning transcripts pasted in, with each tool result cut to 400 characters and file contents the agent wrote cut to 600; that track received only the revenue correction. Curated notes: the four scripted feedback messages, copied by the author, an upper-bound control. Claude Code auto memory: the built-in memory after the same learning tasks; that track also received only the revenue correction. Adaptive memory: lessons selected per task by this system; its track received the revenue and the complete-months corrections.</p>
    <ul>
      <li>This is a small pilot: ${runs} runs per condition, one dataset, one model. It shows the mechanism and its failure modes, not general performance or cost savings.</li>
      <li>The test questions were written by the author to need conventions that the learning tasks expose, plus one exception probe and one control. A memory that helps here may not help elsewhere.</li>
      <li>“Would need a correction” is the number of test runs that ended wrong. At test time no correction was given; it is not a count of corrections that happened.</li>
      <li>Transcripts are the condensed recordings the system stores (tool results cut to 400 characters), not raw sessions.</li>
      <li>The structural user-feedback provenance check was added after this pilot and was not applied while it ran.</li>
      <li>Token counts include cached prompt tokens as Claude Code reports them. Runs used an existing subscription, so the list-price cost Claude Code prints was not charged.</li>
      <li>Lesson selection and extraction use the same model through extra calls; their tokens and time are reported separately as overhead.</li>
    </ul></details>`;
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("[data-run]");
  if (a) { e.preventDefault(); openTranscript(a.dataset.run, a); }
});

/* ---------- boot ---------- */
(async function boot() {
  try {
    const r = await fetch(document.body.dataset.replaySrc);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    R = await r.json();
  } catch (e) {
    $("#main").insertAdjacentHTML("afterbegin", `<p class="load-error">The recorded data could not be loaded (${esc(e.message)}). Serve this folder over HTTP rather than opening the file directly.</p>`);
    return;
  }
  renderChain(); renderHeadline(); renderMemory(); renderEval();
  show(false);
})();
