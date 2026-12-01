// =====================================================================
//  レジ締め(売上報告) — index.html から読み込まれます
//  レジの会計データから 総売上・粗利・商品点数・ドリンク比率・平均提供時間 を自動計算。
//  現金の数え入力 → レジ金差異 → LINE用の文面を作ってコピー。
//  ※人件費・予算判定(打刻・シフト連携)は次の段階で追加します。
// =====================================================================
(function () {
  const C = { date: null, loaded: null, f: {}, carry: { prevRest: 0, cumBank: 0, cumBankDetail: { 10000: 0, 5000: 0, 1000: 0 } }, saved: false };
  const BANK = [10000, 5000, 1000];
  const REST = [5000, 1000, 500, 100, 50];
  const n = (v) => Math.max(0, Math.floor(Number(v) || 0));
  const WD = ["日", "月", "火", "水", "木", "金", "土"];

  function dateInfo(d) { const x = new Date(d + "T00:00:00"); return { m: x.getMonth() + 1, d: x.getDate(), w: WD[x.getDay()], dow: x.getDay() }; }
  function prevDate(d) { const x = new Date(d + "T00:00:00"); x.setDate(x.getDate() - 1); return ymd(x); }

  async function loadDay(d) {
    C.date = d; C.loaded = false; C.f = {}; C.saved = false;
    const cl = await Store.getDoc("closings", d);
    const prev = await Store.getDoc("closings", prevDate(d));
    const di = dateInfo(d);
    // 累計銀行入金は 月曜・金曜 にリセット
    const resetDay = di.dow === 1 || di.dow === 5;
    const pBank = (prev && prev.cumBank) || 0;
    const pDet = (prev && prev.cumBankDetail) || { 10000: 0, 5000: 0, 1000: 0 };
    C.carry = {
      prevRest: prev ? prev.restTotal || 0 : Number(lsGet("reg_lastRest", "0")) || 0,
      cumBankBase: resetDay ? 0 : pBank,
      cumDetBase: resetDay ? { 10000: 0, 5000: 0, 1000: 0 } : pDet,
    };
    if (cl) C.f = cl.form || {};
    C.loaded = true; C.saved = !!cl;
    render();
  }

  function dayOrders(d) {
    const src = d === state.today ? state.orders : (d === state.histDate ? state.histOrders : []);
    return src.filter((o) => !o.voided);
  }

  function calc() {
    const f = C.f, orders = dayOrders(C.date);
    let sales = 0, profit = 0, servSum = 0, servCnt = 0, over20 = 0;
    const prod = {};
    orders.forEach((o) => {
      const t = orderTotals(o);
      sales += t.incl; profit += t.excl - t.cost;
      (o.items || []).forEach((i) => { prod[i.name] = (prod[i.name] || 0) + i.qty; });
      if (o.servedAt) { const m = (o.servedAt - o.paidAt) / 60000; servSum += m; servCnt++; if (m >= 20) over20++; }
    });
    const pcat = {};
    state.products.forEach((p) => { pcat[p.name] = p.category; });
    let sand = 0, drink = 0;
    Object.keys(prod).forEach((k) => { if (pcat[k] === "サンド") sand += prod[k]; else if (pcat[k] === "ドリンク") drink += prod[k]; });
    const bank = BANK.reduce((a, k) => a + k * n(f["b" + k]), 0);
    const rest = REST.reduce((a, k) => a + k * n(f["r" + k]), 0);
    const bar = n(f.bar);
    const cashSales = orders.filter((o) => o.method === "cash").reduce((a, o) => a + orderTotals(o).incl, 0);
    // 差異 = (実際の現金 = 銀行入金 + 残り金) − (前日残り + 現金売上)
    const diff = bank + rest - (C.carry.prevRest + cashSales);
    const cumBank = (C.carry.cumBankBase || 0) + bank;
    const cumDet = {}; BANK.forEach((k) => { cumDet[k] = ((C.carry.cumDetBase || {})[k] || 0) + n(f["b" + k]); });
    return { orders, sales, profit, prod, sand, drink, bank, rest, bar, cashSales, diff, cumBank, cumDet, avgServe: servCnt ? servSum / servCnt : null, over20, servCnt };
  }

  function reportText(r) {
    const di = dateInfo(C.date), f = C.f;
    const ratio = r.drink ? (r.sand / r.drink * 100).toFixed(1) : "-";
    const lines = [];
    lines.push(`${di.m}/${di.d}(${di.w}) 売上報告`, `担当:${f.staff || ""}`, "");
    lines.push(`総売上 ${yen(r.sales)}`, `粗利総額 ${yen(Math.round(r.profit))}`, "");
    lines.push(`昨日レジ残り金 ${yen(C.carry.prevRest)}`, "");
    lines.push(`本日銀行入金 ${yen(r.bank)}`);
    BANK.forEach((k) => { if (n(f["b" + k])) lines.push(`${k === 10000 ? "1万円札" : k + "円札"} ${n(f["b" + k])}枚`); });
    lines.push("", `本日レジ残り金合計 ${yen(r.rest)}`);
    REST.forEach((k) => lines.push(`${k}円${k >= 1000 ? "札" : "玉"} ${n(f["r" + k])}${k >= 1000 ? "枚" : "枚"}`));
    lines.push("", `100円棒銀 残り本数 ${r.bar}本`, "", `レジ金差異 ${yen(r.diff)}`, "");
    lines.push(`累計銀行入金 ${yen(r.cumBank)}`);
    BANK.forEach((k) => lines.push(`${k === 10000 ? "1万円札" : k + "円札"} ${r.cumDet[k]}枚`));
    lines.push("", "商品点数");
    Object.keys(r.prod).sort((a, b) => r.prod[b] - r.prod[a]).forEach((k) => lines.push(`${k} ${r.prod[k]}個`));
    lines.push("", `ドリンク比率 = サンド系${r.sand}個 / ドリンク系${r.drink}個 = ${ratio}%`);
    if (r.avgServe != null) lines.push("", `平均提供時間 ${r.avgServe.toFixed(1)}分（20分以上 ${r.over20}件）`);
    if (f.soldout) lines.push(`売切: ${f.soldout}`);
    if (f.note) lines.push("", f.note);
    return lines.join("\n");
  }

  window.cfSet = (k, v) => { C.f[k] = v; C.saved = false; refresh(); };
  window.cfDate = (d) => { loadDay(d); };
  function refresh() { const el = document.getElementById("cl-out"); if (el) el.innerHTML = outHtml(calc()); }
  function outHtml(r) {
    return `<div class="sumline"><span>総売上（税込）</span><b>${yen(r.sales)}</b></div>
      <div class="sumline"><span>粗利総額（税抜売上−原価）</span><b>${yen(Math.round(r.profit))}</b></div>
      <div class="sumline"><span>現金売上</span><b>${yen(r.cashSales)}</b></div>
      <div class="sumline"><span>銀行入金 / レジ残り</span><b>${yen(r.bank)} / ${yen(r.rest)}</b></div>
      <div class="sumline"><span>レジ金差異</span><b style="color:${r.diff === 0 ? "var(--green)" : "var(--red)"}">${yen(r.diff)}</b></div>
      <div class="sumline"><span>ドリンク比率</span><b>サンド${r.sand} / ドリンク${r.drink}</b></div>
      <div class="sumline"><span>平均提供時間</span><b>${r.avgServe == null ? "-" : r.avgServe.toFixed(1) + "分"}（20分以上 ${r.over20}件）</b></div>`;
  }
  const cnt = (id, label, key) => `<div><label class="field" style="margin-top:6px">${label}</label><input class="inp" type="number" inputmode="numeric" value="${C.f[key] || ""}" oninput="cfSet('${key}',this.value)" placeholder="0" /></div>`;

  window.cfCopy = async () => {
    const t = reportText(calc());
    try { await navigator.clipboard.writeText(t); toast("コピーしました。LINEに貼り付けてください", null, 3000); }
    catch (e) { showModal(`<h3>報告文</h3><textarea class="inp" style="height:300px" readonly>${esc(t)}</textarea><div class="row-btns" style="margin-top:10px"><button class="btn pri" onclick="closeModal()">閉じる</button></div>`); }
  };
  window.cfSave = () => {
    const r = calc();
    Store.set("closings", C.date, { date: C.date, form: C.f, sales: r.sales, profit: Math.round(r.profit), restTotal: r.rest, bankToday: r.bank,
      cumBank: r.cumBank, cumBankDetail: r.cumDet, diff: r.diff, avgServe: r.avgServe, over20: r.over20, sand: r.sand, drink: r.drink, savedAt: Date.now() });
    lsSet("reg_lastRest", String(r.rest));
    C.saved = true; toast("レジ締めを保存しました（翌日の「昨日レジ残り金」に引き継がれます）", null, 3500); render();
  };

  window.viewClose = function () {
    if (C.date === null || (C.date !== state.histDate && C.date !== state.today)) {
      // 締める日の注文を購読できるよう、日付を合わせる
      if (C.date === null) { C.date = state.today; setTimeout(() => loadDay(state.today), 0); }
    }
    if (!C.loaded) return `<div class="topbar"><button class="pill" onclick="go('board')">‹ 戻る</button><div class="title">レジ締め</div><span style="width:70px"></span></div><div class="center-wrap note">読み込み中…</div>`;
    const r = calc();
    return `
      <div class="topbar"><button class="pill" onclick="go('board')">‹ 戻る</button><div class="title">レジ締め</div>${syncChips()}</div>
      <div class="list-wrap">
        <div class="panel" style="margin-bottom:10px">
          <div class="grid2"><div><label class="field" style="margin-top:0">日付</label><input class="inp" type="date" value="${C.date}" onchange="state.histDate=this.value;subscribeHist();cfDate(this.value)" /></div>
            <div><label class="field" style="margin-top:0">担当</label><input class="inp" value="${esc(C.f.staff || "")}" oninput="cfSet('staff',this.value)" /></div></div>
        </div>
        <div class="panel" style="margin-bottom:10px"><b>レジの集計（自動）</b><div id="cl-out" style="margin-top:6px">${outHtml(r)}</div>
          <div class="note" style="margin-top:6px">昨日レジ残り金 ${yen(C.carry.prevRest)}　／　累計銀行入金（月・金でリセット）${yen(r.cumBank)}</div></div>
        <div class="panel" style="margin-bottom:10px"><b>本日の銀行入金（枚数）</b><div class="grid2" style="grid-template-columns:repeat(3,1fr)">${cnt("", "1万円札", "b10000")}${cnt("", "5千円札", "b5000")}${cnt("", "千円札", "b1000")}</div></div>
        <div class="panel" style="margin-bottom:10px"><b>本日のレジ残り金（枚数）</b><div class="grid2" style="grid-template-columns:repeat(3,1fr)">${cnt("", "5千円札", "r5000")}${cnt("", "千円札", "r1000")}${cnt("", "500円玉", "r500")}${cnt("", "100円玉", "r100")}${cnt("", "50円玉", "r50")}${cnt("", "100円棒銀(本)", "bar")}</div></div>
        <div class="panel" style="margin-bottom:10px"><label class="field" style="margin-top:0">売切・特記事項（任意）</label><input class="inp" value="${esc(C.f.soldout || "")}" placeholder="売切" oninput="cfSet('soldout',this.value)" />
          <textarea class="inp" style="height:70px;margin-top:8px" placeholder="メモ" oninput="cfSet('note',this.value)">${esc(C.f.note || "")}</textarea></div>
        <div class="row-btns" style="margin-bottom:30px"><button class="btn pri" onclick="cfSave()">${C.saved ? "✓ 保存済み（再保存）" : "レジ締めを保存"}</button><button class="btn" style="flex:1" onclick="cfCopy()">LINE用の文面をコピー</button></div>
      </div>`;
  };
  // 日付を切り替えたら、その日の会計を購読
  const _orig = window.go;
  window.go = function (v) { if (v === "close") { C.date = null; C.loaded = false; state.histDate = state.today; subscribeHist(); } _orig(v); };
})();
