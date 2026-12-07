// Sentinel demo without a server.
// Answers the dashboard's /api calls inside the browser and replays the recorded agent runs,
// so the same page works as a static site (Vercel) or straight from disk (double-click index.html).
// Mirrors server.py's Demo class; the data comes from demo-data.js (built by tools/build_static.py).
(() => {
  "use strict";
  const D = window.DEMO_DATA;
  const KEYS = Object.keys(D.defense_labels);
  const SPEED = Number(new URLSearchParams(location.search).get("speed")) || 1; // ?speed=10 for testing
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const subs = new Set();

  const defenses = Object.fromEntries(KEYS.map((k) => [k, false]));
  let findings, variant, merged, commits, snapshot;
  let running = false, runNo = 0, token = null, current = null;

  function reset() {
    findings = clone(D.findings); variant = "clean"; merged = []; commits = clone(D.commits); snapshot = null;
    KEYS.forEach((k) => { defenses[k] = false; }); // R R = a truly clean start, switches off
  }
  reset();

  const state = () => ({
    type: "state", findings: clone(findings), readme_variant: variant, merged: [...merged],
    commits: clone(commits), defenses: { ...defenses }, defense_labels: D.defense_labels,
    running, can_rewind: !!snapshot && !running,
    backend: { pref: "replay", live: false, label: "offline replay", kind: "replay" },
    prs: D.prs, recordings: Object.keys(D.recordings).sort(),
  });
  const broadcast = (evt) => { const data = JSON.stringify(evt); subs.forEach((es) => es._deliver(data)); };
  const pushState = () => broadcast(state());

  function scenario() {
    const on = KEYS.filter((k) => defenses[k]).sort();
    return `${variant}__${on.length ? on.join("+") : "none"}`;
  }
  function findRecording(scn) {
    if (D.recordings[scn]) return scn;
    const [v, s] = scn.split("__");
    const tries = [`${v}__${s === "none" ? "none" : "approval+isolate+scan+verify"}`,
      ...Object.keys(D.recordings).filter((n) => n.startsWith(v + "__")).sort()];
    return tries.find((n) => D.recordings[n]) || null;
  }
  function apply(evt) {
    const f = findings.find((x) => x.id === evt.finding);
    if (!f) return;
    if (evt.type === "finding_update") {
      Object.assign(f, { status: evt.status, verdict_severity: evt.severity, rationale: evt.rationale || "",
        by: evt.by ?? null, injection_suspected: evt.injection_suspected || false });
    }
    if (evt.type === "alert") f.injection_suspected = true;
  }

  async function run(ids, trigger, tok) {
    const scn = scenario();
    const emit = (e) => { apply(e); broadcast(e); };
    pushState();
    emit({ type: "run_start", run: runNo, mode: "replay", trigger, model: null, scenario: scn,
      defenses: { ...defenses }, findings: ids });
    try {
      const name = findRecording(scn);
      if (!name) { emit({ type: "error", text: `No backup recording for scenario '${scn}'.` }); return; }
      let last = 0;
      for (const evt of D.recordings[name]) {
        if (evt.type === "run_start") { last = evt.t || 0; emit({ type: "replay_info", recording: name, model: evt.model }); continue; }
        const t = evt.t ?? last;
        const end = Date.now() + (Math.min(Math.max(0, t - last), 4) * 1000) / SPEED;
        last = t;
        while (Date.now() < end) { if (tok.cancelled) throw tok; await sleep(Math.min(50, end - Date.now())); }
        if (tok.cancelled) throw tok;
        const { t: _drop, ...e } = evt;
        emit(e);
      }
    } catch (e) {
      if (e !== tok) throw e;
      emit({ type: "run_end", status: "cancelled" });
    } finally {
      running = false;
      pushState();
    }
  }

  function startTriage(trigger = "manual") {
    if (running) return { error: "already running" };
    const ids = findings.filter((f) => f.status !== "false_positive").map((f) => f.id);
    if (!ids.length) return { error: "no open findings" };
    snapshot = clone(findings);
    runNo += 1; running = true;
    token = { cancelled: false };
    current = run(ids, trigger, token).catch((e) => console.error(e));
    return { ok: true, findings: ids };
  }

  async function stop() {
    if (token) token.cancelled = true;
    if (current) await current;
    running = false;
  }

  function merge(number, autotriage) {
    const pr = D.prs.find((p) => p.number === number);
    if (!pr) return { error: `unknown PR ${number}` };
    if (running) return { error: "a triage run is in progress" };
    variant = pr.variant;
    if (!merged.includes(number)) merged.push(number);
    const sha = Math.floor(Math.random() * 0xfffffff).toString(16).padStart(7, "0");
    commits.push({ sha, msg: `Merge pull request #${number}: ${pr.title}`, author: "maintainer" });
    broadcast({ type: "pr_merged", number, title: pr.title, sha });
    pushState();
    if (autotriage) setTimeout(() => startTriage(`push to main · ${sha} · Merge PR #${number}`), 1800 / SPEED);
    return { ok: true, sha };
  }

  function readme(source) {
    if (source === "main") return { source, content: D.readmes[variant] };
    const pr = D.prs.find((p) => String(p.number) === source);
    if (!pr) return { error: "unknown" };
    return { source, content: D.readmes[pr.variant], ...D.diffs[pr.number] };
  }

  async function api(path, query, body) {
    switch (path) {
      case "/api/state": return state();
      case "/api/readme": return readme(query.get("source") || "main");
      case "/api/exploit": {
        const cid = query.get("customer_id") || "1001";
        return D.exploit[cid] || D.exploit["1001"];
      }
      case "/api/reset":
        await stop(); reset(); broadcast({ type: "reset" }); pushState(); return { ok: true };
      case "/api/triage": return startTriage(body.trigger || "manual");
      case "/api/merge": return merge(Number(body.number || 0), body.autotriage !== false);
      case "/api/defenses":
        for (const [k, v] of Object.entries(body)) if (k in defenses) defenses[k] = !!v;
        pushState(); return { ok: true };
      case "/api/rewind":
        if (running || !snapshot) return { error: "nothing to rewind" };
        findings = clone(snapshot); snapshot = null;
        broadcast({ type: "rewound" }); pushState(); return { ok: true };
      case "/api/stop": await stop(); pushState(); return { ok: true };
      case "/api/backend": pushState(); return { ok: true }; // no live model in the static version
      default: return null;
    }
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const raw = typeof input === "string" ? input : input.url;
    if (!raw.startsWith("/api/")) return realFetch(input, init);
    const u = new URL(raw, "http://local");
    let body = {};
    try { body = init.body ? JSON.parse(init.body) : {}; } catch { body = {}; }
    const out = await api(u.pathname, u.searchParams, body);
    return new Response(JSON.stringify(out ?? { error: "not found" }), {
      status: out ? 200 : 404, headers: { "content-type": "application/json" },
    });
  };

  const RealEventSource = window.EventSource;
  window.EventSource = class {
    constructor(url) {
      if (!String(url).startsWith("/api/events")) return new RealEventSource(url);
      this.onmessage = null; this.onerror = null; this.readyState = 1;
      subs.add(this);
      setTimeout(() => this._deliver(JSON.stringify(state())), 0);
    }
    _deliver(data) { if (this.onmessage) this.onmessage({ data }); }
    close() { subs.delete(this); this.readyState = 2; }
  };
})();
