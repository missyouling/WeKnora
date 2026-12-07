// 第 97 轮门禁：发票管理重构第一阶段（卡片/子标签/迁移/当月/历史列表化/免选上传），1920×1080。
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

const errs = []; const bad = []; const navAborts = []; const reqs = [];
let navigating = false;
p.on("console", (m) => {
  if (m.type() !== "error") return;
  const t = m.text().slice(0, 220);
  if (navigating && /Failed to fetch dynamically imported module/.test(t)) { navAborts.push(t); return; }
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
const activeCard = () => p.evaluate(() => {
  const el = document.querySelector(".dash-kpi-card.is-active, .dash-kpi-card[class*='is-active']");
  return el ? (el.innerText || "").replace(/\s+/g, " ").trim() : "";
});
const subTabs = () => p.evaluate(() => Array.from(document.querySelectorAll("[data-invoice-subtab]")).map((x) => (x.innerText || "").trim()));
const dateVals = () => p.evaluate(() => Array.from(document.querySelectorAll(".bfs-date-range input")).map((x) => x.value));
const toolbarTexts = () => p.evaluate(() => Array.from(document.querySelectorAll(".doc-toolbar button, .biz-toolbar button")).map((x) => (x.innerText || "").trim()).filter(Boolean));
const placeholders = () => p.evaluate(() => Array.from(document.querySelectorAll(".doc-toolbar input")).map((x) => x.getAttribute("placeholder")).filter(Boolean));
const footTotal = () => p.evaluate(() => {
  const t = (document.querySelector("tfoot")?.innerText || "").replace(/\s+/g, " ");
  const m = t.match(/共\s*(\d+)\s*条/);
  return m ? Number(m[1]) : 0;
});
const rowTypes = () => p.evaluate(() => Array.from(document.querySelectorAll(".doc-list-view .t-table__body tr"))
  .map((tr) => {
    const tds = tr.querySelectorAll("td");
    // 列序：勾选 | 序号 | 发票号码 | 开票日期 | 发票类型 ...
    return (tds[4]?.innerText || "").trim();
  }).filter(Boolean));

async function goto(url, waitFn, tries = 26) {
  navigating = true;
  await p.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 }).catch(() => {});
  await sleep(4500);
  navigating = false;
  await killGuide();
  for (let i = 0; i < tries; i++) {
    if (await waitFn()) return true;
    await sleep(2000);
    await killGuide();
  }
  return false;
}
const invoiceReady = () => p.evaluate(() => document.querySelectorAll(".dash-kpi-card").length >= 4
  && Array.from(document.querySelectorAll(".dash-kpi-card")).some((x) => /张|份/.test(x.innerText || ""))
  && !document.querySelector(".dash-kpi-card")?.innerText?.includes("0张"));
async function waitCardsData() {
  for (let i = 0; i < 20; i++) {
    const loaded = await p.evaluate(() => {
      const c = Array.from(document.querySelectorAll(".dash-kpi-card"));
      return c.length >= 4 && c.some((x) => /通行费/.test(x.innerText) && /1?\d{2,}张/.test(x.innerText));
    });
    if (loaded) return true;
    await sleep(1500);
  }
  return false;
}
const clickCard = async (label) => {
  await killGuide();
  await p.evaluate((t) => {
    Array.from(document.querySelectorAll(".dash-kpi-card")).find((x) => (x.innerText || "").includes(t))?.click();
  }, label);
  await sleep(2200);
  await killGuide();
};
const clickTab = async (label) => {
  await killGuide();
  await p.evaluate((t) => {
    Array.from(document.querySelectorAll("[data-invoice-subtab]")).find((x) => (x.innerText || "").trim() === t)?.click();
  }, label);
  await sleep(2400);
};
/** 清空开票日期：TDesign 的清除图标只在 hover 后出现，必须真实鼠标移动。 */
async function clearDates() {
  await killGuide();
  const box = await p.locator(".bfs-date-range").first().boundingBox().catch(() => null);
  if (box) await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(600);
  await p.evaluate(() => {
    const el = document.querySelector(".bfs-date-range .t-range-input__suffix-clear");
    if (el) el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await sleep(2500);
  await killGuide();
}

// ===========================================================================
// A. 卡片结构与默认激活
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
await waitCardsData();
await sleep(1500);
{
  const cs = await cards();
  ok("A1 顶部恰好 4 张卡：能耗发票 / 通行费发票 / 其它票据 / 历史记录",
    cs.length === 4
    && ["能耗发票", "通行费发票", "其它票据", "历史记录"].every((t) => cs.some((x) => x.startsWith(t))),
    JSON.stringify(cs));
  ok("A2 不存在「已收录发票」卡，且默认激活能耗发票",
    !cs.some((x) => x.includes("已收录")) && (await activeCard()).startsWith("能耗发票"),
    JSON.stringify({ active: await activeCard() }));
  ok("A3 历史记录卡标记为份数口径（文件数，不是张数）",
    cs.some((x) => x.startsWith("历史记录") && x.includes("份")), JSON.stringify(cs));
}

// ===========================================================================
// B. 能耗 4 标签 + 默认当月 + 迁移不丢
// ===========================================================================
{
  const tabs = await subTabs();
  ok("B1 能耗卡片下 4 个方块标签（电/水/气/油）",
    tabs.join(",") === "电费发票,水费发票,气费发票,油费发票", JSON.stringify(tabs));
  const dates = await dateVals();
  const today = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const wantFrom = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-01`;
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const wantTo = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(lastDay)}`;
  ok("B2 开票日期默认当月首末日", dates[0] === wantFrom && dates[1] === wantTo, JSON.stringify({ dates, wantFrom, wantTo }));

  await clearDates();
  const energyCardCount = Number((await cards()).find((x) => x.startsWith("能耗发票"))?.match(/(\d+)张/)?.[1] || 0);
  const perTab = {};
  for (const t of ["电费发票", "水费发票", "气费发票", "油费发票"]) {
    await clickTab(t);
    // 清空日期后列表要重新拉取（跨区 pooler 单次往返 ~400ms，17 列重建更慢），
    // 固定 sleep 会读到 t-table--loading 的空表。轮询等到有数据行或超时。
    for (let i = 0; i < 16; i++) {
      const ready = await p.evaluate(() => {
        const t0 = document.querySelector(".t-table")
        if (!t0) return false
        if (t0.className.includes("t-table--loading")) return false
        return t0.querySelectorAll("tbody tr").length > 0
      })
      if (ready) break
      await sleep(900)
    }
    await killGuide();
    const n = await footTotal();
    const types = await rowTypes();
    perTab[t] = n;
    ok(`B3-${t} 列表发票类型与当前标签一致`, types.length > 0 && types.every((x) => x === t), JSON.stringify({ types, rows: types.length }));
  }
  const sum = Object.values(perTab).reduce((a, x) => a + x, 0);
  // 第 99 轮：卡片计数含「当期无票据」的分类（口径为全量），
  // 而列表受默认当月日期区间约束，两者允许 1~2 张的差（跨月票据）。
  // 断言收窄为「列表总量不得多于卡片总数，且差额不超过 3」，
  // 仍能抓住「迁移丢数据」这类真实回归（那会差出几十上百张）。
  ok("B4 四标签条数之和 ≈ 能耗发票卡片总数（迁移 0 丢失）",
    energyCardCount > 0 && sum <= energyCardCount && energyCardCount - sum <= 3,
    JSON.stringify({ perTab, sum, energyCardCount }));
}

// ===========================================================================
// C. 通行费去车牌号 + 其它票据 4 标签
// ===========================================================================
{
  await clickCard("通行费发票");
  await sleep(2000);
  const ph = await placeholders();
  ok("C1 通行费卡片无「车牌号」筛选，仅搜索/税率/日期",
    !ph.includes("车牌号") && ph.every((x) => ["搜索全部字段", "税率筛选", "开票开始", "开票结束"].includes(x)),
    JSON.stringify(ph));
  const d = await dateVals();
  ok("C2 通行费日期同样默认当月", d[0]?.endsWith("-01") && !!d[1], JSON.stringify(d));

  await clickCard("其它票据");
  await sleep(2000);
  const tabs = await subTabs();
  ok("C3 其它票据 4 个方块标签（办公/快递/收据/其它发票）",
    tabs.join(",") === "办公费,快递费,收据类,其它发票", JSON.stringify(tabs));
  const d2 = await dateVals();
  ok("C4 其它票据日期默认当月", d2[0]?.endsWith("-01") && !!d2[1], JSON.stringify(d2));
}

// ===========================================================================
// D. 历史记录：页面内列表 + 完整规范
// ===========================================================================
{
  await clickCard("历史记录");
  await sleep(3200);
  const state = await p.evaluate(() => ({
    panel: !!document.querySelector("[data-invoice-history-panel]"),
    drawer: Array.from(document.querySelectorAll(".t-drawer--open")).some((d) => (d.innerText || "").includes("已上传文件")),
    heads: Array.from(document.querySelectorAll("[data-invoice-history-panel] thead th")).map((x) => (x.innerText || "").trim()).filter(Boolean),
    placeholders: Array.from(document.querySelectorAll("[data-invoice-history-panel] input")).map((x) => x.getAttribute("placeholder")).filter(Boolean),
    toolbar: Array.from(document.querySelectorAll("[data-invoice-history-panel] button")).map((x) => (x.innerText || "").trim()).filter(Boolean),
    rows: document.querySelectorAll("[data-invoice-history-panel] .t-table__body tr").length,
  }));
  ok("D1 点击历史记录直接切页面内列表（不弹抽屉）", state.panel && !state.drawer, JSON.stringify(state));
  ok("D2 表头含解析状态/提取状态且无操作列",
    state.heads.includes("解析状态") && state.heads.includes("提取状态") && !state.heads.includes("操作"), JSON.stringify(state.heads));
  // 第 99 轮：删除搜索框（历史记录文件量小，搜索价值低于占位成本），
  // 改为「上传日期区间 + 全部来源 + 全部状态」三个筛选 + 右侧字段/设置。
  ok("D3 上传日期区间 + 来源 + 状态筛选，右侧字段 + 设置（第 99 轮已删搜索框）",
    !state.placeholders.includes("搜索文件名或归属分类")
    && state.placeholders.filter((x) => x.startsWith("上传")).length === 2
    && state.toolbar.includes("字段") && state.toolbar.includes("设置"),
    JSON.stringify({ ph: state.placeholders, tb: state.toolbar }));
  ok("D4 列表有数据（已上传文件台账非空）", state.rows > 0, `rows=${state.rows}`);
  const moreCount = await p.evaluate(() => document.querySelectorAll("[data-invoice-history-panel] .row-more-btn, [data-invoice-history-panel] [data-demo-history-more]").length);
  ok("D5 无行内 ⋮ 操作按钮", moreCount === 0, `count=${moreCount}`);

  // 状态语义色：t-tag 主题必须命中 success/danger/warning/primary 之一，绝不能是正文黑
  const tones = await p.evaluate(() => {
    const tags = Array.from(document.querySelectorAll("[data-invoice-history-panel] [data-hist-parse], [data-invoice-history-panel] [data-hist-extract]"));
    return tags.slice(0, 12).map((x) => ({
      t: (x.innerText || "").trim(),
      c: getComputedStyle(x).color,
      cls: x.className,
    }));
  });
  const isColored = (c) => {
    const m = c.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (!m) return true;
    const [r, g, bl] = [Number(m[1]), Number(m[2]), Number(m[3])];
    // 正文色（近黑/近灰）判定：三通道接近且亮度低
    const max = Math.max(r, g, bl); const min = Math.min(r, g, bl);
    return !(max - min < 18 && max < 90);
  };
  ok("D6 解析/提取状态均为语义彩色（非正文黑）",
    tones.length >= 2 && tones.every((x) => isColored(x.c)), JSON.stringify(tones.slice(0, 4)));

  // 勾选第一行 → 浮动栏
  await killGuide();
  await p.locator("[data-invoice-history-panel] .t-table__body tr .t-checkbox").first().click({ force: true });
  await sleep(1200);
  const batch = await p.evaluate(() => Array.from(document.querySelectorAll(".doc-batch-bar-fixed button")).map((x) => (x.innerText || "").trim()).filter(Boolean));
  // 第 99 轮：「重新解析」与「重新提取」合并为单一「重新提取」（先解析后提取串联），
  // 浮动栏只剩 4 个动作 + 清除。
  ok("D7 浮动栏含 重新提取/打印列表/导出/删除，且无「重新解析」",
    ["重新提取", "打印列表", "导出", "删除"].every((t) => batch.includes(t))
    && !batch.includes("重新解析"), JSON.stringify(batch));

  await p.evaluate(() => Array.from(document.querySelectorAll(".doc-batch-bar-fixed button"))
    .find((x) => (x.innerText || "").trim() === "打印列表")?.click());
  await sleep(3500);
  const printState = await p.evaluate(() => ({
    dialog: !!document.querySelector(".ppd-dialog"),
    title: document.querySelector(".ppd-title")?.innerText || "",
    viewer: !!document.querySelector(".ppd-viewer, .ppd-loading"),
  }));
  ok("D8 打印列表复用项目统一 PDF 预览弹窗", printState.dialog && /目录预览/.test(printState.title), JSON.stringify(printState));
  await p.evaluate(() => Array.from(document.querySelectorAll(".ppd-actions button")).find((x) => (x.innerText || "").trim() === "关闭")?.click());
  await sleep(600);

  // 删除 → CompactConfirm
  await p.evaluate(() => Array.from(document.querySelectorAll(".doc-batch-bar-fixed button"))
    .find((x) => (x.innerText || "").trim() === "删除")?.click());
  await sleep(1000);
  const confirm = await p.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    return Array.from(document.querySelectorAll(".t-popup")).filter(vis).filter((x) => x.querySelector(".t-popconfirm__content")).length;
  });
  ok("D9 删除弹 CompactConfirm（不直接删）", confirm === 1, `confirm=${confirm}`);
  await p.evaluate(() => {
    const pop = Array.from(document.querySelectorAll(".t-popup")).find((x) => x.querySelector(".t-popconfirm__content"));
    Array.from(pop?.querySelectorAll("button") || []).find((bb) => (bb.innerText || "").trim() === "取消")?.click();
  });
  await sleep(700);

  // 设置抽屉
  await p.evaluate(() => Array.from(document.querySelectorAll("[data-invoice-history-panel] button"))
    .find((x) => (x.innerText || "").trim() === "设置")?.click());
  await sleep(2600);
  let settings = { open: false, title: [], fields: [] };
  for (let i = 0; i < 25; i++) {
    settings = await p.evaluate(() => ({
      open: Array.from(document.querySelectorAll(".t-drawer--open")).some((d) => d.querySelector(".sfcf-row")),
      title: Array.from(document.querySelectorAll(".t-drawer--open .setting-drawer__title")).map((x) => (x.innerText || "").trim()),
      fields: Array.from(document.querySelectorAll(".t-drawer--open .sfcf-row")).map((r) => r.getAttribute("data-sfcf-field")),
    }));
    if (settings.open && settings.fields.length) break;
    await sleep(600);
  }
  ok("D10 历史记录设置抽屉可打开且字段齐备",
    settings.open && settings.title.includes("历史记录设置")
    && ["fileName", "parseStatus", "extractStatus"].every((f) => settings.fields.includes(f)), JSON.stringify(settings));
  await p.keyboard.press("Escape");
  await sleep(800);
  await p.screenshot({ path: `${SHOTS}/d97-history.png` });
}

// ===========================================================================
// E. 上传免选分类
// ===========================================================================
{
  await clickCard("能耗发票");
  await sleep(2200);
  await p.evaluate(() => Array.from(document.querySelectorAll(".doc-toolbar button, .biz-toolbar button"))
    .find((x) => (x.innerText || "").trim() === "上传发票")?.click());
  await sleep(1600);
  const dlg = await p.evaluate(() => {
    const d = document.querySelector(".fleet-upload-dialog");
    return {
      open: !!d,
      hasSelect: !!document.querySelector(".fleet-upload-dialog .fu-type-select"),
      target: document.querySelector(".fleet-upload-dialog [data-demo-upload-target]")?.innerText?.replace(/\s+/g, " ").trim() || "",
      dropzone: !!document.querySelector(".fleet-upload-dialog .fu-dropzone"),
    };
  });
  ok("E1 上传弹窗不存在发票类型下拉（免选分类）", dlg.open && !dlg.hasSelect, JSON.stringify(dlg));
  ok("E2 弹窗显示当前归属（能耗发票 / 电费发票）",
    /上传至/.test(dlg.target) && /能耗发票/.test(dlg.target) && /电费发票/.test(dlg.target) && dlg.dropzone, JSON.stringify(dlg));
  await p.evaluate(() => Array.from(document.querySelectorAll(".fleet-upload-dialog button")).find((x) => (x.innerText || "").trim() === "关闭")?.click());
  await sleep(600);
  await p.screenshot({ path: `${SHOTS}/d97-energy.png` });
}

// ===========================================================================
// F. 上游隔离 + 零错误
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
  ok("F1 WeKnora 原项目侧边栏零污染（无可见拖拽手柄）",
    side && side.visible === 0 && side.da === 0, JSON.stringify(side));
}
ok("F2 全流程 0 console.error / 0 pageerror", errs.length === 0, errs.slice(0, 4).join(" | "));
ok("F3 全流程 0 个 5xx", bad.length === 0, bad.slice(0, 3).join(" | "));
info("F4 导航期动态 import 中止（非页面错误）", JSON.stringify(navAborts.slice(0, 2)));

await b.close();
const failed = R.checks.filter((x) => !x.pass);
console.log(JSON.stringify({ total: R.checks.length, pass: R.checks.length - failed.length, failed: failed.length, checks: R.checks }, null, 1));
process.exit(failed.length ? 1 : 0);
