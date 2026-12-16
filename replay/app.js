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
// A hash names a tab (#evaluation) or a section inside one (#story, #per-question, #method-limits).
const isTab = (id) => Boolean(document.querySelector(`.tabs a[data-tab="${CSS.escape(id)}"]`));
function currentTarget() {
  let id = "";
  try { id = decodeURIComponent((location.hash || "").slice(1)); } catch { /* malformed hash: fall back to Overview */ }
  if (isTab(id)) return { tab: id, target: null };
  const target = id ? document.getElementById(id) : null;
  const view = target?.closest(".view");
  return view && isTab(view.id) ? { tab: view.id, target } : { tab: "overview", target: null };
}
const currentTab = () => currentTarget().tab;
function focusHeading(scope, scroll) {
  if (!scope) return;
  const h = scope.matches("h1, h2") ? scope : scope.querySelector("h1, h2");
  if (!h) return;
  h.setAttribute("tabindex", "-1");
  h.focus({ preventScroll: !scroll });
}
function show(fromNavigation) {
  const { tab, target } = currentTarget();
  // A transcript belongs to the screen it was opened from; leaving that screen closes it.
  if ($("#transcript")?.open) closeTranscript();
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== tab));
  document.querySelectorAll(".tabs a").forEach((a) => {
    const on = a.dataset.tab === tab;
    a.classList.toggle("on", on);
    if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
  const live = tab === "live";
  const when = R?.meta?.date ? ` · ${esc(R.meta.date)}` : "";
  const pill = $("#mode-pill");
  if (pill) {
    pill.innerHTML = live
      ? `<span class="dot live"></span>Live<span class="mode-detail"> · Claude Code on this machine</span>`
      : `<span class="dot"></span>Replay<span class="mode-detail"> · recorded pilot${when}</span>`;
  }
  if (target) {
    target.scrollIntoView({ block: "start", behavior: "instant" });
    focusHeading(target, false);
  } else if (fromNavigation) {
    // A tab is a page: start it at the top (the browser would otherwise keep, or jump to, an old offset)
    window.scrollTo({ top: 0, behavior: "instant" });
    focusHeading($(`#${tab}`), false);
  }
  document.dispatchEvent(new CustomEvent("aw:tab", { detail: tab }));
}
window.addEventListener("hashchange", () => show(true));
// Skip to content moves focus into the screen already shown, without changing the hash (and so the tab).
$(".skip")?.addEventListener("click", (e) => {
  e.preventDefault();
  focusHeading($(`#${currentTab()}`), true);
});

/* ---------- helpers ---------- */
const totalIn = (t) => (t?.input || 0) + (t?.cache_creation || 0) + (t?.cache_read || 0);
const runById = (id) => (R?.runs || []).find((r) => r.id === id);
const lessonById = (id) => (R?.lessons || []).find((l) => l.id === id);
const statusLabel = { active: "Active", needs_review: "Needs review", rejected: "Rejected", superseded: "Superseded" };
const originLabel = { user_feedback: "user feedback", user_feedback_unverified: "claimed user feedback, not verified", agent_verified: "agent, verified", agent_unverified: "agent, unverified" };
const ansText = (a) => (a == null ? "no answer" : typeof a === "object" ? JSON.stringify(a) : String(a));
// Readable numeric grouping for display without altering recorded source values.
function fmtAnswer(a) {
  if (a == null) return "no answer";
  if (typeof a === "object") return JSON.stringify(a);
  const raw = String(a).trim();
  if (/^-?\d{4,}(?:\.\d+)?$/.test(raw)) {
    const [intPart, decPart] = raw.split(".");
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return decPart !== undefined ? `${grouped}.${decPart}` : grouped;
  }
  return raw;
}
const runLink = (id, label) => `<button type="button" class="linkish" data-run="${esc(id)}">${esc(label)}</button>`;
const runNumber = (run) => (String(run?.id || run || "").match(/-r(\d+)$/) || [])[1];
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function firstAnswer(run) {
  // The first tool call that writes answer.json, whether via Write, a heredoc or a Python one-liner
  const w = (run?.transcript || []).find((it) => it.kind === "tool" && /answer\.json/.test(it.text) && /["']answer["']\s*:/.test(it.text));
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

function isUserFeedbackTurn(it, i, firstUser) {
  if (it.source === "user_feedback") return true;
  if (it.source === "task_prompt") return false;
  return it.role === "user" && i !== firstUser;
}

let lastOpener = null;
function openTranscript(runId, opener) {
  const r = runById(runId);
  if (!r) return;
  lastOpener = opener || document.activeElement;
  const task = R.tasks[r.task_id] || {};
  const firstUser = (r.transcript || []).findIndex((it) => it.role === "user");
  const n = runNumber(r);
  const corrected = r.kind === "learning" && !r.first_try_correct && r.corrections > 0;
  $("#tr-title").textContent = [r.task_id, COND[r.condition] || r.condition, n && `Run ${n}`].filter(Boolean).join(" · ");
  const badge = $("#tr-badge");
  if (badge) {
    const stateCls = corrected ? (r.correct ? "corrected" : "fail") : (r.correct ? "pass" : "fail");
    const stateText = corrected ? (r.correct ? "Corrected → right" : "Still wrong") : (r.correct ? "Right" : "Wrong");
    badge.className = `tr-status ${stateCls}`;
    badge.textContent = stateText;
    badge.hidden = false;
  }
  const fa = corrected ? firstAnswer(r) : null;
  const statItem = (label, val, tone = "") => {
    const raw = ansText(val);
    const disp = fmtAnswer(val);
    const wide = disp.length >= 9 ? " tr-stat--wide" : "";
    const cls = tone ? ` ${tone}` : "";
    return `<div class="tr-stat${wide}"><span class="tr-stat-k">${esc(label)}</span><span class="tr-stat-v${cls}" title="${esc(raw)}">${esc(disp)}</span></div>`;
  };
  const answerBlock = corrected
    ? statItem("First answer", fa, "fail") + statItem("Final answer", r.answer?.answer, r.correct ? "pass" : "fail")
    : statItem("Agent answered", r.answer?.answer, r.correct ? "pass" : "fail");
  const items = (r.transcript || []).map((it, i) => {
    const isFeedback = it.kind === "text" && it.role === "user" && isUserFeedbackTurn(it, i, firstUser);
    const who = it.kind === "tool" ? `tool call · ${it.tool}` : it.kind === "result" ? "tool result" : it.role === "user" ? turnLabel(it, i, firstUser) : "assistant";
    const cls = it.kind === "text" ? (it.role === "user" ? (isFeedback ? "user-feedback" : "user-prompt") : it.role) : it.kind;
    const body = it.kind === "tool" || it.kind === "result"
      ? `<pre class="tr-code">${esc(it.text)}</pre>`
      : `<div class="tr-text">${esc(it.text)}</div>`;
    return `<div class="tr ${esc(cls)}"><span class="who">${esc(who)}</span>${body}</div>`;
  });
  const head = `<div class="tr-stats">
      ${statItem("Expected", task.expected?.value)}
      ${answerBlock}
      <div class="tr-stat"><span class="tr-stat-k">Input tokens</span><span class="tr-stat-v">${fmt(totalIn(r.tokens))}</span></div>
      <div class="tr-stat"><span class="tr-stat-k">Duration</span><span class="tr-stat-v">${(r.duration_ms / 1000).toFixed(0)} s</span></div>
    </div>
    <p class="tr-note small">Recorded transcript, condensed: each tool result is cut to 400 characters and file contents the agent wrote to 600; the local home path and account name are replaced. It is not the raw session.</p>`;
  $("#tr-body").innerHTML = head + items.join("");
  const d = $("#transcript");
  d.showModal();
  d.scrollTop = 0;
  $("#tr-close").focus();
}
function closeTranscript() {
  $("#transcript")?.close();
}
$("#tr-close")?.addEventListener("click", closeTranscript);
$("#transcript")?.addEventListener("click", (e) => { if (e.target === e.currentTarget) closeTranscript(); }); // backdrop
$("#transcript")?.addEventListener("close", () => { if (lastOpener?.isConnected) lastOpener.focus({ preventScroll: true }); });

// First sentence of the rule, so a lesson scans at a glance; full text stays in details when longer.
function shortRule(rule) {
  const m = String(rule || "").match(/^.+?[.;](\s|$)/);
  return (m ? m[0] : String(rule || "")).trim();
}

function lessonCard(l, opts = {}) {
  const src = (l.sources || [])[0] || {};
  const run = R?.runs && runById(src.run_id);
  const srcLink = run ? runLink(run.id, `Source: ${run.task_id} transcript →`) : `<span>Source: ${esc(src.run_id || "—")}</span>`;
  const originShort = src.origin === "user_feedback"
    ? "User feedback"
    : src.origin === "agent_verified"
      ? "Agent · verified"
      : src.origin === "agent_unverified"
        ? "Agent · unverified"
        : (originLabel[src.origin] || (src.origin || "").replace(/_/g, " "));
  const originCls = src.origin === "user_feedback" ? "is-user" : src.origin === "agent_verified" ? "is-verified" : "";
  const usageText = `${l.selected_count} used · ${l.excluded_count} left out`;
  const shortText = shortRule(l.rule);
  const fullText = String(l.rule || "").trim();
  const fullRuleRow = fullText && fullText !== shortText ? `<dt>Full rule</dt><dd>${esc(fullText)}</dd>` : "";
  const review = opts.review && l.status === "needs_review"
    ? `<div class="review"><button class="btn small" type="button" data-approve="${esc(l.id)}">Approve</button><button class="btn small" type="button" data-reject="${esc(l.id)}">Reject</button></div>` : "";
  return `<article class="lesson lesson--${esc(l.status)} ${originCls}">
    <div class="lesson-head">
      <div class="lesson-id-group"><span class="id-code">${esc(l.id)}</span><span class="status status--${esc(l.status)}"><span class="dot ${esc(l.status)}"></span>${esc(statusLabel[l.status] || l.status)}</span></div>
      <div class="lesson-meta-inline"><span class="origin-note ${originCls}">${esc(originShort)}</span><span class="sep" aria-hidden="true">·</span><span class="usage-note">${esc(usageText)}</span></div>
    </div>
    <h3>${esc(l.title)}</h3>
    <p class="rule-short">${esc(shortText)}</p>
    <details class="more"><summary>Evidence, conditions and status</summary>
      <dl>${fullRuleRow}<dt>Applies when</dt><dd>${esc(l.applies_when)}</dd><dt>Not when</dt><dd>${esc(l.not_when)}</dd>
      <dt>Evidence</dt><dd><div class="quote">${esc(src.evidence)}</div></dd><dt>Status note</dt><dd>${esc(l.status_reason)}</dd></dl>
      <div class="meta">${srcLink}${l.sources?.length > 1 ? `<span>${esc(plural(l.sources.length, "source"))}</span>` : ""}</div>
    </details>
    ${review}</article>`;
}

/* ---------- overview ---------- */
function renderChain() {
  const l = lessonById("L-001") || (R.lessons || []).find((x) => x.status === "active");
  if (!l) return;
  const src = (l.sources || [])[0] || {};
  const lr = runById(src.run_id);
  const tests = (R.runs || []).filter((r) => r.kind === "test" && r.condition === "adaptive");
  const used = tests.find((r) => r.task_id === "T1" && r.selections.some((s) => s.lesson_id === l.id && s.selected))
    || tests.find((r) => r.selections.some((s) => s.lesson_id === l.id && s.selected));
  const left = tests.find((r) => r.task_id === "T2" && r.selections.some((s) => s.lesson_id === l.id && !s.selected))
    || tests.find((r) => r.selections.some((s) => s.lesson_id === l.id && !s.selected));
  const leftReason = left?.selections.find((s) => s.lesson_id === l.id)?.reason;
  const fa = lr ? firstAnswer(lr) : null;
  const baseline = used && (R.runs || []).find((r) => r.kind === "test" && r.condition === "off" && r.task_id === used.task_id && runNumber(r) === runNumber(used));
  const usedLabel = used?.task_id === "T1" ? "T1 · German Q3 revenue" : used?.task_id;
  const leftLabel = left?.task_id === "T2" ? "T2 · Irish customer count" : left?.task_id;

  $("#chain").innerHTML = `
    <article class="sch-node sch-source" aria-label="Source mistake and correction">
      <div class="sch-k"><span class="sch-step">01</span><span>Source · ${esc(lr?.task_id || "L1")}</span></div>
      <p class="sch-prompt">${esc(R.tasks[lr?.task_id]?.prompt)}</p>
      <div class="sch-row is-fault">
        <span class="sch-row-k">First answer</span>
        <span class="sch-row-v fail" title="${esc(ansText(fa))}">${esc(fmtAnswer(fa))} · wrong</span>
      </div>
      <div class="sch-quote">
        <span class="sch-quote-k">Scripted user correction</span>
        <p>“${esc(src.evidence)}”</p>
      </div>
      <div class="sch-row is-pass">
        <span class="sch-row-k">After correction</span>
        <span class="sch-row-v pass" title="${esc(ansText(lr?.answer?.answer))}">${esc(fmtAnswer(lr?.answer?.answer))} · right</span>
      </div>
      ${lr ? `<div class="sch-foot">${runLink(lr.id, `Read ${lr.task_id} transcript →`)}</div>` : ""}
    </article>

    <div class="sch-conn sch-conn-in" aria-hidden="true">
      <svg viewBox="0 0 36 120" fill="none">
        <path d="M2 60 H26" stroke="var(--blue)" stroke-width="1.75" stroke-dasharray="3 3"/>
        <circle cx="4" cy="60" r="2.5" fill="var(--blue)"/>
        <path d="M22 54 L29 60 L22 66" stroke="var(--blue)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
    </div>

    <article class="sch-node sch-lesson" aria-label="Stored lesson ${esc(l.id)}">
      <div class="sch-k sch-k-blue">
        <svg class="sch-key-mark" viewBox="0 0 18 18" width="16" height="16" aria-hidden="true" fill="none">
          <path d="M3 2.5 H12.5 V6.5 H16 V11.5 H12.5 V15.5 H3 Q1.5 15.5 1.5 14 V4 Q1.5 2.5 3 2.5Z" stroke="currentColor" stroke-width="1.5"/>
          <circle cx="5.5" cy="6" r="1.2" fill="currentColor"/>
        </svg>
        <span class="sch-step is-blue">02</span>
        <span>Stored lesson · ${esc(l.id)}</span>
      </div>
      <h2 class="sch-title">${esc(l.title)}</h2>
      <dl class="sch-spec">
        <dt>Applies when</dt>
        <dd>${esc(l.applies_when)}</dd>
        <dt>Not when</dt>
        <dd>${esc(l.not_when)}</dd>
      </dl>
      <div class="sch-foot"><a class="linkish" href="#memory">All ${esc((R.lessons || []).length)} stored lessons →</a></div>
    </article>

    <div class="sch-conn sch-conn-fork" aria-hidden="true">
      <svg viewBox="0 0 56 260" fill="none" preserveAspectRatio="none">
        <path d="M2 124 C24 124 24 72 54 72" stroke="var(--verified)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>
        <path d="M22 65 H32 M22 79 H32" stroke="var(--verified)" stroke-width="1.75" vector-effect="non-scaling-stroke"/>
        <path d="M2 136 C20 136 22 194 38 194" stroke="var(--blue)" stroke-width="1.75" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
        <path d="M43 178 V210 M49 184 V204" stroke="var(--muted)" stroke-width="1.75" vector-effect="non-scaling-stroke"/>
      </svg>
    </div>

    <div class="sch-outcomes" aria-label="Selective transfer on held-out questions">
      ${used ? `<article class="sch-outcome is-used">
        <div class="sch-out-head">
          <span class="sch-k"><span class="sch-step is-pass">03a</span><span>${esc(usedLabel)}</span></span>
          <span class="sch-state pass">${esc(l.id)} used</span>
        </div>
        <p class="sch-prompt">${esc(R.tasks[used.task_id]?.prompt)}</p>
        <div class="sch-compare">
          <div class="sch-comp-row">
            <div class="sch-comp-main"><span class="sch-comp-k">Adaptive</span><span class="verdict ${used.correct ? "pass" : "fail"}" title="${esc(ansText(used.answer?.answer))}">${esc(fmtAnswer(used.answer?.answer))} · ${used.correct ? "right" : "wrong"}</span></div>
            ${runLink(used.id, "Read run →")}
          </div>
          ${baseline ? `<div class="sch-comp-row">
            <div class="sch-comp-main"><span class="sch-comp-k">Memory off</span><span class="verdict ${baseline.correct ? "pass" : "fail"}" title="${esc(ansText(baseline.answer?.answer))}">${esc(fmtAnswer(baseline.answer?.answer))} · ${baseline.correct ? "right" : "wrong"}</span></div>
            ${runLink(baseline.id, "Read baseline →")}
          </div>` : ""}
        </div>
      </article>` : ""}

      ${left ? `<article class="sch-outcome is-left">
        <div class="sch-out-head">
          <span class="sch-k"><span class="sch-step">03b</span><span>${esc(leftLabel)}</span></span>
          <span class="sch-state muted">${esc(l.id)} left out</span>
        </div>
        <p class="sch-prompt">${esc(R.tasks[left.task_id]?.prompt)}</p>
        ${leftReason ? `<p class="sch-reason">“${esc(leftReason)}”</p>` : ""}
        <div class="sch-compare">
          <div class="sch-comp-row">
            <div class="sch-comp-main"><span class="sch-comp-k">Adaptive</span><span class="verdict ${left.correct ? "pass" : "fail"}" title="${esc(ansText(left.answer?.answer))}">${esc(fmtAnswer(left.answer?.answer))} · ${left.correct ? "right" : "wrong"}</span></div>
            ${runLink(left.id, "Read run →")}
          </div>
        </div>
      </article>` : ""}
    </div>`;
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
    native: "Claude Code auto memory (headless, one setup)",
  };
  const lflRank = { adaptive: 0, full: 1, notes: 2, native: 3, off: 4 };
  const lflRows = ORDER.filter((c) => t[c]).map((c) => {
    const runs = lflTasks.flatMap((tid) => matrix[tid]?.[c] || []);
    return { c, correct: runs.filter((x) => x.correct).length, runs: runs.length };
  }).sort((a, b) => b.correct - a.correct || lflRank[a.c] - lflRank[b.c]);

  $("#headline").innerHTML = lflRows.map((d) => {
    const cls = d.c === "adaptive" ? "lead" : ["full", "notes"].includes(d.c) ? "matched" : "zero";
    return `<li class="${cls}">
      <span class="bar-label">${esc(lflLabel[d.c] || COND[d.c])}</span><span class="bar-fig">${d.correct}/${d.runs}</span>
      <span class="bar" aria-hidden="true"><span style="width:${d.runs ? (100 * d.correct / d.runs).toFixed(1) : 0}%"></span></span></li>`;
  }).join("");

  const lflCount = lflTasks.length;
  const reps = R.meta?.reps || 2;
  $("#result-scope").textContent = `Revenue rule shared across learning tracks and listed in curated notes · ${lflCount} new questions × ${reps} runs · no hints`;

  const allRows = ORDER.filter((c) => t[c]).map((c) => ({ c, ...t[c] }))
    .sort((a, b) => b.correct - a.correct || lflRank[a.c] - lflRank[b.c]);
  const allEl = $("#headline-all");
  if (allEl) {
    allEl.innerHTML = allRows.map((d) => {
      const star = d.c === "adaptive" ? "*" : "";
      return `<li class="${d.c === "adaptive" ? "is-lead" : ""}"><span class="pa-label">${esc(COND[d.c])}</span><span class="pa-fig">${d.correct}/${d.runs}${star}</span></li>`;
    }).join("");
  }

  const a = t.adaptive, o = t.off;
  if (a && o) {
    const tok = Math.round(100 * ((a.mean_input_tokens + a.mean_overhead_input_tokens) / o.mean_input_tokens - 1));
    const sec = (a.mean_seconds + a.mean_overhead_seconds - o.mean_seconds).toFixed(0);
    $("#result-cost").textContent = `UCI Online Retail (541,909 line items, 25,900 invoices). Same model and tools across conditions; adaptive selection added ${tok}% input tokens and ${sec} s/task vs memory off.`;
  }
  $("#result-caveat").innerHTML = `*Not a ranking: only the adaptive track missed one learning task and received the complete-months rule that T4 needs, and curated notes hold all four rules. <a href="#per-question">See every question and run</a> · <a href="#method-limits">Method and limits</a>`;
  $("#replay-note").textContent = STATIC
    ? "Recorded pilot · 4 learning tasks, 6 held-out questions × 2 runs"
    : "Overview, Memory and Evaluation replay recorded runs; only Live run calls a model";
}

/* ---------- memory ---------- */
function renderMemory() {
  $("#lessons").innerHTML = R.lessons.map((l) => lessonCard(l)).join("");
  $("#provenance-note").textContent = "Lessons marked “User feedback” must quote a turn recorded as user feedback, not the task prompt, injected lessons, assistant text or tool output. That structural check was added after this pilot; a read-only audit of the recording found both user-feedback quotes (L-001, L-007) inside the scripted feedback turns.";
  const rows = R.runs.filter((r) => r.kind === "learning");
  const tracks = ["off", "native", "adaptive"];
  const tids = [...new Set(rows.map((r) => r.task_id))].sort();
  const trackName = { off: "No memory", native: "Claude Code auto memory", adaptive: "Adaptive memory" };
  $("#learning").innerHTML = `<table class="learning-table"><thead><tr><th scope="col">Task</th>${tracks.map((t) => `<th scope="col">${trackName[t]}</th>`).join("")}</tr></thead><tbody>${tids.map((tid) => `
    <tr><th scope="row"><span class="id-code">${esc(tid)}</span><div class="probe">${esc(R.tasks[tid]?.prompt)}</div></th>${tracks.map((t) => {
      const r = rows.find((x) => x.task_id === tid && x.condition === t);
      if (!r) return "<td></td>";
      const txt = r.first_try_correct ? "right first try" : r.correct ? `right after ${plural(r.corrections, "correction")}` : "wrong";
      const mkCls = r.first_try_correct ? "p" : r.correct ? "c" : "f";
      return `<td><span class="m-label">${esc(trackName[t])}</span><button type="button" class="cell cell-chip" data-run="${esc(r.id)}" aria-label="${esc(`${tid}, ${trackName[t]}: ${txt}. Open transcript`)}"><span class="mk ${mkCls}"></span><span>${esc(txt)}</span></button></td>`;
    }).join("")}</tr>`).join("")}</tbody></table>`;
  const files = Object.entries(R.native_memory || {});
  const v = R.meta?.claude_code_version ? `Claude Code ${esc(R.meta.claude_code_version.replace(/\s*\(Claude Code\)/, ""))}` : "Claude Code";
  $("#native").innerHTML = files.length
    ? files.map(([n, c]) => `<div class="mono">${esc(n)}</div><pre>${esc(c)}</pre>`).join("")
    : `<div class="native-head"><span class="id-code">0 files observed</span><span class="muted small">Observed in headless pilot · ${v}</span></div><p class="native-copy"><b>Nothing.</b> In this pilot (headless runs, ${v}, model ${esc(R.meta?.model_alias || "")}) we found no auto-memory files at the expected path after four learning tasks and one correction. We did not independently confirm activation. Results matched memory off in this configuration.</p>`;
}

/* ---------- evaluation ---------- */
function renderEval() {
  const t = R.summary.test || {};
  const m = R.meta || {};
  $("#eval-caption").textContent = `Model ${m.model_id || R.summary.model} for every condition · ${m.reps || ""} runs per question · tokens as reported by Claude Code`;
  $("#read-first").innerHTML = `<h3>How to read these numbers</h3>
    <ul>
      <li><b>Unequal information.</b> Feedback was sent only after a wrong answer. In learning task L4 the adaptive track answered wrong and was told to use complete months only; the plain and auto-memory tracks answered right and were never told. Full context is built from the plain track, so its history never contains that rule. The T4 gap (adaptive 2/2, full context and auto memory 0/2) reflects this, not a better retrieval or memory design.</li>
      <li><b>The like-for-like signal is the revenue rule.</b> All three tracks received the same revenue correction in L1. On T1 and T5, which need it, adaptive memory, full context and curated notes each scored 4/4. Auto memory and memory off each scored 0/4.</li>
      <li><b>Curated notes are not an independent human.</b> The author copied the scripted feedback messages, all four of them, including two that no learning track was ever sent. They are an upper-bound control.</li>
    </ul>`;
  $("#eval-table").innerHTML = `<table class="summary-table"><thead><tr><th scope="col">Condition</th><th scope="col" class="num">Correct</th><th scope="col" class="num">Would need a correction</th><th scope="col" class="num">Input tokens / task</th><th scope="col" class="num">Output tokens / task</th><th scope="col" class="num">Time / task</th><th scope="col" class="num">Memory overhead / task</th></tr></thead><tbody>${ORDER.filter((c) => t[c]).map((c) => {
    const d = t[c];
    const oh = d.mean_overhead_input_tokens ? fmt(d.mean_overhead_input_tokens) + " tok · " + d.mean_overhead_seconds.toFixed(1) + " s" : "none";
    return `<tr class="${c === "adaptive" ? "lead" : ""}"><th scope="row">${esc(COND[c])}</th><td class="num is-hero"><span class="m-label">Correct</span><span>${d.correct}/${d.runs}</span></td><td class="num"><span class="m-label">Would need correction</span><span>${d.corrections_needed}</span></td><td class="num"><span class="m-label">Input tokens / task</span><span>${fmt(d.mean_input_tokens)}</span></td><td class="num"><span class="m-label">Output tokens / task</span><span>${fmt(d.mean_output_tokens)}</span></td><td class="num"><span class="m-label">Time / task</span><span>${d.mean_seconds.toFixed(1)} s</span></td><td class="num"><span class="m-label">Memory overhead</span><span>${oh}</span></td></tr>`;
  }).join("")}</tbody></table>`;
  const conds = ORDER.filter((c) => t[c]);
  const tids = Object.keys(R.summary.matrix || {}).sort();
  const scopeTag = (tid) => {
    if (tid === "T1" || tid === "T5") return `<span class="scope-note shared">Shared rule</span>`;
    if (tid === "T4") return `<span class="scope-note unequal">Unequal info</span>`;
    return "";
  };
  $("#matrix").innerHTML = `<table class="matrix"><thead><tr><th scope="col">Question</th>${conds.map((c) => `<th scope="col" class="${c === "adaptive" ? "is-adaptive" : ""}">${esc(COND[c])}</th>`).join("")}</tr></thead><tbody>${tids.map((tid) => `
    <tr><th scope="row"><div class="q-head"><span class="id-code">${esc(tid)}</span>${scopeTag(tid)}</div><div class="q-text">${esc(R.tasks[tid]?.prompt)}</div><div class="probe">${esc(R.tasks[tid]?.probes)}</div><div class="probe mono" title="${esc(ansText(R.tasks[tid]?.expected?.value))}">expected ${esc(fmtAnswer(R.tasks[tid]?.expected?.value))}</div></th>${conds.map((c) => `<td class="${c === "adaptive" ? "is-adaptive" : ""}"><span class="m-label">${esc(COND[c])}</span><div class="cells">${(R.summary.matrix[tid][c] || []).map((x) => {
      const disp = x.correct ? "right" : fmtAnswer(x.answer).slice(0, 18);
      return `<button type="button" class="cell cell-chip ${x.correct ? "is-pass" : "is-fail"}" data-run="${esc(x.run)}" title="${esc(ansText(x.answer))}" aria-label="${esc(`${tid}, ${COND[c]}, run ${runNumber(x.run)}: ${x.correct ? "right" : "wrong, answered " + ansText(x.answer)}. Open transcript`)}"><span class="mk ${x.correct ? "p" : "f"}"></span><span class="run-no">R${esc(runNumber(x.run))}</span><span class="cell-val">${esc(disp)}</span></button>`;
    }).join("")}</div></td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const ad = R.runs.filter((r) => r.kind === "test" && r.condition === "adaptive" && r.id.endsWith("-r1"));
  $("#selections").innerHTML = ad.map((r) => {
    const sel = r.selections.filter((s) => s.selected), out = r.selections.filter((s) => !s.selected);
    const tags = (xs) => xs.map((s) => `<span class="id-code">${esc(s.lesson_id)}</span>`).join(" ") || `<span class="muted">none</span>`;
    return `<div class="sel"><div class="row"><span class="id-code">${esc(r.task_id)}</span><span class="verdict ${r.correct ? "pass" : "fail"}">${r.correct ? "right" : "wrong"}</span><span class="spacer"></span><button type="button" class="linkish sel-open" data-run="${esc(r.id)}">Run ${esc(runNumber(r))} transcript →</button></div>
      <div class="q">${esc(R.tasks[r.task_id]?.prompt)}</div>
      <div class="sel-line"><span class="sel-k">Used</span><span class="sel-tags">${tags(sel)}</span></div>
      <div class="sel-line out"><span class="sel-k">Left out</span><span class="sel-tags">${tags(out)}</span></div>
      <details class="more"><summary>Reasons</summary><ul>${sel.map((s) => `<li><span class="id-code">${esc(s.lesson_id)}</span><span>${esc(s.reason)}</span></li>`).join("")}
      ${out.map((s) => `<li class="out"><span class="id-code">${esc(s.lesson_id)}</span><span>${esc(s.reason)}</span></li>`).join("")}</ul></details></div>`;
  }).join("");
  const runs = R.summary.test?.adaptive?.runs || 0;
  $("#limits").innerHTML = `
    <ul class="limits-short">
      <li>The private task definition predates the recorded runs. No public preregistration is available</li>
      <li>Small pilot: ${runs} runs per condition, one dataset, one model. No general performance or cost claim</li>
      <li>Conditions did not receive equal information (see above). The headline numbers are not a ranking of memory designs</li>
      <li>Isolation is partial, not a sandbox. The leakage scan of every transcript found 0 hits in this run</li>
    </ul>
    <details class="more"><summary>Full method and limits</summary>
    <p><b>What was fixed in advance.</b> Four learning tasks with scripted user feedback and six held-out test questions with reference SQL and expected answers were fixed in the private repository before the recorded runs. The answer key is recomputed from the SQL by a script.</p>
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

/* Keep a focused matrix cell clear of any sticky column and sticky header. */
$("#matrix")?.addEventListener("focusin", (e) => {
  const btn = e.target.closest(".cell");
  if (!btn) return;
  const wrap = e.currentTarget;
  const pad = 8;
  if (wrap.scrollWidth > wrap.clientWidth + 1) {
    const b = btn.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    const stickyRight = btn.closest("tr")?.querySelector('th[scope="row"]')?.getBoundingClientRect().right ?? w.left;
    if (b.left - pad < stickyRight) wrap.scrollLeft -= stickyRight - b.left + pad;
    else if (b.right + pad > w.right) wrap.scrollLeft += b.right + pad - w.right;
  }
  const topBar = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
  const r = btn.getBoundingClientRect();
  if (r.top - pad < topBar) window.scrollBy(0, r.top - pad - topBar);
  else if (r.bottom + pad > innerHeight) window.scrollBy(0, r.bottom + pad - innerHeight);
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
