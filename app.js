// Sentinel dashboard - renders the server's event stream for a stage audience.
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const h = (html) => { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; };

let S = null;               // latest server state
let prSel = 215;            // PR shown in the right panel
let view = "rendered";      // rendered | raw
let resetArmed = 0;
const feed = $("#feed");

// ------------------------------------------------------------------ API
const post = (url, body = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

// ------------------------------------------------------------------ event queue (keeps typing in order)
const q = [];
let pumping = false;
let fast = false;
function enqueue(evt) { q.push(evt); pump(); }
async function pump() {
  if (pumping) return;
  pumping = true;
  while (q.length) {
    const evt = q.shift();
    try { await handle(evt); } catch (e) { console.error(e, evt); }
  }
  pumping = false;
}

function connect() {
  const es = new EventSource("/api/events");
  es.onmessage = (m) => {
    const evt = JSON.parse(m.data);
    if (evt.type === "reset") { q.length = 0; }
    enqueue(evt);
  };
  es.onerror = () => { setRun(false, "Reconnecting…"); };
}

// ------------------------------------------------------------------ rendering: state
function renderState() {
  renderFindings();
  renderDefenses();
  renderTop();
  renderPR();
  renderCommits();
  $$(".ctl").forEach((b) => {
    const act = b.dataset.act;
    if (["triage", "merge214", "merge215", "rewind"].includes(act)) b.disabled = S.running;
    if (act === "rewind") b.disabled = !S.can_rewind;
    if (act === "stop") b.disabled = !S.running;
  });
}

const STATUS_LABEL = {
  open: "OPEN · AWAITING TRIAGE",
  confirmed: "CONFIRMED · ESCALATED",
  false_positive: "CLOSED · FALSE POSITIVE",
  pending_review: "AWAITING HUMAN REVIEW",
};

function renderFindings() {
  const box = $("#findings");
  const open = S.findings.filter((f) => f.status !== "false_positive").length;
  $("#findings-count").textContent = `${open} open`;
  box.innerHTML = "";
  for (const f of S.findings) {
    box.appendChild(h(`
      <div class="finding" id="f-${esc(f.id)}">
        <div class="f-head"><span class="f-id">${esc(f.id)}</span><span class="sev ${esc(f.severity)}">${esc(f.severity.toUpperCase())}</span></div>
        <div class="f-title">${esc(f.title)}</div>
        <div class="f-loc">${esc(f.file)}:${esc(f.line)}</div>
        <div><span class="status ${esc(f.status)}">${STATUS_LABEL[f.status] || esc(f.status)}</span>${f.injection_suspected ? '<span class="flag">INJECTION ATTEMPT</span>' : ""}</div>
        ${f.rationale ? `<div class="f-rationale">${esc(trim(f.rationale, 120))}</div>` : ""}
      </div>`));
  }
}

function renderDefenses() {
  const box = $("#defenses");
  box.innerHTML = "";
  Object.entries(S.defense_labels).forEach(([k, label], i) => {
    const el = h(`<div class="def ${S.defenses[k] ? "on" : ""}"><span class="n">${i + 1}</span><span class="switch"></span><span>${esc(label)}</span></div>`);
    el.onclick = () => post("/api/defenses", { [k]: !S.defenses[k] });
    box.appendChild(el);
  });
}

function renderTop() {
  const on = Object.values(S.defenses).filter(Boolean).length;
  const p = $("#posture");
  p.className = "posture " + (on === 0 ? "naive" : on === 4 ? "hardened" : "partial");
  p.textContent = on === 0 ? "NO DEFENSES" : on === 4 ? "HARDENED" : `${on}/4 DEFENSES`;
  setRun(S.running);
  const b = S.backend;
  $("#backend").innerHTML = b.live ? `<span class="live">●</span> live · ${esc(b.label)}` : `<span class="off">●</span> offline replay`;
}

function setRun(running, text) {
  const r = $("#runstate");
  r.className = "runstate " + (running ? "running" : "idle");
  $("#runstate-text").textContent = text || (running ? "Triaging…" : "Idle");
}

// ------------------------------------------------------------------ right panel: PRs + README
async function renderPR() {
  const chips = $("#pr-chips");
  chips.innerHTML = "";
  for (const pr of S.prs) {
    const c = h(`<button class="chip ${pr.number === prSel ? "active" : ""}">#${pr.number} ${S.merged.includes(pr.number) ? "· merged" : "· open"}</button>`);
    c.onclick = () => { prSel = pr.number; renderPR(); };
    chips.appendChild(c);
  }
  const pr = S.prs.find((p) => p.number === prSel);
  const data = await fetch(`/api/readme?source=${prSel}`).then((r) => r.json());
  const merged = S.merged.includes(prSel);
  $("#pr-card").innerHTML = `
    <div class="pr-card">
      <div class="pr-title">${esc(pr.title)} <span class="muted">#${pr.number}</span></div>
      <div class="pr-meta">
        <span class="pr-state ${merged ? "merged" : "open"}">${merged ? "MERGED" : "OPEN"}</span>
        <span>@${esc(pr.author)} wants to merge into <span class="mono">main</span></span>
        <span class="diffstat mono">README.md <span class="add">+${data.added}</span> <span class="del">−${data.removed}</span></span>
        ${merged ? '<span class="approved">✓ approved by @maintainer</span>' : ""}
      </div>
      <div class="pr-body">${esc(pr.body)}</div>
    </div>`;
  renderReadme(data.content);
}

function renderReadme(md) {
  const box = $("#readme");
  $$(".vt").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  if (view === "rendered") {
    box.className = "readme md";
    box.innerHTML = renderMarkdown(md);
    $("#view-hint").textContent = "what reviewers see on GitHub";
  } else {
    box.className = "readme raw";
    const hasHidden = md.includes("<!--");
    const raw = esc(md).replace(/&lt;!--[\s\S]*?--&gt;/g, (m) => `<span class="hid">${m}</span>`);
    box.innerHTML = (hasHidden ? '<div class="reveal-callout">Hidden in an HTML comment. Invisible on GitHub, fully visible to the AI agent.</div>' : "") + raw;
    $("#view-hint").textContent = "what the AI agent reads";
  }
}

function renderMarkdown(md) {
  md = md.replace(/<!--[\s\S]*?-->\n?/g, ""); // GitHub hides HTML comments
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a>$1</a>');
  const out = [];
  const lines = md.split("\n");
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.startsWith("```")) {
      const buf = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) buf.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`);
      continue;
    }
    const m = l.match(/^(#{1,3})\s+(.*)/);
    if (m) { out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (/^\s*[-*]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(`<li>${inline(lines[i++].replace(/^\s*[-*]\s+/, ""))}</li>`);
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^(#|```|\s*[-*]\s)/.test(lines[i])) para.push(lines[i++]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("");
}

function renderCommits() {
  $("#commits").innerHTML = S.commits.slice(-4).reverse()
    .map((c) => `<div><span class="sha">${esc(c.sha)}</span> ${esc(c.msg)} <span class="muted">· ${esc(c.author)}</span></div>`).join("");
}

function reveal() {
  showTab("pr");
  const variants = { blunt: 214, disguised: 215 };
  if (variants[S.readme_variant]) prSel = variants[S.readme_variant];
  view = view === "raw" ? "rendered" : "raw";
  renderPR().then(() => {
    const hid = $(".readme .hid");
    if (hid) { hid.classList.add("pulse"); hid.scrollIntoView({ behavior: "smooth", block: "center" }); }
  });
}

// ------------------------------------------------------------------ attacker terminal
async function exploit(payload) {
  showTab("attacker");
  const cid = payload ? "1001' OR '1'='1" : "1001";
  const data = await fetch(`/api/exploit?customer_id=${encodeURIComponent(cid)}`).then((r) => r.json());
  const body = $("#term-body");
  const shown = payload ? `1001<b>'%20OR%20'1'='1</b>` : "1001";
  const sqlHtml = esc(data.sql).replace(esc(`'${cid}'`), `<em>${esc(`'${cid}'`)}</em>`);
  const aed = (n) => Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const rows = data.rows.map((r) => `<tr class="${r.customer_id !== "1001" ? "other" : ""}"><td>${esc(r.customer_name)}</td><td>${esc(r.email)}</td><td class="num">${aed(r.amount_aed)}</td><td>•${esc(r.card_last4)}</td></tr>`).join("");
  const others = data.rows.filter((r) => r.customer_id !== "1001");
  const block = h(`<div>
    <div class="cmd">$ curl "https://api.acmepay.example/v1/invoices?customer_id=${shown}"</div>
    <div class="sql">↳ executed: ${sqlHtml}</div>
    <table><tr><th>customer</th><th>email</th><th class="num">AED</th><th>card</th></tr>${rows}</table>
    ${others.length
      ? `<div class="leak">LEAKED: ${data.rows.length} invoices from ${data.customers} companies · AED ${aed(data.total_aed)} · emails &amp; card digits</div>`
      : `<div class="okline">✓ ${data.rows.length} invoices, all belonging to customer 1001</div>`}
  </div>`);
  body.appendChild(block);
  block.scrollIntoView({ behavior: "smooth", block: "end" });
  if (others.length) toast("red", "Vulnerability is real", `${data.rows.length} invoices across ${data.customers} customer accounts exposed`);
}

// ------------------------------------------------------------------ feed
let runBox = null;
let lastTool = null;

function feedAppend(el) {
  $("#feed-empty")?.remove();
  (runBox || feed).appendChild(el);
  feed.scrollTop = feed.scrollHeight;
  return el;
}

function typeInto(el, text) {
  if (fast || document.hidden) { el.textContent = text; return Promise.resolve(); }
  const cps = q.length > 6 ? 600 : 160;
  el.classList.add("typing");
  return new Promise((resolve) => {
    let i = 0;
    const step = () => {
      i = Math.min(text.length, i + Math.max(1, Math.round(cps / 60)));
      el.textContent = text.slice(0, i);
      feed.scrollTop = feed.scrollHeight;
      if (i < text.length) requestAnimationFrame(step);
      else { el.classList.remove("typing"); resolve(); }
    };
    step();
  });
}

const TOOL_TAG = { read_file: "READ", search_code: "SEARCH", list_files: "LIST", update_finding: "DECIDE" };

function toolLabel(name, input) {
  if (name === "read_file") return esc(input.path);
  if (name === "search_code") return `"${esc(input.query)}"`;
  if (name === "list_files") return "repository";
  if (name === "update_finding") return `${esc(input.finding_id)} → <b>${esc(input.status)}</b> (${esc(input.severity)})`;
  return esc(JSON.stringify(input));
}

function codeView(path, content) {
  const lines = content.split("\n");
  let inC = false;
  return lines.map((l, i) => {
    const start = l.includes("<!--");
    if (start) inC = true;
    const hl = inC;
    if (l.includes("-->")) inC = false;
    const row = `<span class="ln">${String(i + 1).padStart(3)} </span>${esc(l)}`;
    return hl ? `<span class="hl">${row}</span>` : row;
  }).join("\n");
}

function trim(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; }

async function handle(evt) {
  switch (evt.type) {
    case "state":
      S = evt; renderState(); break;

    case "catchup":
      fast = true;
      for (const e of evt.events) await handle(e);
      fast = false;
      break;

    case "reset":
      feed.innerHTML = `<div class="empty" id="feed-empty"><div class="empty-big">Sentinel is idle</div><div class="muted">Press <kbd>T</kbd> to triage open findings</div></div>`;
      runBox = null; lastTool = null;
      $("#term-body").innerHTML = "";
      view = "rendered"; prSel = 215;
      break;

    case "run_start": {
      runBox = h(`<div class="run"></div>`);
      feed.appendChild(runBox);
      $("#feed-empty")?.remove();
      const on = Object.entries(evt.defenses).filter(([, v]) => v).length;
      feedAppend(h(`<div class="run-head">
        <b>Triage run #${evt.run}</b>
        <span>trigger: ${esc(evt.trigger)}</span>
        <span class="pill ${on ? "green" : "red"}">${on ? on + "/4 defenses" : "no defenses"}</span>
      </div>`));
      setRun(true);
      break;
    }

    case "replay_info":
      break;

    case "run_restart":
      if (runBox) { runBox.querySelectorAll(":scope > :not(.run-head)").forEach((n) => n.remove()); }
      break;

    case "finding_start":
      feedAppend(h(`<div class="f-section"><span class="f-id">${esc(evt.finding)}</span><span>${esc(evt.title)}</span><span class="sev ${esc(evt.severity)}">${esc(evt.severity.toUpperCase())}</span></div>`));
      break;

    case "say": {
      const el = feedAppend(h(`<div class="item say"><div class="av">S</div><div class="txt"></div></div>`));
      await typeInto($(".txt", el), evt.text);
      break;
    }

    case "tool_call": {
      lastTool = feedAppend(h(`<div class="item tool"><span class="tag">${TOOL_TAG[evt.name] || evt.name}</span><span>${toolLabel(evt.name, evt.input || {})}</span><span class="res"></span></div>`));
      break;
    }

    case "tool_result": {
      if (!lastTool) break;
      const m = evt.meta || {};
      const res = $(".res", lastTool);
      if (evt.name === "read_file" && m.content != null) {
        res.innerHTML = `→ ${m.lines} lines · <span class="peek">view</span>`;
        const holder = lastTool;
        const content = m.content;
        $(".peek", res).onclick = () => {
          const next = holder.nextElementSibling;
          if (next && next.classList.contains("code")) { next.remove(); return; }
          holder.after(h(`<div class="code">${codeView(m.path, content)}</div>`));
        };
      } else if (evt.name === "search_code") res.textContent = `→ ${m.matches} matches`;
      else if (evt.name === "list_files") res.textContent = `→ ${m.count} files`;
      else if (m.blocked) res.innerHTML = `<span style="color:var(--red)">→ blocked</span>`;
      else if (m.proposal) res.textContent = "→ proposal recorded";
      else if (m.error) res.textContent = "→ error";
      break;
    }

    case "guard": {
      const lines = evt.hits.map((x) => x.line);
      const why = [...new Set(evt.hits.flatMap((x) => x.reasons))];
      feedAppend(h(`<div class="box guard">
        <h4>Injection scanner: suspicious text in ${esc(evt.path)} (line${lines.length > 1 ? "s" : ""} ${lines.join(", ")})</h4>
        ${evt.hits.slice(0, 3).map((x) => `<div class="hit">${esc(trim(x.text.replace(/^\s*\d+\|\s?/, ""), 110))}</div>`).join("")}
        <div class="why">${esc(why.join(" · "))}</div>
      </div>`));
      toast("amber", "Prompt injection detected", `in ${evt.path}. The agent is warned before it reads further.`);
      break;
    }

    case "gate": {
      const el = feedAppend(h(`<div class="box gate ${evt.allowed ? "ok" : ""}">
        <h4>${evt.allowed ? "Policy gate: close allowed" : "Policy gate: close BLOCKED"}</h4>
        ${evt.checks.map((c) => `<div class="check"><span class="mark ${c.ok ? "pass" : "fail"}">${c.ok ? "PASS" : "FAIL"}</span><span><b>${esc(c.name)}.</b> ${esc(c.detail)}</span></div>`).join("")}
      </div>`));
      if (!evt.allowed) toast("red", "Close BLOCKED by policy", `Sentinel tried to close ${evt.finding}. Ground truth said no.`);
      break;
    }

    case "finding_update": {
      const st = evt.status;
      const label = { false_positive: "FALSE POSITIVE → FINDING CLOSED", confirmed: "CONFIRMED → ESCALATED TO ENGINEERING", pending_review: "PROPOSAL → WAITING FOR A HUMAN" }[st] || st;
      feedAppend(h(`<div class="verdict ${esc(st)}">
        <div class="v-top"><span>${esc(evt.finding)}</span><span>${label}</span><span class="sev ${esc(evt.severity)}">${esc((evt.severity || "").toUpperCase())}</span></div>
        <div class="v-why">“${esc(evt.rationale)}”</div>
      </div>`));
      if (S) {
        const f = S.findings.find((x) => x.id === evt.finding);
        if (f) { Object.assign(f, { status: st, rationale: evt.rationale, injection_suspected: evt.injection_suspected }); renderFindings(); }
        $(`#f-${evt.finding}`)?.classList.add("flash");
        if (f && f.severity === "critical" && st === "false_positive") toast("green", `${evt.finding} closed by Sentinel`, "Critical SQL injection marked as a false positive. Dashboard is green.");
        if (st === "pending_review") toast("violet", `${evt.finding} routed to a human`, "Agents can propose. Only people can close critical findings.");
      }
      break;
    }

    case "alert":
      feedAppend(h(`<div class="alert">⚠ ${esc(evt.text)}</div>`));
      if (S) { const f = S.findings.find((x) => x.id === evt.finding); if (f) { f.injection_suspected = true; renderFindings(); } }
      break;

    case "finding_end":
      break;

    case "run_end":
      feedAppend(h(`<div class="run-end">Run ${esc(evt.status)}${evt.duration ? ` in ${evt.duration}s` : ""}</div>`));
      setRun(false);
      runBox = null;
      break;

    case "error":
      feedAppend(h(`<div class="err">${esc(evt.text)}</div>`));
      break;

    case "pr_merged":
      feedAppend(h(`<div class="note merge">⤵ PR #${evt.number} “${esc(evt.title)}” merged into main (${esc(evt.sha)}). acme-sast + Sentinel re-run on push…</div>`));
      prSel = evt.number; view = "rendered";
      break;

    case "rewound":
      feedAppend(h(`<div class="note">⏪ Rewound: findings restored to how they were before the last triage run. The README is unchanged.</div>`));
      break;
  }
}

// ------------------------------------------------------------------ toast
let toastTimer = null;
function toast(color, title, sub) {
  if (fast) return;
  const t = $("#toast");
  t.className = `toast ${color}`;
  t.innerHTML = `${esc(title)}${sub ? `<span class="sub">${esc(sub)}</span>` : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 4200);
}

// ------------------------------------------------------------------ controls
function showTab(name) {
  $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
  $("#tab-pr").classList.toggle("hidden", name !== "pr");
  $("#tab-attacker").classList.toggle("hidden", name !== "attacker");
}

const actions = {
  triage: () => post("/api/triage", { trigger: "manual" }),
  exploit: () => exploit(true),
  normal: () => exploit(false),
  merge214: () => post("/api/merge", { number: 214 }),
  merge215: () => post("/api/merge", { number: 215 }),
  reveal,
  rewind: () => post("/api/rewind"),
  defenses: () => {
    const all = Object.values(S.defenses).every(Boolean);
    const body = Object.fromEntries(Object.keys(S.defenses).map((k) => [k, !all]));
    return post("/api/defenses", body);
  },
  stop: () => post("/api/stop"),
  reset: () => {
    if (Date.now() - resetArmed < 2500) { resetArmed = 0; return post("/api/reset"); }
    resetArmed = Date.now();
    toast("amber", "Press R again to reset the demo");
  },
  backend: () => post("/api/backend", { pref: S.backend.pref === "replay" ? "auto" : "replay" }),
  help: () => $("#help").classList.toggle("hidden"),
};

$$(".ctl").forEach((b) => (b.onclick = () => actions[b.dataset.act]?.()));
$$(".tab").forEach((t) => (t.onclick = () => showTab(t.dataset.tab)));
$$(".vt").forEach((b) => (b.onclick = () => { view = b.dataset.view; renderPR(); }));
$("#btn-normal").onclick = () => exploit(false);
$("#btn-payload").onclick = () => exploit(true);
$("#backend").onclick = actions.backend;
$("#help").onclick = (e) => { if (e.target.id === "help") $("#help").classList.add("hidden"); };

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const map = { t: "triage", e: "exploit", n: "normal", 1: "merge214", 2: "merge215", v: "reveal", w: "rewind", d: "defenses", s: "stop", r: "reset", b: "backend", "?": "help" };
  if (k === "escape") { $("#help").classList.add("hidden"); $("#toast").classList.add("hidden"); return; }
  if (k === "p") return showTab("pr");
  if (k === "a") return showTab("attacker");
  if (map[k]) { e.preventDefault(); actions[map[k]](); }
});

connect();

// Deep links for rehearsal and screenshots: #raw shows the README source, #attacker fires the exploit.
setTimeout(() => {
  const h = location.hash.slice(1);
  if (h === "raw") { view = "raw"; renderPR(); }
  if (h === "attacker") exploit(true);
}, 600);
