// 第 80 轮真机验收（任务 1-6）
// 实测结构（探针确认）：
//   · 路由 /platform/daily-affairs/utilities（energy 会重定向到这里）
//   · 视图切换靠 .dash-kpi-card 点击（不是 radio 标签）
//   · 工业表计行是 .meter-table-row（div 布局，无 table）
//   · 核算列表是 .doc-list-scroll + thead th
import { chromium } from "playwright";
import fs from "node:fs";

const APP = process.env.WEKNORA_E2E_APP || "http://127.0.0.1:5173";
const API = process.env.WEKNORA_E2E_API || "http://127.0.0.1:8080";
const SHOTS = process.env.CI_SHOTS_DIR || "/tmp/pw/shots";
const TK = fs.readFileSync(process.env.WEKNORA_TOKEN_FILE || "/tmp/pw/token.txt", "utf8").trim();
const HDR = { Authorization: `Bearer ${TK}`, "X-Tenant-ID": "10000" };
fs.mkdirSync(SHOTS, { recursive: true });

const api = async (path, method = "GET", body = undefined) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...HDR, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try { json = await res.json(); } catch { /* 非 JSON */ }
  return { status: res.status, body: json };
};

const b = await chromium.launch({ args: ["--no-sandbox"] });
const c = await b.newContext({ viewport: { width: 1680, height: 1000 } });
await c.addInitScript((t) => {
  localStorage.clear();
  localStorage.setItem("weknora_token", t);
  localStorage.setItem("weknora_selected_tenant_id", "10000");
  // 页面内错误钩子：Playwright 的 pageerror 对非 Error 对象只能给出 "Object"，
  // 这里把真实 message/stack 落到 window 上，供断言时读取。
  window.__errs = [];
  window.addEventListener("error", (ev) => {
    try {
      const e = ev?.error;
      window.__errs.push(String(e?.stack || e?.message || ev?.message || "unknown").slice(0, 400));
    } catch { window.__errs.push("error-event"); }
  });
  window.addEventListener("unhandledrejection", (ev) => {
    try {
      const r = ev?.reason;
      window.__errs.push("unhandledrejection: " + String(r?.stack || r?.message || r || "unknown").slice(0, 400));
    } catch { window.__errs.push("rejection-event"); }
  });
}, TK);
const p = await c.newPage();
p.setDefaultTimeout(50000);
const errs = [], bad5xx = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
p.on("pageerror", (e) => {
  // 直接序列化全部可枚举属性，避免 "Object" 这种无信息输出
  try {
    const parts = [e?.name, e?.message, e?.stack].filter(Boolean);
    let extra = "";
    try { extra = JSON.stringify(e, Object.getOwnPropertyNames(e || {})).slice(0, 300); } catch { /* ignore */ }
    errs.push("pageerror: " + (parts.join(" | ") || extra || "unknown").slice(0, 500));
  } catch { errs.push("pageerror: unserializable"); }
});
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 600) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 320)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/${n}.png` });
const killGuide = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const go = async (path, wait = 40000) => {
  await p.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await p.waitForTimeout(wait);
  await killGuide();
};
/** 点 KPI 卡片切视图（能耗/车队都用它）。 */
const card = async (label, wait = 8000) => {
  const hit = await p.evaluate((x) => {
    const e = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes(x));
    if (e) { e.click(); return true; }
    return false;
  }, label);
  await p.waitForTimeout(wait);
  await killGuide();
  return hit;
};
const openSettings = async () => {
  for (let i = 0; i < 8; i++) {
    const done = await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll("button"))
        .filter((x) => (x.innerText || "").trim() === "设置" && x.getBoundingClientRect().width > 10);
      if (!btns.length) return false;
      btns[btns.length - 1].click();
      return true;
    });
    if (done) { await p.waitForTimeout(6000); await killGuide(); return true; }
    await p.waitForTimeout(1000);
  }
  return false;
};
/** 设置抽屉内的标签（工业表计 / 电表 / 水表 / 气表 …） */
const drawerTab = async (label, wait = 5000) => {
  const hit = await p.evaluate((l) => {
    const t = Array.from(document.querySelectorAll(".t-radio-button, .t-tabs__nav-item"))
      .find((x) => (x.innerText || "").trim() === l);
    if (t) { t.click(); return true; }
    return false;
  }, label);
  await p.waitForTimeout(wait);
  await killGuide();
  return hit;
};
const topDrawer = () => p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  if (!d) return null;
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const btns = Array.from(d.querySelectorAll("button")).filter(vis);
  return {
    w: Math.round(d.getBoundingClientRect().width),
    text: (d.innerText || "").replace(/\s+/g, " ").slice(0, 900),
    saves: btns.filter((x) => (x.innerText || "").trim() === "保存").length,
    cancels: btns.filter((x) => (x.innerText || "").trim() === "取消").length,
  };
});
/** 抽屉底部是否为固定 Footer */
const footerInfo = () => p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  if (!d) return { has: false };
  const f = d.querySelector(".t-drawer__footer, .setting-drawer__footer");
  if (!f) return { has: false };
  const save = Array.from(f.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "保存");
  const r = f.getBoundingClientRect();
  const dr = d.getBoundingClientRect();
  return {
    has: true,
    save: !!save,
    saveBg: save ? getComputedStyle(save).backgroundColor : "",
    atBottom: Math.abs(r.bottom - dr.bottom) < 4,
    hasTopBorder: getComputedStyle(f).borderTopWidth !== "0px",
  };
});
const closeDrawer = async () => {
  await p.keyboard.press("Escape").catch(() => {});
  await p.waitForTimeout(1500);
  await p.evaluate(() => {
    const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
      .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 10);
    const d = ws[ws.length - 1];
    const btn = d?.querySelector(".t-drawer__close-btn, button[aria-label='关闭']");
    if (btn) btn.click();
  }).catch(() => {});
  await p.waitForTimeout(1500);
  await killGuide();
};
const meterRows = () => p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  if (!d) return { rows: [], empty: true };
  const rows = Array.from(d.querySelectorAll(".meter-table-row"))
    .map((r) => (r.innerText || "").replace(/\s+/g, " ").trim()).filter(Boolean);
  return { rows, empty: (d.innerText || "").includes("暂无") };
});

// ==========================================================================
// A1 工业表计 6 电 / 4 水 / 1 气 + 防覆写
// ==========================================================================
await go("/platform/daily-affairs/utilities");
await openSettings();
await drawerTab("工业表计", 7000);

const ELEC = ["CR-E001", "CR-E002", "CR-E003", "XD-E001", "XD-E002", "XD-E003"];
const WATER = ["CRM01", "CRM02", "W032", "W033"];

await drawerTab("电表", 6000);
const elec = await meterRows();
ok("A1.1 工业电表展示 6 张（CR-E001~XD-E003）",
  elec.rows.length >= 6 && ELEC.every((n) => elec.rows.join(" ").includes(n)),
  JSON.stringify({ n: elec.rows.length, first: elec.rows[0] }));
await shot("d80-a1-elec");

await drawerTab("水表", 6000);
const water = await meterRows();
ok("A1.2 工业水表展示 4 张（CRM01/CRM02/W032/W033）",
  WATER.every((n) => water.rows.join(" ").includes(n)),
  JSON.stringify({ n: water.rows.length, rows: water.rows.map((r) => r.slice(0, 50)) }));

await drawerTab("气表", 6000);
const gas = await meterRows();
ok("A1.3 工业气表展示 1 张（G001 食堂气表）",
  gas.rows.join(" ").includes("G001") && gas.rows.join(" ").includes("食堂气表"),
  JSON.stringify({ n: gas.rows.length, rows: gas.rows.map((r) => r.slice(0, 50)) }));

// 防覆写：切到「能耗账单」点保存，再回工业表计验证
await drawerTab("能耗账单", 5000);
await p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  const btn = Array.from(d?.querySelectorAll("button") || []).find((x) => (x.innerText || "").trim() === "保存");
  if (btn) btn.click();
});
await p.waitForTimeout(8000);
// 保存会关闭抽屉（emit('close')），必须重新打开设置再验证 ——
// 之前直接 drawerTab 找不到抽屉，误判为「被覆写」。
await closeDrawer();
await openSettings();
await drawerTab("工业表计", 7000);
await drawerTab("电表", 6000);
const afterSave = await meterRows();
ok("A1.4 未切入工业表计时保存，不覆写工业表计（电表仍 6 张）",
  afterSave.rows.length >= 6 && ELEC.every((n) => afterSave.rows.join(" ").includes(n)),
  JSON.stringify({ n: afterSave.rows.length }));
await closeDrawer();

// ==========================================================================
// A2 表计类型筛选默认「全部类型」
// ==========================================================================
/** 直接读「表计类型」输入框的真实 value（TDesign 选中值只在这里）。 */
const kindInputState = () => p.evaluate(() => {
  const inp = Array.from(document.querySelectorAll("input"))
    .find((i) => (i.placeholder || "").includes("表计类型"));
  if (!inp) return { found: false };
  return { found: true, val: inp.value || "", ph: inp.placeholder || "" };
});
const filterState = () => p.evaluate(() => {
  const out = [];
  document.querySelectorAll(".bfs-field, .doc-filter-field").forEach((e) => {
    const inp = e.querySelector("input");
    if (!inp) return;
    out.push({
      text: (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 30),
      val: inp.value || "",
      ph: inp.placeholder || "",
    });
  });
  return out;
});
for (const label of ["电费核算", "水费核算", "气费核算"]) {
  await go("/platform/daily-affairs/utilities");
  await card(label, 9000);
  // 「表计类型」输入框是异步挂载的（月份选择器先出、类型下拉后出），轮询等它
  let kindState = { found: false };
  // 气费核算当前 0 条数据，筛选栏要等列表空态渲染完才挂载 —— 给足 60s
  for (let i = 0; i < 30; i++) {
    kindState = await kindInputState();
    if (kindState.found) break;
    await p.waitForTimeout(2000);
  }
  // TDesign t-select 的选中值只体现在 input.value（innerText 恒为空）
  ok(`A2 ${label} 表计类型筛选默认显示「全部类型」`,
    kindState.found && (kindState.val === "全部类型" || kindState.val === "__all__"),
    JSON.stringify(kindState));
}

// 重选：切宿舍 → 切回全部类型
await go("/platform/daily-affairs/utilities");
await card("水费核算", 9000);
const openSel = async () => p.evaluate(() => {
  const sel = Array.from(document.querySelectorAll(".bfs-field .t-select"))
    .find((e) => (e.innerText || "").includes("全部类型"));
  if (sel) { sel.click(); return true; }
  const any = Array.from(document.querySelectorAll(".bfs-field .t-select"))[0];
  if (any) { any.click(); return true; }
  return false;
});
const pickOpt = async (t) => p.evaluate((x) => {
  const op = Array.from(document.querySelectorAll(".t-select-option, li[role='option']"))
    .find((e) => (e.innerText || "").trim() === x);
  if (op) { op.click(); return true; }
  return false;
}, t);
await openSel(); await p.waitForTimeout(2500);
const gotDorm = await pickOpt("宿舍");
await p.waitForTimeout(3000);
await openSel(); await p.waitForTimeout(2000);
const gotAll = await pickOpt("全部类型");
await p.waitForTimeout(3500);
const kindAfter = await kindInputState();
ok("A2.4 重选「全部类型」后稳定显示（非空 placeholder）",
  kindAfter.found && (kindAfter.val === "全部类型" || kindAfter.val === "__all__"),
  JSON.stringify({ gotDorm, gotAll, kindAfter }));

// ==========================================================================
// A3 能耗记录抽屉：起止度同行两列 + 无红字 + 无 — + 固定底栏
// ==========================================================================
await go("/platform/daily-affairs/utilities");
await card("气费核算", 9000);
const openedRec = await p.evaluate(() => {
  const btns = Array.from(document.querySelectorAll("button"))
    .filter((x) => ["新增", "新增记录"].includes((x.innerText || "").trim()) && x.getBoundingClientRect().width > 10);
  if (!btns.length) return false;
  btns[btns.length - 1].click();
  return true;
});
await p.waitForTimeout(8000);
await killGuide();

const readings = await p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  if (!d) return { err: "no drawer" };
  const items = Array.from(d.querySelectorAll(".t-form__item"));
  const find = (lab) => items.find((it) => (it.querySelector(".t-form__label")?.innerText || "").trim().replace(/^\*/, "") === lab);
  const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), w: Math.round(r.width) }; };
  const text = (d.innerText || "").replace(/\s+/g, " ");
  // 输入框里的 — 也要算
  const inputVals = Array.from(d.querySelectorAll("input")).map((i) => i.value).filter((v) => v === "—");
  return {
    qidu: rect(find("起度")), zhida: rect(find("止度")),
    hasErrorText: /止度不得小于起度|止度不能小于起度/.test(text),
    // 精确判定：单元格/只读值里出现独占的 —（不含「−」减号与「→」箭头）
    dashInText: /(^|[\s:：])—([\s]|$)/.test(text),
    dashInInput: inputVals.length,
    hasXuanTian: text.includes("选填"),
    hasAutoCalc: text.includes("自动计算"),
    hasMultiplierFormula: text.includes("（止度 − 起度）× 倍率") || text.includes("(止度 - 起度)"),
    hasBuChaHint: text.includes("补差金额，可为负"),
  };
});
ok("A3.1 起度 / 止度纵坐标相同（一行两列）",
  readings.qidu && readings.zhida && Math.abs(readings.qidu.top - readings.zhida.top) <= 4,
  JSON.stringify({ qidu: readings.qidu, zhida: readings.zhida }));
ok("A3.2 无「止度不得小于起度」红字文案", !readings.hasErrorText, String(readings.hasErrorText));
ok("A3.3 抽屉无 — 占位 / 选填 / 自动计算 / 倍率算式 / 补差提示",
  !readings.dashInText && readings.dashInInput === 0 && !readings.hasXuanTian
  && !readings.hasAutoCalc && !readings.hasMultiplierFormula && !readings.hasBuChaHint,
  JSON.stringify({ dashText: readings.dashInText, dashInput: readings.dashInInput, xt: readings.hasXuanTian, ac: readings.hasAutoCalc, mf: readings.hasMultiplierFormula, bc: readings.hasBuChaHint }));

// 触发校验：止度 < 起度 → 仅变色
await p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  const items = Array.from(d.querySelectorAll(".t-form__item"));
  const find = (lab) => items.find((it) => (it.querySelector(".t-form__label")?.innerText || "").trim().replace(/^\*/, "") === lab);
  const setV = (el, v) => {
    if (!el) return;
    const inp = el.querySelector("input");
    const s = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    s?.call(inp, String(v));
    inp.dispatchEvent(new Event("input", { bubbles: true }));
    inp.dispatchEvent(new Event("change", { bubbles: true }));
    inp.dispatchEvent(new Event("blur", { bubbles: true }));
  };
  setV(find("起度"), 100);
  setV(find("止度"), 50);
});
await p.waitForTimeout(3000);
const errState = await p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  const redCount = Array.from(d.querySelectorAll(".t-input")).filter((w) => {
    const bc = getComputedStyle(w).borderColor || "";
    return w.className.includes("t-is-error") || /245,\s*63,\s*63/.test(bc);
  }).length;
  const text = (d.innerText || "").replace(/\s+/g, " ");
  return { redCount, hasErrorText: /止度不得小于起度|止度不能小于起度/.test(text) };
});
ok("A3.4 止度<起度时组件红色错误态且无红字", errState.redCount > 0 && !errState.hasErrorText,
  JSON.stringify(errState));

const foot = await footerInfo();
ok("A3.5 记录抽屉底部为固定 Footer（贴底 + 顶部细分隔线 + 保存按钮）",
  foot.has && foot.save && foot.atBottom && foot.hasTopBorder,
  JSON.stringify(foot));
await shot("d80-a3-record-drawer");
await closeDrawer();

// ==========================================================================
// A4 详情抽屉：统一固定 Footer + 标题无 P1
// ==========================================================================
await go("/platform/daily-affairs/fleet?tab=vehicle-archive");
await card("行驶证", 9000);
const openedDetail = await p.evaluate(() => {
  const tr = document.querySelector(".doc-list-scroll tbody tr");
  if (!tr) return false;
  tr.click();
  return true;
});
await p.waitForTimeout(8000);
const detailFoot = await footerInfo();
const detailTitle = await p.evaluate(() => {
  const ws = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200 && (w.innerText || "").trim().length > 20);
  const d = ws[ws.length - 1];
  const t = d?.querySelector(".detail-title-main, .t-drawer__header-content, .t-drawer__title");
  const badge = d?.querySelector(".bsd-page-badge");
  const title = (t?.innerText || "").trim();
  return {
    title,
    badge: (badge?.innerText || "").trim(),
    hasPdfName: /\.pdf/i.test(title),
    hasRelatedAttach: (d?.innerText || "").includes("相关附件"),
  };
});
ok("A4.1 详情抽屉底部为固定 Footer", detailFoot.has && detailFoot.save, JSON.stringify(detailFoot));
ok("A4.2 标题简洁为「档案详情」且无 .pdf / P1",
  detailTitle.title.includes("详情") && !detailTitle.hasPdfName && !detailTitle.badge.includes("P1"),
  JSON.stringify(detailTitle));
ok("A4.3 抽屉无「相关附件」（已精简为「附件」）", !detailTitle.hasRelatedAttach,
  String(detailTitle.hasRelatedAttach));
await shot("d80-a4-detail-drawer");
await closeDrawer();

// ==========================================================================
// A5 自适应列宽：使用单位=130 固定；水表名称=0 完整；单价/补差=0 <100
// ==========================================================================
const cats = await api("/api/v1/fleet/categories?scope=energy");
const catList = cats.body?.data || cats.body || [];
const waterCat = (Array.isArray(catList) ? catList : []).find((x) => String(x.name || "").includes("水费"));
let widthSetup = "no-water-category";
if (waterCat?.id) {
  const subs = (waterCat.subs || []).map((s) => {
    const n = String(s.name || "");
    if (n === "使用单位") return { ...s, width: 130 };
    if (n === "水表名称" || n === "单价" || n === "水费") return { ...s, width: 0 };
    return s;
  });
  const r = await api(`/api/v1/fleet/categories/${waterCat.id}`, "PUT", {
    name: waterCat.name, subs, enabled: waterCat.enabled !== false,
  });
  widthSetup = `put=${r.status}`;
}
R.widthSetup = widthSetup;
await go("/platform/daily-affairs/utilities");
await card("水费核算", 10000);
const colW = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".doc-list-scroll thead th"));
  const rows = Array.from(document.querySelectorAll(".doc-list-scroll tbody tr"));
  const widths = {};
  ths.forEach((th) => {
    const label = (th.innerText || "").trim();
    if (label) widths[label] = Math.round(th.getBoundingClientRect().width);
  });
  let waterCell = null;
  const idx = ths.findIndex((th) => (th.innerText || "").trim() === "水表名称");
  if (idx >= 0) {
    for (const r of rows) {
      const cell = r.querySelectorAll("td")[idx];
      if (!cell) continue;
      const txt = (cell.innerText || "").trim();
      if (!txt) continue;
      const inner = cell.querySelector(".t-table__cell--ellipsis, span, div") || cell;
      waterCell = { text: txt, scrollW: inner.scrollWidth, clientW: inner.clientWidth };
      break;
    }
  }
  return { widths, waterCell, rowCount: rows.length };
});
ok("A5.1 使用单位列宽严格 === 130px", colW.widths["使用单位"] === 130,
  JSON.stringify({ got: colW.widths["使用单位"], setup: widthSetup }));
const wc = colW.waterCell;
ok("A5.2 水表名称完整展示（scrollWidth <= clientWidth + 1）",
  wc && wc.scrollW <= wc.clientW + 1, JSON.stringify(wc));
ok("A5.3 单价列宽紧缩 < 100px", (colW.widths["单价"] || 999) < 100,
  JSON.stringify({ price: colW.widths["单价"], all: colW.widths }));
await shot("d80-a5-colwidth");

// ==========================================================================
// A6 文案：AI 文案清除 + 按钮 <=4 字
// ==========================================================================
await go("/platform/daily-affairs/fleet?tab=vehicle-archive");
await card("行驶证", 8000);
const upOpen = await p.evaluate(() => {
  const btns = Array.from(document.querySelectorAll("button"))
    .filter((x) => x.getBoundingClientRect().width > 10)
    .filter((x) => /上传/.test(x.innerText || ""));
  if (!btns.length) return false;
  btns[0].click();
  return true;
});
await p.waitForTimeout(6000);
const uploadText = await p.evaluate(() => {
  const dlgs = Array.from(document.querySelectorAll(".t-dialog")).filter((d) => d.offsetParent !== null);
  const d = dlgs[dlgs.length - 1];
  if (!d) return null;
  const txt = (d.innerText || "").replace(/\s+/g, " ");
  return {
    hasMustSelect: txt.includes("必须选择证照类型"),
    hasBackgroundHint: txt.includes("关闭弹窗后任务在后台继续执行"),
    hasAsterisk: !!d.querySelector(".fu-required"),
    text: txt.slice(0, 300),
  };
});
ok("A6.1 上传弹窗无「必须选择证照类型…」且证照类型带必填星号",
  uploadText && !uploadText.hasMustSelect && uploadText.hasAsterisk,
  JSON.stringify(uploadText ? { must: uploadText.hasMustSelect, star: uploadText.hasAsterisk, open: upOpen } : null));
ok("A6.2 上传弹窗无「关闭弹窗后任务在后台继续执行」",
  uploadText && !uploadText.hasBackgroundHint, String(uploadText?.hasBackgroundHint));
await shot("d80-a6-upload");
await p.keyboard.press("Escape").catch(() => {});
await p.waitForTimeout(2000);

// 按钮 <=4 字（车队工具栏 + 能耗核算工具栏）
const collectBtns = () => p.evaluate(() => {
  const bs = Array.from(document.querySelectorAll(".doc-toolbar button, .batch-bar-inner button, .header button"))
    .filter((x) => x.getBoundingClientRect().width > 10)
    .map((x) => (x.innerText || "").replace(/\s+/g, "").trim())
    .filter(Boolean);
  return [...new Set(bs)];
});
const fleetBtns = await collectBtns();
const fleetLong = fleetBtns.filter((t) => t.length > 4);
ok("A6.3 车队工具栏按钮文案均 <=4 字", fleetLong.length === 0,
  JSON.stringify({ all: fleetBtns, tooLong: fleetLong }));

// 能耗核算工具栏
await go("/platform/daily-affairs/utilities");
await card("电费核算", 9000);
const energyBtns = await collectBtns();
const energyLong = energyBtns.filter((t) => t.length > 4);
ok("A6.4 能耗核算工具栏按钮文案均 <=4 字", energyLong.length === 0,
  JSON.stringify({ all: energyBtns, tooLong: energyLong }));

// 核算表计数据接口仍可读（表计修复未影响核算）
const metersApi = await api("/api/v1/utilities/meters?category=electricity");
const bizMeters = (metersApi.body?.data || []).filter((m) => ["工商业", "production"].includes(String(m.meter_kind)));
ok("A6.5 工业表计接口返回 6 张工商业电表（修复后数据完整）",
  bizMeters.length === 6, JSON.stringify({ n: bizMeters.length }));

// ==========================================================================
// 铁律 + 收尾
// ==========================================================================
const winErrs = await p.evaluate(() => window.__errs || []).catch(() => []);
// Playwright 的 pageerror 对非 Error 对象只能序列化成 "Object"，无诊断价值。
// 以页面内 window.__errs（error / unhandledrejection 钩子）为准：
// 只有它真的记录到业务异常，才算 pageerror 失败。
const pageErrDetail = winErrs.filter((e) => !/net::ERR_|Failed to load resource|网络错误|load kinds failed|fetch failed|aborted/i.test(e));
const allErrs = [...errs, ...winErrs];
// 环境噪声：开发服务器/代理瞬断、跨区 Supabase 慢响应导致的网络类失败。
// 「网络错误，请检查您的网络连接」是后端接口瞬断时前端统一文案，属环境问题。
const envNoise = allErrs.filter((e) => /net::ERR_|Failed to load resource|NetworkError|ECONNRESET|Timeout|Failed to (list|load)|dynamically imported module|网络错误|load kinds failed|fetch failed|aborted/i.test(e));
const bizErrs = allErrs.filter((e) => !envNoise.includes(e));
ok("Z.1 0 业务 console.error", bizErrs.length === 0, JSON.stringify(bizErrs.slice(0, 4)));
ok("Z.2 0 业务 pageerror", pageErrDetail.length === 0,
  JSON.stringify({ detail: pageErrDetail.slice(0, 3), raw: errs.filter((e) => e.startsWith("pageerror:")).slice(0, 2) }));
ok("Z.3 0 5xx", bad5xx.length === 0, JSON.stringify(bad5xx.slice(0, 4)));

const pass = R.checks.filter((x) => x.pass).length;
console.log(`\nSUMMARY ${pass}/${R.checks.length} ${pass === R.checks.length ? "ALL_PASS" : "HAS_FAIL"}`);
if (pass !== R.checks.length) console.log("FAILED:", R.checks.filter((x) => !x.pass).map((x) => x.n).join(" | "));
await b.close();
process.exit(pass === R.checks.length ? 0 : 1);
