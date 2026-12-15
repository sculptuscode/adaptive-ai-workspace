"use strict";
// Local-only Live run tab: talks to the local server's /api/live/* endpoints, which run Claude Code on this
// machine. The static public replay is built without this file and without the Live tab.
const AWLive = (() => {
  let liveId = null, poll = null;
  async function api(path, body) {
    const r = await fetch(path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
    return r.json();
  }
  async function load() {
    const st = await api("api/live/state");
    $("#presets").innerHTML = st.presets.map((p) => `<button class="preset" type="button">${esc(p)}</button>`).join("");
    renderLessons(st.lessons);
    $("#live-run").disabled = st.busy;
  }
  function renderLessons(ls) {
    const saved = R; R = { ...R, lessons: ls, runs: R.runs };
    $("#live-lessons").innerHTML = ls.map((l) => lessonCard(l, { review: true })).join("") || `<p class="muted">No lessons yet</p>`;
    R = saved;
  }
  $("#presets").addEventListener("click", (e) => { const b = e.target.closest(".preset"); if (b) $("#live-prompt").value = b.textContent; });
  $("#live-run").addEventListener("click", async () => {
    const prompt = $("#live-prompt").value.trim();
    if (!prompt) { $("#live-status").textContent = "Enter a question first"; return; }
    const r = await api("api/live/run", { prompt, use_memory: $("#live-memory").checked });
    if (r.error) { $("#live-status").textContent = r.error; return; }
    liveId = r.id;
    ["#live-selection", "#live-answer", "#live-extraction", "#live-events"].forEach((s) => ($(s).innerHTML = ""));
    $("#live-after").hidden = true;
    startPoll();
  });
  $("#live-send").addEventListener("click", async () => {
    const text = $("#live-feedback").value.trim();
    if (!text || !liveId) return;
    await api(`api/live/run/${liveId}/feedback`, { text });
    $("#live-feedback").value = "";
    startPoll();
  });
  for (const [sel, ok] of [["#live-learn", true], ["#live-learn-no", false]]) {
    $(sel).addEventListener("click", async () => { if (!liveId) return; await api(`api/live/run/${liveId}/learn`, { accepted: ok }); startPoll(); });
  }
  $("#live-reset").addEventListener("click", async () => {
    const r = await api("api/live/reset", {});
    $("#live-status").textContent = r.error || "Live memory reset to the recorded lessons";
    load();
  });
  $("#live-lessons").addEventListener("click", async (e) => {
    const a = e.target.closest("[data-approve],[data-reject]");
    if (!a) return;
    const id = a.dataset.approve || a.dataset.reject;
    await api(`api/live/lesson/${id}`, { status: a.dataset.approve ? "active" : "rejected" });
    load();
  });
  function startPoll() { clearInterval(poll); $("#live-run").disabled = true; poll = setInterval(tick, 1000); tick(); }
  async function tick() {
    const run = await api(`api/live/run/${liveId}`);
    const st = { selecting: "Selecting lessons", running: "Agent is working", learning: "Extracting lessons", done: "Finished", error: "Error: " + (run.error || "") }[run.status] || run.status;
    const secs = ((Date.now() / 1000 - run.started) || 0).toFixed(0);
    $("#live-status").textContent = `${st}${run.status === "done" || run.status === "error" ? "" : " · " + secs + " s"}`;
    if (run.decisions?.length) {
      $("#live-selection").innerHTML = `<div class="label">Memory decisions</div><div class="sel flat"><ul>${run.decisions.map((d) =>
        `<li class="${d.selected ? "" : "out"}"><span class="tag">${esc(d.id)}</span><span>${esc(d.reason)}</span></li>`).join("")}</ul></div>`;
    } else if (run.status !== "selecting") {
      $("#live-selection").innerHTML = `<p class="muted small">${run.use_memory ? "No lessons were available" : "Memory off for this run"}</p>`;
    }
    $("#live-events").innerHTML = (run.events || []).map((e) => `<li class="${esc(e.kind)}">${e.kind === "tool" ? esc(e.tool) + ": " : ""}${esc(e.text)}</li>`).join("");
    $("#live-events").scrollTop = 1e9;
    if (run.result) {
      const r = run.result;
      $("#live-answer").innerHTML = `<div class="answer"><span class="label">Answer</span><span class="fig">${esc(ansText(r.answer?.answer))}</span>
        <span class="small muted">${esc(r.answer?.notes || "")}</span>
        <span class="small muted mono">${fmt(totalIn(r.tokens))} input · ${fmt(r.tokens?.output)} output tokens · ${(r.duration_ms / 1000).toFixed(0)} s${r.answer?.lessons_used?.length ? " · used " + esc(r.answer.lessons_used.join(", ")) : ""}</span></div>`;
    }
    if (run.extraction) {
      $("#live-extraction").innerHTML = `<div class="label">Extraction result</div><div class="sel flat"><ul>${run.extraction.map((d) =>
        `<li><span class="tag">${esc(d.id)}</span><span>${esc(d.title)} · ${esc(d.decision)}</span></li>`).join("") || "<li><span></span><span>Nothing reusable found</span></li>"}</ul></div>`;
    }
    if (run.status === "done" || run.status === "error") {
      clearInterval(poll);
      $("#live-run").disabled = false;
      $("#live-after").hidden = run.status !== "done";
      if (run.extraction) load();
    }
  }
  return { load };
})();
document.addEventListener("aw:tab", (e) => { if (e.detail === "live") AWLive.load(); });
// app.js may have shown the Live tab before this script loaded
if (location.hash === "#live" && R) AWLive.load();
