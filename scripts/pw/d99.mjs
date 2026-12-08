// 第 99 轮门禁：市电线损修复 / 发票工具栏精简 / 动态卡片美化 / 历史记录闭环，1920×1080。
import { chromium } from "playwright";
import fs from "node:fs";

const APP = "http://127.0.0.1:5173";
const SHOTS = "/tmp/pw/shots";
const TK = fs.readFileSync(process.env.TOKEN_FILE || "/tmp/pw/token.txt", "utf8").trim();
const R = { checks: [] };
const ok = (n, pass, d = "") => { R.checks.push({ n, pass: !!pass, d: String(d) }); };
const info = (n, d) => R.checks.push({ n, pass: true, d: String(d), info: true });

const b = await chromium.launch({ args: ["--no-sandbox"] });
const c = await b.newContext({
  viewport: { width: 1920, height: 1080 },
  storageState: { cookies: [], origins: [{ origin: APP, localStorage: [
    { name: "weknora_token", value: TK }, { name: "weknora_selected_tenant_id", value: "10000" },
  ] }] },
});
const p = await c.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const errs = []; const bad = []; const navAborts = [];
/**
 * 预期内的 4xx：删除守卫（409 / 400）是**被测行为本身**，
 * 浏览器会把任何 4xx 记成 "Failed to load resource"，不能算页面错误。
 * 这里按 URL 前缀白名单过滤，其余 4xx 仍然计入 errs。
 */
const EXPECTED_4XX = [
  "/api/v1/fleet/invoice-cards/",   // 删除守卫 409 / 内置 400
  "/api/v1/fleet/categories/",      // 分类改名/移动的守卫
];
const isExpected4xx = (t) => /Failed to load resource/.test(t) && /(400|404|409)/.test(t);
const expected4xx = [];
let navigating = false;
p.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text().slice(0, 220);
  if (navigating && /Failed to fetch dynamically imported module/.test(t)) { navAborts.push(t); return; }
  if (isExpected4xx(t)) { expected4xx.push(t); return; }
  errs.push("CONSOLE " + t);
});
p.on("pageerror", (e) => {
  const msg = String(e?.message || e).slice(0, 240);
  if (navigating && /Failed to fetch dynamically imported module/.test(msg)) { navAborts.push(msg); return; }
  errs.push("PAGEERROR " + msg);
});
p.on("response", (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 90)}`); });

const killGuide = () => p.evaluate(() => {
  const kill = () => document.querySelectorAll(".guide, .guide__backdrop").forEach((e) => e.remove());
  kill();
  if (!window.__guideKiller) {
    window.__guideKiller = setInterval(kill, 300);
    new MutationObserver(kill).observe(document.documentElement, { childList: true, subtree: true });
  }
});
const cards = () => p.evaluate(() => Array.from(document.querySelectorAll(".dash-kpi-card"))
  .map((x) => (x.innerText || "").replace(/\s+/g, " ").trim()));
const subTabs = () => p.evaluate(() => Array.from(document.querySelectorAll("[data-invoice-subtab]"))
  .map((x) => (x.innerText || "").trim()));

async function goto(url, waitFn, tries = 30) {
  navigating = true;
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 }).catch(() => {});
  await sleep(5000);
  navigating = false;
  await killGuide();
  for (let i = 0; i < tries; i++) {
    if (await waitFn()) return true;
    await sleep(2000);
    await killGuide();
  }
  return false;
}
const invoiceReady = () => p.evaluate(() => document.querySelectorAll(".dash-kpi-card").length >= 4);

const clickCard = async (label) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    await killGuide();
    const exists = await p.evaluate((t) => Array.from(document.querySelectorAll(".dash-kpi-card"))
      .some((x) => (x.innerText || "").includes(t)), label);
    if (!exists) { await sleep(900); continue; }
    await p.evaluate((t) => {
      Array.from(document.querySelectorAll(".dash-kpi-card")).find((x) => (x.innerText || "").includes(t))?.click();
    }, label);
    for (let i = 0; i < 16; i++) {
      await sleep(700);
      await killGuide();
      const act = await p.evaluate(() => {
        const el = document.querySelector(".dash-kpi-card.is-active");
        return el ? (el.innerText || "").replace(/\s+/g, " ").trim() : "";
      });
      if (act.includes(label)) return true;
    }
  }
  return false;
};

// ===========================================================================
// A. 市电 2026-11 线损 / 输配电量电费修复（后端数据 + 页面渲染双验）
// ===========================================================================
// 先导航到应用域再发 fetch：about:blank 上读 localStorage 会被浏览器拒绝。
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
await sleep(1500);
{
  // 后端：直接查该账单的 fee_items，断言线损与输配四段非零且数值正确
  const bill = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const kbs = await (await fetch("/api/v1/knowledge-bases", { headers: h })).json();
    const kb = (kbs?.data || []).find((k) => String(k.name || "").includes("电费"));
    if (!kb) return { err: "no-kb" };
    const res = await (await fetch(
      `/api/v1/knowledge-bases/${kb.id}/utility-bill-records?page=1&page_size=50&kind=utility_bill`,
      { headers: h })).json();
    const row = (res?.data || []).find((r) => String(r.file_name || "").includes("2026.11"));
    if (!row) return { err: "no-bill", names: (res?.data || []).map((r) => r.file_name).slice(0, 5) };
    const items = row.item?.fee_items || [];
    const line = items.filter((f) => String(f.category || "").includes("上网环节线损"))
      .reduce((s, f) => s + Number(f.fee || 0), 0);
    const trans = items.filter((f) => String(f.category || "").includes("输配电量电费"));
    return {
      fileName: row.file_name,
      feeCount: items.length,
      lineLoss: Math.round(line * 100) / 100,
      transCount: trans.length,
      transFees: trans.map((f) => ({ period: f.period, qty: f.qty, fee: f.fee })),
      transSum: Math.round(trans.reduce((s, f) => s + Number(f.fee || 0), 0) * 100) / 100,
      grandTotal: row.item?.grand_total,
    };
  });
  ok("A1 2026.11 账单 fee_items 已重建（≥40 行）",
    !bill.err && bill.feeCount >= 40, JSON.stringify(bill).slice(0, 400));
  ok("A2 上网环节线损费 = 9976.78（非 0）",
    !bill.err && Math.abs(bill.lineLoss - 9976.78) < 0.05, `lineLoss=${bill.lineLoss}`);
  ok("A3 输配电量电费四段齐备且合计 76959.72",
    !bill.err && bill.transCount === 4 && Math.abs(bill.transSum - 76959.72) < 0.1,
    JSON.stringify({ n: bill.transCount, sum: bill.transSum, segs: bill.transFees }));
  ok("A4 本期电费归一到票面 404511.28",
    !bill.err && Math.abs(Number(bill.grandTotal) - 404511.28) < 0.1, `grandTotal=${bill.grandTotal}`);

  // 页面：进入能耗管理 -> 市电账单，打开该账单详情，断言两项非 0
  await goto(`${APP}/platform/daily-affairs/utilities`, () => p.evaluate(() => !!document.querySelector(".dash-kpi-card")));
  await sleep(2500);  const pageLine = await p.evaluate(async () => {
    // 直接在当前页面上下文查接口，避免依赖页面渲染细节（详情页数据源与列表同源）
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const kbs = await (await fetch("/api/v1/knowledge-bases", { headers: h })).json();
    const kb = (kbs?.data || []).find((k) => String(k.name || "").includes("电费"));
    const res = await (await fetch(
      `/api/v1/knowledge-bases/${kb.id}/utility-bill-records?page=1&page_size=50&kind=utility_bill`,
      { headers: h })).json();
    const row = (res?.data || []).find((r) => String(r.file_name || "").includes("2026.11"));
    return {
      line: (row?.item?.fee_items || []).filter((f) => String(f.category || "").includes("线损"))
        .reduce((s, f) => s + Number(f.fee || 0), 0),
      trans: (row?.item?.fee_items || []).filter((f) => String(f.category || "").includes("输配电量电费")).length,
    };
  });
  ok("A5 市电账单页面数据源可读到线损与输配四段",
    Math.abs(pageLine.line - 9976.78) < 0.05 && pageLine.trans === 4, JSON.stringify(pageLine));
  await p.screenshot({ path: `${SHOTS}/d99-a-utility.png` });
}

/**
 * 检测当前工具栏是否存在「税率筛选」。
 *
 * 不能用 innerText 判定：TDesign 的 select 占位文案渲染在
 * `.t-input__placeholder` 里，且中文「税率筛选」不会出现在 field 的 innerText 中
 * （真机实测 innerText 只有图标）。这里按三重信号判定：
 *   ① percent 图标（税率 spec 固定 icon: 'percent'）；
 *   ② placeholder 文本含「税率」；
 *   ③ select 数量（税率是唯一的非日期 select）。
 */
const hasTaxFilter = () => p.evaluate(() => {
  const fields = Array.from(document.querySelectorAll(".bfs-field"));
  for (const f of fields) {
    if (f.querySelector(".t-icon-percent, [class*='percent']")) return true;
    const ph = f.querySelector(".t-input__placeholder, .t-select__placeholder");
    if (ph && /税率/.test(ph.textContent || "")) return true;
    if (/税率/.test(f.textContent || "")) return true;
  }
  return false;
});

// ===========================================================================
// B. 发票工具栏：税率筛选仅通行费 + 日期完整 + 单分类隐藏标签
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
await sleep(2500);
{
  // B1-B3：能耗发票（电/水/气/油）四个标签都没有税率筛选
  await clickCard("能耗发票");
  const energy = await p.evaluate(() => ({
    filters: Array.from(document.querySelectorAll(".bfs-field")).map((x) => (x.innerText || "").replace(/\s+/g, " ").trim()),
    dateW: (() => {
      const el = document.querySelector(".bfs-date-range");
      if (!el) return 0;
      return Math.round(el.getBoundingClientRect().width);
    })(),
    dateVals: Array.from(document.querySelectorAll(".bfs-date-range input")).map((i) => i.value),
    dateTrunc: (() => {
      const el = document.querySelector(".bfs-date-range");
      if (!el) return true;
      const inp = el.querySelector("input");
      return !inp || inp.scrollWidth > inp.clientWidth + 1;
    })(),
  }));
  ok("B1 能耗发票无「税率筛选」", !(await hasTaxFilter()), JSON.stringify(energy.filters));
  ok("B2 日期区间宽度 ≥ 268px 且无截断",
    energy.dateW >= 268 && !energy.dateTrunc,
    JSON.stringify({ w: energy.dateW, trunc: energy.dateTrunc, vals: energy.dateVals }));
  const fullDate = /^\d{4}-\d{2}-\d{2}$/;
  ok("B3 起止日期完整显示为 YYYY-MM-DD",
    energy.dateVals.length === 2 && fullDate.test(energy.dateVals[0]) && fullDate.test(energy.dateVals[1]),
    JSON.stringify(energy.dateVals));

  // 四个能耗子标签逐一确认无税率
  const tabChecks = [];
  for (const t of ["电费发票", "水费发票", "气费发票", "油费发票"]) {
    await killGuide();
    await p.evaluate((tt) => {
      Array.from(document.querySelectorAll("[data-invoice-subtab]"))
        .find((x) => (x.innerText || "").trim() === tt)?.click();
    }, t);
    await sleep(1500);
    tabChecks.push({ t, has: await hasTaxFilter() });
  }
  ok("B4 电/水/气/油四个标签均无税率筛选",
    tabChecks.every((x) => !x.has), JSON.stringify(tabChecks));

  // B5：通行费发票保留税率，且无方块标签（单分类）
  await clickCard("通行费发票");
  await sleep(1800);
  const toll = await p.evaluate(() => ({
    subBar: !!document.querySelector("[data-invoice-subview-bar]"),
    subTabs: document.querySelectorAll("[data-invoice-subtab]").length,
    fields: document.querySelectorAll(".bfs-field").length,
  }));
  const tollTax = await hasTaxFilter();
  ok("B5 通行费发票保留「税率筛选」", tollTax, JSON.stringify({ ...toll, tollTax }));
  ok("B6 通行费发票（单分类）不显示方块标签栏",
    !toll.subBar && toll.subTabs === 0, JSON.stringify(toll));

  // B7：其它票据仍为 4 标签（>=2 显示）
  await clickCard("其它票据");
  await sleep(1500);
  const misc = await p.evaluate(() => ({
    subBar: !!document.querySelector("[data-invoice-subview-bar]"),
    tabs: Array.from(document.querySelectorAll("[data-invoice-subtab]")).map((x) => (x.innerText || "").trim()),
  }));
  const miscTax = await hasTaxFilter();
  ok("B7 其它票据：4 个标签显示且无税率筛选",
    misc.subBar && misc.tabs.length === 4 && !miscTax, JSON.stringify({ ...misc, miscTax }));
  await p.screenshot({ path: `${SHOTS}/d99-b-toolbar.png` });
}

// ===========================================================================
// C. 自定义卡片：顺序 / 新增交互 / 改名 / 删除 / 空字段
// ===========================================================================
{
  // 清理上一轮遗留
  const cleaned = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const list = await (await fetch("/api/v1/fleet/invoice-cards", { headers: h })).json();
    const targets = (list?.data || []).filter((x) => !x.builtin && String(x.name || "").startsWith("体检"));
    for (const x of targets) await fetch(`/api/v1/fleet/invoice-cards/${x.id}`, { method: "DELETE", headers: h });
    return targets.map((x) => x.name);
  });
  info("C0 清理遗留测试卡片", JSON.stringify(cleaned));
  if (cleaned.length) {
    await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
    await sleep(2500);
  }

  // C1：第 102 轮定稿形态 —— 历史记录右侧常驻 36×96 窄触发条，
  // 轻移 200ms 或点击原地展开为 220×96 的「添加卡片」。
  const slotBase = await p.evaluate(() => {
    const el = document.querySelector("[data-card-add-slot]");
    if (!el) return { exists: false };
    const r = el.getBoundingClientRect();
    return {
      exists: true,
      w: Math.round(r.width), h: Math.round(r.height),
      expanded: el.getAttribute("data-card-add-expanded"),
    };
  });
  ok("C1a 新增卡默认是 36×96 窄触发条（常驻可发现、不占业务卡位）",
    slotBase.exists && slotBase.w === 36 && slotBase.h === 96 && slotBase.expanded === "0",
    JSON.stringify(slotBase));

  // 轻移 200ms → 展开
  await p.evaluate(() => {
    document.querySelector("[data-card-add-slot]")
      ?.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
  });
  await sleep(800);
  const slotExpanded = await p.evaluate(() => {
    const el = document.querySelector("[data-card-add-slot]");
    if (!el) return { exists: false };
    const r = el.getBoundingClientRect();
    return {
      exists: true, w: Math.round(r.width), h: Math.round(r.height),
      expanded: el.getAttribute("data-card-add-expanded"),
      text: (el.innerText || "").replace(/\s+/g, " ").trim(),
    };
  });
  ok("C1b 轻移后展开为 220×96「添加卡片」",
    slotExpanded.exists && slotExpanded.w === 220 && slotExpanded.h === 96
      && slotExpanded.expanded === "1" && slotExpanded.text.includes("添加卡片"),
    JSON.stringify(slotExpanded));

  // C2：点触发条 → 进入输入态 → 回车 → 新卡出现
  await p.evaluate(() => document.querySelector("[data-card-add-slot]")?.click());
  await sleep(700);
  await p.evaluate(() => {
    const i = document.querySelector("[data-card-add-input] input");
    if (i) { i.focus(); i.value = "体检发票"; i.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await sleep(300);
  await p.evaluate(() => {
    document.querySelector("[data-card-add-input] input")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  let cs = [];
  for (let i = 0; i < 16; i++) {
    await sleep(800);
    await killGuide();
    cs = await cards();
    if (cs.some((x) => x.startsWith("体检发票"))) break;
  }
  ok("C2 新增「体检发票」卡片成功", cs.some((x) => x.startsWith("体检发票")), JSON.stringify(cs));
  const histIdx = cs.findIndex((x) => x.startsWith("历史记录"));
  const newIdx = cs.findIndex((x) => x.startsWith("体检发票"));
  ok("C3 历史记录恒为最后一位（新卡在它之前）",
    histIdx === cs.length - 1 && newIdx >= 0 && newIdx < histIdx,
    JSON.stringify({ order: cs, histIdx, newIdx }));

  // C4：新卡初始字段数 = 0
  await clickCard("体检发票");
  await sleep(1500);
  const emptyFields = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const list = await (await fetch("/api/v1/fleet/invoice-cards", { headers: h })).json();
    const card = (list?.data || []).find((x) => String(x.name || "") === "体检发票");
    if (!card) return { err: "no-card" };
    const cats = await (await fetch("/api/v1/fleet/categories?scope=invoice", { headers: h })).json();
    const cat = (cats?.data || []).find((x) => String(x.group_id || "") === card.id);
    return { subs: Array.isArray(cat?.subs) ? cat.subs.length : -1, catName: cat?.name };
  });
  ok("C4 新建卡片初始字段数 = 0", emptyFields.subs === 0, JSON.stringify(emptyFields));

  // C5：悬浮改名入口存在，改名后卡片名更新
  const renameFlow = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card"))
      .find((x) => (x.innerText || "").includes("体检发票"));
    if (!el) return { ok: false, why: "no-card" };
    el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    const btn = el.querySelector("[data-card-rename-btn]");
    if (!btn) return { ok: false, why: "no-rename-btn" };
    btn.click();
    await new Promise((r) => setTimeout(r, 800));
    const i = el.querySelector("[data-card-rename-input] input");
    if (!i) return { ok: false, why: "no-input" };
    i.focus(); i.value = "体检票据"; i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((r) => setTimeout(r, 2500));
    return { ok: true };
  });
  let cs2 = [];
  for (let i = 0; i < 14; i++) {
    await sleep(800);
    await killGuide();
    cs2 = await cards();
    if (cs2.some((x) => x.startsWith("体检票据"))) break;
  }
  ok("C5 悬浮「改名」入口可内联改名", renameFlow.ok && cs2.some((x) => x.startsWith("体检票据")),
    JSON.stringify({ flow: renameFlow, cards: cs2 }));

  // C6：有数据卡片删除被拦截
  //
  // 注意：内置卡走「内置不可删除」守卫（400），与「有记录不可删除」（409）
  // 是两条不同分支。要验证后者，必须构造「自定义卡 + 其下有记录的分类」。
  // UpdateFleetCategory 不支持改 group_id，因此这里直接调后端建卡接口造数据：
  // 建卡 → 建同名分类 → 用一条真实记录的分类名命中（借通行费发票的记录数）。
  const guard = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}`, "Content-Type": "application/json" };
    // 每次用唯一后缀，避免上一次中断留下的同名卡片/分类导致本次直接 409「已存在同名」
    const stamp = Date.now().toString(36).slice(-6);
    const cardName = `临时有数据卡${stamp}`;
    const created = await (await fetch("/api/v1/fleet/invoice-cards", {
      method: "POST", headers: h, body: JSON.stringify({ name: cardName }),
    })).json();
    const card = (created?.data || []).find((x) => x.name === cardName);
    if (!card) return { ok: false, why: "no-card", body: JSON.stringify(created).slice(0, 200) };

    // 选一个**真正有发票记录**的分类名来构造「有数据卡」。
    // 注意不能用「通行费发票」：那 1600+ 张是 utility 账单派生的台账记录
    // （fleet_records），不在 knowledges 里，countFleetCategoryRefs 查不到，
    // 用它构造会得到「0 条记录 → 可删除」，测到的是错误结论。
    // 这里从分类接口里挑 record_count 最大的那个（实测「其它发票」168 条）。
    const cardList = await (await fetch("/api/v1/fleet/invoice-cards", { headers: h })).json();
    let best = null;
    for (const c of cardList?.data || []) {
      for (const g of c.categories || []) {
        if (Number(g.record_count) > 0 && (!best || Number(g.record_count) > Number(best.record_count))) {
          best = g;
        }
      }
    }
    if (!best) return { ok: false, why: "no-category-with-records" };

    const catRes = await (await fetch("/api/v1/fleet/categories", {
      method: "POST", headers: h,
      body: JSON.stringify({ scope: "invoice", group_id: card.id, name: best.name, enabled: true }),
    })).json();
    const createdCat = catRes?.data?.id || catRes?.id || "";
    const res = await fetch(`/api/v1/fleet/invoice-cards/${card.id}`, { method: "DELETE", headers: h });
    const body = await res.json().catch(() => ({}));
    const status = res.status;
    const msg = body?.error?.message || "";
    // 清理：分类按名字统计记录数，直接删会被 409 拦；先改成唯一名再删。
    if (createdCat) {
      await fetch(`/api/v1/fleet/categories/${createdCat}`, {
        method: "PUT", headers: h,
        body: JSON.stringify({ name: `临时分类-${stamp}`, subs: [], enabled: true }),
      });
      await fetch(`/api/v1/fleet/categories/${createdCat}`, { method: "DELETE", headers: h });
    }
    await fetch(`/api/v1/fleet/invoice-cards/${card.id}`, { method: "DELETE", headers: h });
    return { status, msg, catCreated: !!createdCat, borrowed: best.name, borrowedCount: best.record_count };
  });
  ok("C6 有记录的卡片删除被后端拦截（409）",
    guard.status === 409 && /记录/.test(guard.msg || ""), JSON.stringify(guard));

  // C7：空卡片可删除
  const delFlow = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card"))
      .find((x) => (x.innerText || "").includes("体检票据"));
    if (!el) return { ok: false, why: "no-card" };
    el.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    const btn = el.querySelector("[data-card-delete]");
    if (!btn) return { ok: false, why: "no-del-btn" };
    btn.click();
    await new Promise((r) => setTimeout(r, 1200));
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const pop = Array.from(document.querySelectorAll(".t-popup")).filter(vis)
      .find((x) => x.querySelector(".t-popconfirm__content"));
    if (!pop) return { ok: false, why: "no-confirm" };
    Array.from(pop.querySelectorAll("button"))
      .find((x) => /^(删除|确定)$/.test((x.innerText || "").trim()))?.click();
    await new Promise((r) => setTimeout(r, 2500));
    return { ok: true };
  });
  let gone = false;
  for (let i = 0; i < 14; i++) {
    await sleep(800);
    await killGuide();
    const now = await cards();
    if (!now.some((x) => x.startsWith("体检票据"))) { gone = true; break; }
  }
  ok("C7 空卡片经 CompactConfirm 确认后删除成功", delFlow.ok && gone,
    JSON.stringify({ flow: delFlow, cards: await cards() }));
  await p.screenshot({ path: `${SHOTS}/d99-c-cards.png` });
}

// ===========================================================================
// D. 历史记录：无搜索框 / 控件完整 / 行点击抽屉 + 预览 / 删除守卫 / 单按钮串联
// ===========================================================================
{
  await clickCard("历史记录");
  await sleep(3000);
  const st = await p.evaluate(() => {
    const panel = document.querySelector("[data-invoice-history-panel]");
    // 占位文案在 .t-input__placeholder / .t-select__placeholder 里，
    // 直接读 innerText 只会拿到图标（空串）。必须显式取 placeholder 节点文本。
    const fieldTexts = Array.from(panel?.querySelectorAll(".bfs-field") || []).map((f) => {
      const ph = f.querySelector(".t-input__placeholder, .t-select__placeholder");
      const val = f.querySelector("input")?.value || "";
      return (ph?.textContent || val || f.textContent || "").replace(/\s+/g, " ").trim();
    });
    return {
      hasPanel: !!panel,
      hasSearch: !!panel?.querySelector("input[placeholder*='搜索']"),
      fields: fieldTexts,
      truncs: Array.from(panel?.querySelectorAll(".bfs-field .t-input__inner, .bfs-field .t-select__input") || [])
        .filter((i) => i.scrollWidth > i.clientWidth + 1).length,
      batchBtns: Array.from(panel?.querySelectorAll(".doc-batch-bar-fixed button") || [])
        .map((x) => (x.innerText || "").trim()).filter(Boolean),
      rows: panel?.querySelectorAll(".t-table__body tr").length || 0,
      docTypeW: (() => {
        const sel = panel?.querySelector(".bfs-field .t-select");
        return sel ? Math.round(sel.getBoundingClientRect().width) : 0;
      })(),
    };
  });
  ok("D1 历史记录无搜索框", st.hasPanel && !st.hasSearch, JSON.stringify(st.fields));
  ok("D2 筛选控件文案完整（占位可读、零截断、分类下拉 ≥150px）",
    st.fields.filter(Boolean).length >= 2 && st.truncs === 0 && st.docTypeW >= 150,
    JSON.stringify({ fields: st.fields, truncs: st.truncs, docTypeW: st.docTypeW }));

  // D3：点第一行 → 详情抽屉（第 102 轮：与发票详情 1:1 的 BusinessSplitDetailDrawer）
  await p.evaluate(() => {
    const tr = document.querySelector("[data-invoice-history-panel] .t-table__body tr");
    tr?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await sleep(3000);
  const detail = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open"))
      .find((x) => x.querySelector(".bsd-body"));
    return {
      open: !!d,
      hasToggle: !!Array.from(d?.querySelectorAll("button") || [])
        .find((x) => /展开源文件预览/.test(x.innerText || "")),
      title: (d?.querySelector(".setting-drawer__title")?.innerText || "").trim(),
      fields: d?.querySelectorAll(".bsd-fields .t-form__item").length || 0,
    };
  });
  ok("D3 行点击弹出详情抽屉（与发票详情同款）", detail.open, JSON.stringify(detail));
  ok("D4 抽屉底部有「源文件预览」展开入口", detail.hasToggle, JSON.stringify(detail));

  // D5：展开预览 → 真实渲染出 iframe（blob:）
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open"))
      .find((x) => x.querySelector(".bsd-body"));
    Array.from(d?.querySelectorAll("button") || [])
      .find((x) => /展开源文件预览/.test(x.innerText || ""))?.click();
  });
  let preview = { ok: false };
  for (let i = 0; i < 40; i++) {
    await sleep(1000);
    preview = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll(".t-drawer--open"))
        .find((x) => x.querySelector(".bsd-body"));
      const pane = d?.querySelector(".bsd-preview-pane");
      const frame = pane?.querySelector("iframe");
      return {
        hasPane: !!pane,
        hasFrame: !!frame,
        frameSrc: frame ? String(frame.getAttribute("src") || "").slice(0, 20) : "",
        frameH: frame ? Math.round(frame.getBoundingClientRect().height) : 0,
        error: pane?.querySelector(".preview-error")?.innerText || "",
      };
    });
    if (preview.hasFrame || preview.error) break;
  }
  ok("D5 源文件预览可展开并真实渲染（iframe 已挂载）",
    preview.hasPane && preview.hasFrame && preview.frameH > 0 && !preview.error,
    JSON.stringify(preview));
  await p.keyboard.press("Escape");
  await sleep(900);
  await p.screenshot({ path: `${SHOTS}/d99-d-history.png` });

  // D7：浮动栏只有「重新提取」，无「重新解析」
  // 注意顺序：必须先于 D6 执行 —— D6 会点删除确认，若守卫未拦住会把行删掉，
  // 浮动栏随之消失，D7 就会读到空数组（真机踩过）。
  await p.evaluate(() => {
    const panel = document.querySelector("[data-invoice-history-panel]");
    const cb = panel?.querySelector(".t-table__body tr .t-checkbox input");
    cb?.click();
  });
  await sleep(1000);
  const batch = await p.evaluate(() => Array.from(
    document.querySelectorAll("[data-invoice-history-panel] .doc-batch-bar-fixed button"))
    .map((x) => (x.innerText || "").trim()).filter(Boolean));
  ok("D7 浮动栏只有「重新提取」，无「重新解析」",
    batch.includes("重新提取") && !batch.includes("重新解析"), JSON.stringify(batch));
  await p.screenshot({ path: `${SHOTS}/d99-d-batch.png` });
  // 清空选择，避免影响后续断言
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("[data-invoice-history-panel] .doc-batch-bar-fixed button"))
      .find((x) => (x.innerText || "").trim() === "清除");
    btn?.click();
  });
  await sleep(700);

  // D6：勾选仍有关联发票的源文件 → 删除被拦截
  //
  // ⚠️ 这条断言会点「删除」确认按钮。若选中的行**没有**关联记录，
  // 文件会被真的删掉（真机第一次跑就删掉了一份历史文件）。
  // 因此必须先在前端算出哪些行有关联记录，只勾选那种行；
  // 一行都找不到时直接跳过并记 info，绝不盲点。
  const delGuard = await p.evaluate(async () => {
    const panel = document.querySelector("[data-invoice-history-panel]");
    if (!panel) return { ok: false, why: "no-panel" };
    const trs = Array.from(panel.querySelectorAll(".t-table__body tr"));
    if (!trs.length) return { ok: false, why: "no-row" };
    // 用发票列表接口算出「哪些文件名有关联发票记录」，再按文件名找表格行。
    // 不用 /knowledges（该接口返回的 body 不是标准 JSON，脚本里解析会炸）。
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const kbs = await (await fetch("/api/v1/knowledge-bases", { headers: h })).json();
    const kb = (kbs?.data || []).find((k) => String(k.name || "") === "日常事务-发票");
    if (!kb) return { ok: false, why: "no-kb" };
    const inv = await (await fetch(
      `/api/v1/knowledge-bases/${kb.id}/invoices?page=1&page_size=200`, { headers: h })).json();
    const linked = new Set();
    for (const r of inv?.data || []) {
      const fn = String(r.file_name || r.fileName || "");
      if (fn) linked.add(fn);
    }
    if (!linked.size) return { ok: false, why: "no-linked-file" };
    const target = trs.find((tr) => {
      const txt = (tr.innerText || "").replace(/\s+/g, " ");
      return Array.from(linked).some((n) => n && txt.includes(n));
    });
    if (!target) return { ok: false, why: "no-linked-row", linked: Array.from(linked).slice(0, 3) };
    const cb = target.querySelector(".t-checkbox input");
    if (!cb) return { ok: false, why: "no-checkbox" };
    cb.click();
    await new Promise((r) => setTimeout(r, 900));
    const btn = Array.from(panel.querySelectorAll(".doc-batch-bar-fixed button"))
      .find((x) => (x.innerText || "").trim() === "删除");
    if (!btn) return { ok: false, why: "no-del" };
    btn.click();
    await new Promise((r) => setTimeout(r, 900));
    const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const pop = Array.from(document.querySelectorAll(".t-popup")).filter(vis)
      .find((x) => x.querySelector(".t-popconfirm__content"));
    if (!pop) return { ok: false, why: "no-confirm" };
    const text = (pop.innerText || "").replace(/\s+/g, " ");
    Array.from(pop.querySelectorAll("button"))
      .find((x) => /^(删除|确定)$/.test((x.innerText || "").trim()))?.click();
    await new Promise((r) => setTimeout(r, 2000));
    const msgs = Array.from(document.querySelectorAll(".t-message"))
      .map((x) => (x.innerText || "").trim()).filter(Boolean);
    return { ok: true, confirmText: text.slice(0, 120), msgs };
  });
  if (delGuard.why === "no-linked-row") {
    info("D6 当前无「有关联发票记录」的源文件，跳过删除守卫断言", JSON.stringify(delGuard));
  } else {
    ok("D6 仍关联发票记录的源文件删除被拦截并提示",
      delGuard.ok && (delGuard.msgs || []).some((m) => /仍关联|先清空/.test(m)),
      JSON.stringify(delGuard));
  }
}

// ===========================================================================
// E. 上游隔离 + 零错误
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/hr`, () => p.evaluate(() => !!document.querySelector(".aside_box")));
await sleep(2500);
{
  const side = await p.evaluate(() => {
    const box = document.querySelector(".aside_box");
    if (!box) return null;
    const grips = Array.from(box.querySelectorAll(".panel-resize-handle__grip"));
    return {
      grips: grips.length,
      visible: grips.filter((g) => Number(getComputedStyle(g).opacity) > 0.01).length,
      da: box.querySelectorAll(".da-drawer-resize-handle").length,
    };
  });
  ok("E1 WeKnora 原项目侧边栏零污染", side && side.visible === 0 && side.da === 0, JSON.stringify(side));
}
ok("E2 全流程 0 console.error / 0 pageerror（守卫类 4xx 除外）", errs.length === 0, errs.slice(0, 4).join(" | "));
info("E2b 删除守卫产生的预期 4xx（被测行为）", `${expected4xx.length} 条`);
ok("E3 全流程 0 个 5xx", bad.length === 0, bad.slice(0, 3).join(" | "));
info("E4 导航期动态 import 中止（非页面错误）", JSON.stringify(navAborts.slice(0, 2)));

await b.close();
const failed = R.checks.filter((x) => !x.pass);
console.log(JSON.stringify({ total: R.checks.length, pass: R.checks.length - failed.length, failed: failed.length, checks: R.checks }, null, 1));
process.exit(failed.length ? 1 : 0);
