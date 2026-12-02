// 第 87 轮真机验收（直接与人事管理做视觉几何对照）
//
// 断言组：
//  A 列表：>=10 行非空、合计单行不折行、金额合计精确
//  B 骨架 1:1 人事管理（页头 / KPI / 实心绿方块子标签 / 无下划线 Tab）
//  C 抽屉排版：标签左侧同行、控件等宽、无可见原生 file input、分栏预览与分组标题
//  D 字段配置提取规则列 0 裁切
//  E 内存六同步（关默认表头 → 保存 → 表头消失）
//  Z 0 console.error / 0 pageerror / 0 5xx
import { chromium } from "playwright";
import fs from "node:fs";

const APP = process.env.WEKNORA_E2E_APP || "http://127.0.0.1:5173";
const SHOTS = process.env.CI_SHOTS_DIR || "/tmp/pw/shots";
const TK = fs.readFileSync(process.env.WEKNORA_TOKEN_FILE || "/tmp/pw/token.txt", "utf8").trim();
fs.mkdirSync(SHOTS, { recursive: true });

const b = await chromium.launch({ args: ["--no-sandbox"] });
const c = await b.newContext({ viewport: { width: 1920, height: 1080 } });
await c.addInitScript((t) => {
  localStorage.clear();
  localStorage.setItem("weknora_token", t);
  localStorage.setItem("weknora_selected_tenant_id", "10000");
  window.__errs = [];
  window.addEventListener("error", (ev) => {
    try { window.__errs.push(String(ev?.error?.stack || ev?.message || "unknown").slice(0, 400)); } catch { /* ignore */ }
  });
  window.addEventListener("unhandledrejection", (ev) => {
    try { window.__errs.push("rejection: " + String(ev?.reason?.stack || ev?.reason || "unknown").slice(0, 400)); } catch { /* ignore */ }
  });
}, TK);
const p = await c.newPage();
p.setDefaultTimeout(90000);
const errs = [], bad5xx = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 220)); });
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 900) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 420)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d87-${n}.png` }).catch(() => {});
const kill = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const sleep = async (ms) => { await p.waitForTimeout(ms); await kill(); };
const go = async (path, ms = 14000) => {
  await p.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await sleep(ms);
};
const waitRows = async (max = 25) => {
  for (let i = 0; i < max; i++) {
    await sleep(1500);
    if (await p.evaluate(() => document.querySelectorAll(".t-table tbody tr").length > 0)) return true;
  }
  return false;
};
const openDrawer = `Array.from(document.querySelectorAll('.t-drawer__content-wrapper')).filter((w) => {
  const d = w.closest('.t-drawer');
  if (!d || !d.classList.contains('t-drawer--open')) return false;
  return w.getBoundingClientRect().width > 200;
}).pop()`;

// ==========================================================================
// A 列表数据与合计行
// ==========================================================================
await go("/platform/daily-affairs/_standard-demo", 16000);
await waitRows(20);

const list = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const rows = Array.from(document.querySelectorAll(".t-table tbody tr"));
  const cellTexts = rows.map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => (td.innerText || "").trim()));
  // 业务列（跳过复选框列）
  const biz = cellTexts.map((cells) => cells.slice(1).filter((x) => x !== ""));
  const foot = document.querySelector(".t-table tfoot td");
  const fr = foot ? foot.getBoundingClientRect() : null;
  const footText = (document.querySelector(".t-table tfoot")?.innerText || "").replace(/\s+/g, " ").trim();
  return {
    rowCount: rows.length,
    ths: ths.filter(Boolean),
    emptyRows: biz.filter((cells) => cells.length === 0).length,
    minCells: Math.min(...biz.map((c) => c.length)),
    footText,
    footH: fr ? Math.round(fr.height) : 0,
    footWs: foot ? getComputedStyle(foot).whiteSpace : "",
  };
});
ok("A1 列表 >= 10 行且无空白行", list.rowCount >= 10 && list.emptyRows === 0,
  JSON.stringify({ rows: list.rowCount, empty: list.emptyRows, minCells: list.minCells, ths: list.ths }));
ok("A2 合计文案单行不折行（单元格高 <= 48）",
  /合计 \(共 15 条\)/.test(list.footText) && list.footH > 0 && list.footH <= 48 && list.footWs === "nowrap",
  JSON.stringify({ footText: list.footText, footH: list.footH, ws: list.footWs }));

// 金额合计精确（按表格可见行求和）
const amounts = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const i = ths.indexOf("金额");
  if (i < 0) return null;
  const vals = Array.from(document.querySelectorAll(".t-table tbody tr"))
    .map((tr) => (tr.querySelectorAll("td")[i]?.innerText || "").replace(/[,\s]/g, ""))
    .map((v) => Number(v) || 0);
  const foot = (document.querySelector(".t-table tfoot")?.innerText || "").replace(/[,\s]/g, "");
  const nums = foot.match(/\d+(\.\d+)?/g) || [];
  return { sum: vals.reduce((a, b) => a + b, 0), footNums: nums };
});
ok("A3 金额合计与行求和一致",
  !!amounts && amounts.footNums.some((n) => Math.abs(Number(n) - amounts.sum) < 0.02),
  JSON.stringify(amounts));
await shot("A-list");

// ==========================================================================
// B 骨架 1:1 人事管理
// ==========================================================================
// 先取人事管理激活标签的背景色作为基准
await go("/platform/daily-affairs/hr", 15000);
await waitRows(15);
const hrActive = await p.evaluate(() => {
  const el = document.querySelector(".hr-subview-bar .t-radio-button.t-is-checked, .hr-subview-bar .t-is-checked");
  return el ? getComputedStyle(el).backgroundColor : "";
});
await go("/platform/daily-affairs/_standard-demo", 14000);
await waitRows(15);
const skeleton = await p.evaluate(() => {
  const bar = document.querySelector("[data-demo-subview-bar]");
  const active = bar?.querySelector(".t-radio-button.t-is-checked, .t-is-checked");
  const cards = Array.from(document.querySelectorAll(".dash-kpi-card")).map((e) => (e.innerText || "").replace(/\s+/g, " ").trim());
  const texts = Array.from(document.querySelectorAll("button")).map((x) => (x.innerText || "").trim());
  return {
    headerTitle: (document.querySelector("[data-page-header] .sph-title")?.innerText || "").trim(),
    strayButtons: texts.filter((t) => ["表单", "分栏"].includes(t)).length,
    cards,
    activeBg: active ? getComputedStyle(active).backgroundColor : "",
    hasTabs: document.querySelectorAll(".t-tabs__nav-item").length,
    tabLabels: Array.from(bar?.querySelectorAll(".t-radio-button") || []).map((e) => (e.innerText || "").trim()),
  };
});
ok("B1 页头/游离按钮/KPI 副文案",
  skeleton.headerTitle === "标准样板" && skeleton.strayButtons === 0
  && skeleton.cards.length === 2 && !skeleton.cards.some((t) => /本月新增|无异常文件/.test(t)),
  JSON.stringify({ header: skeleton.headerTitle, stray: skeleton.strayButtons, cards: skeleton.cards }));
ok("B2 子标签为实心绿方块且与人事管理激活态同色、无下划线 Tab",
  !!hrActive && skeleton.activeBg === hrActive && skeleton.hasTabs === 0,
  JSON.stringify({ hrActive, demoActive: skeleton.activeBg, tabs: skeleton.hasTabs, labels: skeleton.tabLabels }));
await shot("B-skeleton");

// ==========================================================================
// C 抽屉排版
// ==========================================================================
await p.evaluate(() => {
  const tr = document.querySelector(".t-table tbody tr");
  if (tr) tr.click();
});
await sleep(3500);
const formProbe = await p.evaluate(`(() => {
  const w = ${openDrawer};
  if (!w) return { found: false };
  const items = Array.from(w.querySelectorAll('.t-form__item')).slice(0, 8).map((it) => {
    const lb = it.querySelector('.t-form__label');
    const ctl = it.querySelector('.t-input, .t-input-number, .t-select, .t-date-picker, .t-textarea');
    const lr = lb ? lb.getBoundingClientRect() : null;
    const cr = ctl ? ctl.getBoundingClientRect() : null;
    return {
      label: (lb?.innerText || '').trim(),
      lTop: lr ? Math.round(lr.top) : null, lRight: lr ? Math.round(lr.right) : null,
      cTop: cr ? Math.round(cr.top) : null, cLeft: cr ? Math.round(cr.left) : null, cW: cr ? Math.round(cr.width) : null,
    };
  });
  const visibleFile = Array.from(w.querySelectorAll('input[type=file]')).filter((i) => i.getBoundingClientRect().width > 1).length;
  const sectionEl = w.querySelector('[data-sdf-section]');
  const sBefore = sectionEl ? getComputedStyle(sectionEl, '::before') : null;
  return {
    found: true, items, visibleFile,
    sectionText: (sectionEl?.innerText || '').trim(),
    sectionBarW: sBefore ? sBefore.width : '',
  };
})()`);
// 只校验单行控件：textarea / attachment 跨整行且多行控件纵向拉伸，label 自然居中对齐
const SINGLE_LABELS = ["名称", "编号", "金额", "日期", "日期时间", "月份"];
const sameRow = formProbe.found && formProbe.items.filter((x) => SINGLE_LABELS.includes(x.label)).every((x) =>
  x.lTop !== null && x.cTop !== null && Math.abs(x.lTop - x.cTop) <= 12 && x.lRight <= x.cLeft + 4);
ok("C1 字段标签位于输入框左侧同行（top 差 <= 12，label.right <= input.left + 4）", sameRow,
  JSON.stringify(formProbe.items?.slice(0, 6)));
// 只比较单行控件（textarea / attachment 跨整行，天然更宽）
const SINGLE = ["名称", "编号", "金额", "日期", "日期时间", "月份"];
const widths = (formProbe.items || []).filter((x) => SINGLE.includes(x.label)).map((x) => x.cW).filter((w) => w > 0);
const maxDiff = widths.length ? Math.max(...widths) - Math.min(...widths) : 999;
ok("C2 同列控件宽度一致（最大差 <= 4px）", widths.length >= 4 && maxDiff <= 4,
  JSON.stringify({ widths, maxDiff }));
ok("C3 抽屉内无可见的原生 file input", formProbe.visibleFile === 0, JSON.stringify({ visible: formProbe.visibleFile }));
ok("C4 绿色竖条分组标题存在", formProbe.sectionText === "档案信息" && formProbe.sectionBarW === "3px",
  JSON.stringify({ text: formProbe.sectionText, w: formProbe.sectionBarW }));
await shot("C-form");
await p.keyboard.press("Escape");
await sleep(1200);

// 单据档案 → 分栏抽屉
await p.evaluate(() => {
  const card = Array.from(document.querySelectorAll(".dash-kpi-card")).find((e) => (e.innerText || "").includes("单据档案"));
  if (card) card.click();
});
await sleep(4000);
await waitRows(12);
await p.evaluate(() => {
  const tr = document.querySelector(".t-table tbody tr");
  if (tr) tr.click();
});
await sleep(3500);
const splitProbe = await p.evaluate(`(() => {
  const w = ${openDrawer};
  if (!w) return { found: false };
  const left = w.querySelector('[data-sdd-split-left]');
  const paper = w.querySelector('[data-demo-preview]');
  const right = w.querySelector('[data-sdd-split-right]');
  const sectionEl = w.querySelector('[data-sdf-section]');
  return {
    found: true,
    mode: w.closest('.t-drawer')?.getAttribute('data-detail-mode') || '',
    leftW: left ? Math.round(left.getBoundingClientRect().width) : 0,
    leftScroll: left ? left.scrollHeight - left.clientHeight : -1,
    paperH: paper ? Math.round(paper.getBoundingClientRect().height) : 0,
    rightSection: (sectionEl?.innerText || '').trim(),
    rightLabel: (right?.querySelector('.t-form__label')?.innerText || '').trim(),
  };
})()`);
ok("C5 分栏抽屉：左预览撑满无空滚条 + 右栏绿竖条分组标题",
  splitProbe.found && splitProbe.mode === "split" && splitProbe.leftW > 200
  && splitProbe.leftScroll <= 1 && splitProbe.paperH > 200
  && splitProbe.rightSection === "档案信息" && !!splitProbe.rightLabel,
  JSON.stringify(splitProbe));
await shot("C-split");
await p.keyboard.press("Escape");
await sleep(1200);

// ==========================================================================
// D 字段配置提取规则列 0 裁切
// ==========================================================================
await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "设置");
  if (btn) btn.click();
});
await sleep(4000);
const ruleCol = await p.evaluate(`(() => {
  const w = ${openDrawer};
  const root = w?.querySelector('[data-standard-field-config]');
  if (!root) return { found: false };
  const rules = root.querySelectorAll('[data-sfcf-rule]').length;
  const rows = Array.from(root.querySelectorAll('[data-sfcf-row]'));
  const card = rows[0];
  const more = card?.querySelector('.sfcf-op button');
  const body = w.querySelector('.t-drawer__body');
  const groups = root.querySelectorAll('[data-sfcf-group]').length;
  const cRect = card ? card.getBoundingClientRect() : null;
  const mRect = more ? more.getBoundingClientRect() : null;
  const bRect = body ? body.getBoundingClientRect() : null;
  return {
    found: true, rules, groups,
    cardRight: cRect ? Math.round(cRect.right) : 0,
    moreRight: mRect ? Math.round(mRect.right) : 0,
    bodyRight: bRect ? Math.round(bRect.right) : 0,
    overflowX: root.scrollWidth - root.clientWidth,
  };
})()`);
ok("D1 提取规则列渲染且 ⋮ 0px 裁切（more.right <= card.right - 2 且 <= body.right）",
  ruleCol.found && ruleCol.rules > 0
  && ruleCol.moreRight <= ruleCol.cardRight - 2
  && ruleCol.moreRight <= ruleCol.bodyRight
  && ruleCol.overflowX <= 1,
  JSON.stringify(ruleCol));
ok("D2 分组胶囊正常展示", ruleCol.groups >= 2, JSON.stringify({ groups: ruleCol.groups }));
await shot("D-settings");

// ==========================================================================
// E 内存六同步：关闭默认表头 → 保存 → 表头消失
// ==========================================================================
const beforeThs = await p.evaluate(() => Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim()));
const toggled = await p.evaluate(`(() => {
  const w = ${openDrawer};
  const root = w?.querySelector('[data-standard-field-config]');
  const rows = Array.from(root?.querySelectorAll('[data-sfcf-row]') || []);
  const row = rows.find((r) => (r.getAttribute('data-sfcf-field') || '') === '名称');
  const sw = row?.querySelectorAll('.t-switch')[0];
  if (!sw) return false;
  sw.click();
  return true;
})()`);
await sleep(800);
const saved = await p.evaluate(`(() => {
  const w = ${openDrawer};
  const btn = Array.from(w?.querySelectorAll('button') || []).find((x) => (x.innerText || '').trim() === '保存');
  if (!btn) return false;
  btn.click();
  return true;
})()`);
await sleep(6000);
const afterThs = await p.evaluate(() => Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim()));
ok("E1 关闭默认表头并保存后，表格表头立即移除该列（免重置）",
  toggled && saved && beforeThs.includes("名称") && !afterThs.includes("名称"),
  JSON.stringify({ before: beforeThs.slice(0, 8), after: afterThs.slice(0, 8), toggled, saved }));
await shot("E-sync");

// ==========================================================================
// Z 铁律
// ==========================================================================
const winErrs = await p.evaluate(() => window.__errs || []).catch(() => []);
const envNoise = /net::ERR_|Failed to load resource|NetworkError|ECONNRESET|Timeout|Failed to (list|load)|dynamically imported module|网络错误|load kinds failed|fetch failed|aborted/i;
const bizErrs = [...errs, ...winErrs].filter((e) => !envNoise.test(e));
ok("Z1 0 业务 console.error / pageerror", bizErrs.length === 0, JSON.stringify(bizErrs.slice(0, 4)));
ok("Z2 0 5xx", bad5xx.length === 0, JSON.stringify(bad5xx.slice(0, 4)));

const pass = R.checks.filter((x) => x.pass).length;
console.log(`\nSUMMARY ${pass}/${R.checks.length} ${pass === R.checks.length ? "ALL_PASS" : "HAS_FAIL"}`);
if (pass !== R.checks.length) console.log("FAILED:", R.checks.filter((x) => !x.pass).map((x) => x.n).join(" | "));
await b.close();
process.exit(pass === R.checks.length ? 0 : 1);
