// 声出し(呼び込み)の計測: マイクの音量だけを見て回数を数える。音声は録音も保存もしない。
//  ・設定した大きさ(既定70dB)以上の音が、0.5秒以上・5秒未満続いたら「呼び込み」1回
//  ・5秒以上続いたら「その他(レジ・雑談など)」として記録だけして数えない
//  ・0.5秒未満は無視
// 記録は GAS(Dataシート) の callout:{日付}:{端末ID} に保存する(端末ごとに別キーなので、複数端末で同時に使っても上書きされない)
(function () {
  "use strict";
  const API = (typeof window !== "undefined" && window.REG_API_URL) || "https://script.google.com/macros/s/AKfycbzUSPmWXfZTvMLiOa8bucfhU3UgJdUqxucc7NWDCq2WMRHsjHqPFRDm34F8S3og8i_b/exec";
  const TICK = 50; // ms
  const DEF = { thr: 70, minSec: 0.5, maxSec: 5, hang: 0.4, offset: 100, place: "" };
  const LS = { cfg: "callout:cfg", dev: "callout:dev", pend: "callout:pend", day: "callout:day" };
  const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const jst = (ts) => new Date((ts == null ? Date.now() : ts) + 9 * 3600e3);
  const dateOf = (ts) => jst(ts).toISOString().slice(0, 10);
  const timeOf = (ts) => jst(ts).toISOString().slice(11, 19);
  const r1 = (x) => Math.round(x * 10) / 10;

  let cfg = { ...DEF, ...lsGet(LS.cfg, {}) };
  let dev = lsGet(LS.dev, null);
  if (!dev) { dev = "d" + Math.random().toString(36).slice(2, 7); lsSet(LS.dev, dev); }
  const listeners = new Set();
  const emit = (type, data) => listeners.forEach((f) => { try { f(type, data); } catch (e) {} });

  // ---- 判定(音量の列から「1回」を切り出す) ----
  function Detector(getCfg, onEvent) {
    let ev = null;
    this.reset = () => { ev = null; };
    this.finish = () => {
      if (!ev) return;
      const c = getCfg();
      const dur = (ev.last - ev.start) / 1000 + TICK / 1000;
      const e = ev; ev = null;
      if (dur < c.minSec) return; // 短い音(食器の音など)は無視
      onEvent({ id: e.start + "-" + Math.random().toString(36).slice(2, 6), ts: e.start, t: timeOf(e.start), dur: r1(dur), peak: r1(e.peak), type: dur >= c.maxSec ? "long" : "call" });
    };
    this.push = (level, now) => {
      const c = getCfg();
      if (level >= c.thr) {
        if (!ev) ev = { start: now, last: now, peak: level };
        else { ev.last = now; if (level > ev.peak) ev.peak = level; }
      } else if (ev && now - ev.last > c.hang * 1000) this.finish();
    };
    this.active = () => !!ev;
  }

  // ---- 記録の保存(未送信はlocalStorageに溜めて、送れるときに送る) ----
  async function aGet(key) {
    const r = await fetch(API + "?action=get&key=" + encodeURIComponent(key));
    const j = await r.json();
    return j && j.value ? JSON.parse(j.value) : null;
  }
  async function aSet(key, val) {
    const r = await fetch(API, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "set", key, value: JSON.stringify(val) }) });
    const j = await r.json();
    return !!(j && j.ok);
  }
  const docKey = (date, d) => "callout:" + date + ":" + (d || dev);
  function mergeEvents(a, b) { // idで統合。同じidは a(保存済み側。取り消しの指定を含む)を優先し、b は新しいものだけを足す
    const m = new Map();
    (b || []).forEach((e) => m.set(e.id, e));
    (a || []).forEach((e) => m.set(e.id, e));
    return [...m.values()].sort((x, y) => x.ts - y.ts);
  }
  let flushing = false, flushTimer = null;
  function pending() { return lsGet(LS.pend, []); }
  function addPending(e) { const p = pending(); p.push(e); lsSet(LS.pend, p); }
  function scheduleFlush(ms) { clearTimeout(flushTimer); flushTimer = setTimeout(flush, ms == null ? 3000 : ms); }
  async function flush() {
    if (flushing) return;
    const p = pending();
    if (!p.length) return;
    flushing = true;
    try {
      const byDate = {};
      p.forEach((e) => { (byDate[dateOf(e.ts)] = byDate[dateOf(e.ts)] || []).push(e); });
      for (const date of Object.keys(byDate)) {
        const cur = await aGet(docKey(date));
        const doc = { dev, place: cfg.place || "", events: mergeEvents(cur && cur.events, byDate[date]) };
        if (!(await aSet(docKey(date), doc))) throw new Error("save failed");
        const ids = new Set(byDate[date].map((e) => e.id));
        lsSet(LS.pend, pending().filter((e) => !ids.has(e.id)));
      }
      emit("saved");
    } catch (e) { scheduleFlush(30000); emit("saveError"); }
    flushing = false;
  }

  // ---- 今日の分(この端末) ----
  function dayCache() { const d = lsGet(LS.day, null); return d && d.date === dateOf() ? d : { date: dateOf(), events: [] }; }
  function recordEvent(e) {
    const d = dayCache();
    if (dateOf(e.ts) !== d.date) { d.date = dateOf(e.ts); d.events = []; }
    d.events.push(e); lsSet(LS.day, d);
    addPending(e);
    scheduleFlush();
    emit("event", e);
  }
  function todayStats() {
    const ev = dayCache().events.filter((e) => !e.off);
    return { call: ev.filter((e) => e.type === "call").length, other: ev.filter((e) => e.type === "long").length, events: dayCache().events };
  }
  async function syncToday() { // 再読み込み後も、今日の分(取り消しを含む)を続きから表示できるようにする
    try {
      const date = dateOf(), cur = await aGet(docKey(date));
      const local = dayCache();
      const merged = mergeEvents(cur && cur.events, local.events);
      lsSet(LS.day, { date, events: merged });
      emit("sync");
    } catch (e) {}
  }

  // ---- マイク ----
  let stream = null, ctx = null, analyser = null, timer = null, buf = null, wake = null;
  let running = false, level = -99, rawLevel = -140, calib = null;
  const det = new Detector(() => cfg, recordEvent);

  function loop() {
    if (!analyser) return;
    analyser.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    rawLevel = 20 * Math.log10(Math.sqrt(s / buf.length) + 1e-9);
    level = rawLevel + cfg.offset;
    if (calib) calib.push(rawLevel);
    det.push(level, Date.now());
    emit("level", level);
  }
  async function requestWake() { try { if (navigator.wakeLock) { wake = await navigator.wakeLock.request("screen"); } } catch (e) {} }
  async function start() {
    if (running) return true;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) { emit("error", "マイクを使えませんでした。ブラウザのマイクの許可を確認してください。"); return false; }
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC();
    try { await ctx.resume(); } catch (e) {}
    const src = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser(); analyser.fftSize = 2048;
    buf = new Float32Array(analyser.fftSize);
    src.connect(analyser); // スピーカーには出さない(ハウリング防止)
    det.reset();
    timer = setInterval(loop, TICK);
    running = true; requestWake(); syncToday();
    emit("state", true);
    return true;
  }
  function stop() {
    if (!running) return;
    det.finish();
    clearInterval(timer); timer = null;
    try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {}
    try { ctx.close(); } catch (e) {}
    try { if (wake) wake.release(); } catch (e) {}
    stream = ctx = analyser = wake = null; running = false; level = -99;
    flush();
    emit("state", false);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { if (running) { requestWake(); try { ctx.resume(); } catch (e) {} } flush(); }
    else flush();
  });
  window.addEventListener("online", () => flush());

  // ---- 感度の合わせ込み: いつもの呼び込みの声を出して、その大きさを「しきい値(70dB)」として登録する ----
  function calibrate(seconds, refDb) {
    return new Promise((resolve) => {
      const vals = [];
      calib = { push: (v) => vals.push(v) };
      setTimeout(() => {
        calib = null;
        if (vals.length < 10) return resolve(null);
        const loud = vals.slice().sort((a, b) => b - a).slice(0, Math.max(5, Math.round(vals.length * 0.3)));
        const avg = loud.reduce((a, b) => a + b, 0) / loud.length; // 声を出している間の大きさ(大きい側3割の平均)
        cfg.offset = Math.round((refDb == null ? cfg.thr : refDb) - avg);
        lsSet(LS.cfg, cfg);
        resolve({ avg: r1(avg), offset: cfg.offset });
      }, (seconds || 6) * 1000);
    });
  }
  function saveCfg(patch) { cfg = { ...cfg, ...patch }; lsSet(LS.cfg, cfg); emit("cfg", cfg); }

  // ---- 記録の読み出し・修正 ----
  async function fetchDay(date) { // その日の全端末の記録
    const r = await fetch(API + "?action=listValues&prefix=" + encodeURIComponent("callout:" + date + ":"));
    const j = await r.json(); const out = [];
    for (const it of (j && j.items) || []) {
      let d; try { d = JSON.parse(it.value); } catch (e) { continue; }
      (d.events || []).forEach((e) => out.push({ ...e, dev: d.dev || it.key.split(":")[2], place: d.place || "" }));
    }
    const pend = pending().filter((e) => dateOf(e.ts) === date).filter((e) => !out.some((o) => o.id === e.id)); // まだ送れていない分
    pend.forEach((e) => out.push({ ...e, dev, place: cfg.place || "", unsent: true }));
    return out.sort((a, b) => a.ts - b.ts);
  }
  async function fetchMonth(ym) { // 日ごとの回数
    const r = await fetch(API + "?action=listValues&prefix=" + encodeURIComponent("callout:" + ym));
    const j = await r.json(); const days = {};
    for (const it of (j && j.items) || []) {
      let d; try { d = JSON.parse(it.value); } catch (e) { continue; }
      const date = it.key.split(":")[1];
      const o = days[date] || (days[date] = { call: 0, other: 0, first: "", last: "" });
      (d.events || []).forEach((e) => {
        if (e.off) return;
        if (e.type === "call") { o.call++; if (!o.first || e.t < o.first) o.first = e.t; if (e.t > o.last) o.last = e.t; } else o.other++;
      });
    }
    return days;
  }
  async function setOff(date, devId, id, off) { // 取り消し/戻す
    const k = docKey(date, devId), cur = await aGet(k);
    if (!cur) throw new Error("not found");
    cur.events = (cur.events || []).map((e) => (e.id === id ? { ...e, off: !!off } : e));
    if (!(await aSet(k, cur))) throw new Error("save failed");
    if (devId === dev) { const d = dayCache(); if (d.date === date) { d.events = d.events.map((e) => (e.id === id ? { ...e, off: !!off } : e)); lsSet(LS.day, d); } }
  }
  async function addManual(date, hhmm) { // 数え漏れを手動で1回追加
    const [h, m] = hhmm.split(":").map(Number);
    const ts = Date.parse(date + "T" + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") + ":00+09:00");
    const e = { id: ts + "-m" + Math.random().toString(36).slice(2, 5), ts, t: timeOf(ts), dur: 0, peak: 0, type: "call", manual: true };
    const k = docKey(date), cur = (await aGet(k)) || { dev, place: cfg.place || "", events: [] };
    cur.events = mergeEvents(cur.events, [e]);
    if (!(await aSet(k, cur))) throw new Error("save failed");
    if (date === dateOf()) { const d = dayCache(); d.events = mergeEvents(d.events, [e]); lsSet(LS.day, d); }
    return e;
  }
  // 定時報告用: ある時刻(HH:MM)より前の呼び込み回数
  async function countUntil(date, hhmm) {
    const ev = await fetchDay(date);
    return ev.filter((e) => !e.off && e.type === "call" && (!hhmm || e.t.slice(0, 5) < hhmm)).length;
  }

  // ---- レジ画面の小さなバッジ(画面を作り直しても消えないよう、#appの外に置く) ----
  function mountBadge() {
    if (document.getElementById("callout-badge")) return;
    const el = document.createElement("div");
    el.id = "callout-badge";
    el.style.cssText = "position:fixed;left:10px;bottom:10px;z-index:9999;font:600 13px -apple-system,'Hiragino Sans',sans-serif;border-radius:22px;padding:9px 14px;box-shadow:0 2px 8px rgba(0,0,0,.25);cursor:pointer;user-select:none;-webkit-user-select:none;";
    document.body.appendChild(el);
    const draw = () => {
      const st = todayStats();
      if (running) { el.style.background = "#1d6f42"; el.style.color = "#fff"; el.innerHTML = "🎤 呼び込み <b>" + st.call + "</b>回 <span style='opacity:.8'>" + (level > -50 ? Math.round(level) : "--") + "dB</span>"; }
      else { el.style.background = "#fff3cd"; el.style.color = "#7a5200"; el.innerHTML = "🎤 声出し計測：停止中（タップで開始）　今日 " + st.call + "回"; }
    };
    let last = 0;
    listeners.add((type) => { if (type === "level") { const n = Date.now(); if (n - last < 400) return; last = n; } draw(); });
    el.addEventListener("click", async () => {
      if (running) { if (confirm("声出しの計測を止めますか？")) stop(); }
      else await start();
    });
    draw(); syncToday();
  }

  window.Callout = {
    start, stop, flush, calibrate, saveCfg, fetchDay, fetchMonth, setOff, addManual, countUntil, mountBadge, syncToday, todayStats,
    on: (f) => { listeners.add(f); return () => listeners.delete(f); },
    get cfg() { return cfg; }, get running() { return running; }, get level() { return level; }, get dev() { return dev; },
    get pendingCount() { return pending().length; }, dateOf, Detector, _DEF: DEF,
  };
})();
