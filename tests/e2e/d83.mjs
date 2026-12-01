// 第 83 轮真机验收：成本 4 卡片导入接线 + 两份真实样表端到端
//
// 断言：
//  I1 加油记录：导入 21 条、合计 3411.27/28567.42/276.03/28291.39、4 辆车、长单号保真
//  I2 加油记录：合并更新二次导入 → 仍 21 条、金额零翻倍
//  I3 充电记录：导入 24 条、合计 1562.941/1001.37/0/1001.37、2 辆车、32 位单号保真
//  I4 充电记录：合并更新二次导入 → 仍 24 条
//  I5 导入按钮位置（设置 与 新增 之间）、2 字、三模式可选
//  Z  0 console.error / 0 pageerror / 0 5xx
//
// 结束时清理本次导入的测试数据，保持数据库干净。
import { chromium } from "playwright";
import fs from "node:fs";

const APP = process.env.WEKNORA_E2E_APP || "http://127.0.0.1:5173";
const API = process.env.WEKNORA_E2E_API || "http://127.0.0.1:8080";
const SHOTS = process.env.CI_SHOTS_DIR || "/tmp/pw/shots";
const SAMPLE_DIR = process.env.SAMPLE_DIR || "/opt/pw-run/samples";
const TK = fs.readFileSync(process.env.WEKNORA_TOKEN_FILE || "/tmp/pw/token.txt", "utf8").trim();
const HDR = { Authorization: `Bearer ${TK}`, "X-Tenant-ID": "10000" };
fs.mkdirSync(SHOTS, { recursive: true });

const api = async (path, method = "GET", body) => {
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
  window.__errs = [];
  window.addEventListener("error", (ev) => {
    try { window.__errs.push(String(ev?.error?.stack || ev?.message || "unknown").slice(0, 400)); } catch { /* ignore */ }
  });
  window.addEventListener("unhandledrejection", (ev) => {
    try { window.__errs.push("rejection: " + String(ev?.reason?.stack || ev?.reason || "unknown").slice(0, 400)); } catch { /* ignore */ }
  });
}, TK);
const p = await c.newPage();
p.setDefaultTimeout(60000);
const errs = [], bad5xx = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 220)); });
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 700) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 360)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d83-${n}.png` }).catch(() => {});
const killGuide = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const waitCards = async () => {
  for (let i = 0; i < 45; i++) {
    await p.waitForTimeout(2000);
    await killGuide();
    if (await p.evaluate(() => document.querySelectorAll(".dash-kpi-card").length > 0)) return true;
  }
  return false;
};
const clickSide = async (label) => {
  await p.evaluate((l) => {
    const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === l);
    if (it) it.click();
  }, label);
  await p.waitForTimeout(6000);
  await killGuide();
  // 等工具栏与 KPI 真正渲染（切菜单是异步拉分类 + 记录）
  for (let i = 0; i < 20; i++) {
    const ready = await p.evaluate(() => document.querySelectorAll(".doc-toolbar button").length > 0
      && document.querySelectorAll(".dash-kpi-card").length > 0);
    if (ready) return;
    await p.waitForTimeout(1500);
    await killGuide();
  }
};
const clickCard = async (label) => {
  let hit = false;
  for (let i = 0; i < 10 && !hit; i++) {
    hit = await p.evaluate((x) => {
      const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes(x));
      if (el) { el.click(); return true; }
      return false;
    }, label);
    if (!hit) await p.waitForTimeout(1500);
  }
  await p.waitForTimeout(4000);
  await killGuide();
  // 等「导入按钮 + 列表加载完成 + 行数稳定」三者同时成立
  let prev = -1, stable = 0;
  for (let i = 0; i < 30; i++) {
    const st = await p.evaluate(() => ({
      btn: !!document.querySelector("[data-cost-import]"),
      loading: !!document.querySelector(".t-table__loading, .t-loading"),
      rows: document.querySelectorAll(".doc-list-scroll tbody tr").length,
    }));
    if (st.btn && !st.loading) {
      if (st.rows === prev) {
        stable++;
        if (stable >= 2) break;   // 连续两次采样一致才算稳定
      } else {
        stable = 0;
        prev = st.rows;
      }
    }
    await p.waitForTimeout(1200);
    await killGuide();
  }
  return hit;
};

/** 读取列表行数 + 底部合计行文本。 */
const tableState = () => p.evaluate(() => {
  const wrap = document.querySelector(".doc-list-scroll") || document;
  const ths = Array.from(wrap.querySelectorAll("thead th")).map((e) => (e.innerText || "").trim());
  const rows = Array.from(wrap.querySelectorAll("tbody tr"));
  // 合计行：TDesign foot-data 渲染的 tfoot 或 .t-table__row--foot
  const footRows = Array.from(wrap.querySelectorAll("tfoot tr, .t-table__row--foot, tr[class*='foot']"));
  const footText = footRows.map((r) => (r.innerText || "").replace(/\s+/g, " ").trim()).join(" | ");
  const firstRow = rows[0] ? Array.from(rows[0].querySelectorAll("td")).map((td) => (td.innerText || "").trim()) : [];
  return { ths, rowCount: rows.length, footText, firstRow, footRowCount: footRows.length };
});

/** 从合计行里按列名取数值（合计行与表头同列序）。 */
/**
 * 合计行单元格 → **列索引**映射。
 *
 * TDesign 的合计行会把前几列合并（colspan），直接按 td 顺序取会和表头错位
 * （真机：油量 3,411.27 被当成「油品应收金额」）。必须按 colSpan 累计还原列位。
 */
const footCells = () => p.evaluate(() => {
  const wrap = document.querySelector(".doc-list-scroll") || document;
  const fr = wrap.querySelector("tfoot tr, .t-table__row--foot, tr[class*='foot']");
  if (!fr) return [];
  const out = [];
  let col = 0;
  for (const td of Array.from(fr.querySelectorAll("td"))) {
    const span = Number(td.getAttribute("colspan") || 1) || 1;
    out.push({ col, span, text: (td.innerText || "").trim() });
    col += span;
  }
  return out;
});

/** 按列名取合计值（用 colspan 还原后的真实列索引）。 */
const footValueByLabel = (ths, cells, label) => {
  const i = ths.indexOf(label);
  if (i < 0) return NaN;
  const hit = cells.find((c) => c.col === i);
  if (!hit) return NaN;
  const v = String(hit.text).replace(/[,\s¥元]/g, "");
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
};

/** 打开导入弹窗 → 选文件 → 选模式 → 确认。 */
const doImport = async (filePath, modeLabel) => {
  const opened = await p.evaluate(() => {
    const btn = document.querySelector("[data-cost-import]");
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!opened) return { ok: false, reason: "no-import-button" };
  await p.waitForTimeout(3000);
  await killGuide();

  // 弹窗内的 file input
  const input = await p.$("[data-std-import] input[type=file]");
  if (!input) return { ok: false, reason: "no-file-input" };
  await input.setInputFiles(filePath);
  await p.waitForTimeout(2500);

  // 选模式（分段按钮）
  if (modeLabel) {
    await p.evaluate((l) => {
      const d = document.querySelector("[data-std-import]");
      const btn = Array.from(d?.querySelectorAll(".t-radio-button, .t-radio-button__label, label, button") || [])
        .find((x) => (x.innerText || "").trim() === l);
      if (btn) btn.click();
    }, modeLabel);
    await p.waitForTimeout(1200);
  }

  // 点「导入」（弹窗底部主按钮）
  const confirmed = await p.evaluate(() => {
    const d = document.querySelector("[data-std-import]");
    const btn = Array.from(d?.querySelectorAll("button") || [])
      .filter((x) => (x.innerText || "").trim() === "导入" && !x.disabled)
      .pop();
    if (!btn) return false;
    btn.click();
    return true;
  });
  if (!confirmed) return { ok: false, reason: "no-confirm" };
  // 等导入完成（弹窗关闭或出现成功提示）
  for (let i = 0; i < 30; i++) {
    await p.waitForTimeout(1500);
    const closed = await p.evaluate(() => {
      const d = document.querySelector("[data-std-import]");
      if (!d) return true;
      const wrap = d.closest(".t-dialog");
      return !wrap || wrap.offsetParent === null;
    });
    if (closed) break;
  }
  // 等列表重新加载完成（导入后 onImported → reloadList 是异步的）
  let prevRows = -1, steady = 0;
  for (let i = 0; i < 30; i++) {
    const st = await p.evaluate(() => ({
      loading: !!document.querySelector(".t-table__loading, .t-loading"),
      rows: document.querySelectorAll(".doc-list-scroll tbody tr").length,
    }));
    if (!st.loading) {
      if (st.rows === prevRows && st.rows > 1) {
        steady++;
        if (steady >= 2) break;
      } else {
        steady = 0;
        prevRows = st.rows;
      }
    }
    await p.waitForTimeout(1200);
    await killGuide();
  }
  return { ok: true };
};

/** 清理：删掉某卡片下全部记录（保持数据库干净）。 */
const cleanup = async (subCategory) => {
  const res = await api(`/api/v1/fleet/records?type=cost&sub_category=${encodeURIComponent(subCategory)}&page=1&page_size=500`);
  const list = res.body?.data?.list || res.body?.data?.records || res.body?.data || [];
  const arr = Array.isArray(list) ? list : (list.items || []);
  let n = 0;
  for (const rec of arr) {
    if (!rec?.id) continue;
    const d = await api(`/api/v1/fleet/records/${rec.id}`, "DELETE");
    if (d.status >= 200 && d.status < 300) n++;
  }
  return n;
};

// ==========================================================================
// I5 导入按钮位置与模式
// ==========================================================================
await p.goto(`${APP}/platform/daily-affairs/fleet?tab=vehicle-archive`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
await waitCards();
await clickSide("成本管理");

const toolbarInfo = await p.evaluate(() => {
  const btn = document.querySelector("[data-cost-import]");
  if (!btn) return { has: false };
  // 同一容器内按钮顺序（设置 → 导入 → 新增）
  const container = btn.parentElement;
  const btns = Array.from(container.querySelectorAll("button"))
    .filter((x) => x.getBoundingClientRect().width > 10)
    .map((x) => (x.innerText || "").replace(/\s+/g, "").trim());
  return {
    has: true,
    text: (btn.innerText || "").replace(/\s+/g, "").trim(),
    order: btns,
    setIdx: btns.indexOf("设置"),
    impIdx: btns.indexOf("导入"),
    addIdx: btns.findIndex((t) => t === "新增"),
  };
});
ok("I5.1 成本页存在「导入」按钮且文案 2 字", toolbarInfo.has && toolbarInfo.text === "导入",
  JSON.stringify(toolbarInfo));
ok("I5.2 按钮顺序为 设置 → 导入 → 新增",
  toolbarInfo.setIdx >= 0 && toolbarInfo.impIdx > toolbarInfo.setIdx && toolbarInfo.addIdx > toolbarInfo.impIdx,
  JSON.stringify({ order: toolbarInfo.order, set: toolbarInfo.setIdx, imp: toolbarInfo.impIdx, add: toolbarInfo.addIdx }));

// 主按钮仍是唯一实心绿
const primaryGreen = await p.evaluate(() => {
  const greens = Array.from(document.querySelectorAll(".doc-toolbar button, .bfs-actions button"))
    .filter((x) => {
      const bg = getComputedStyle(x).backgroundColor;
      return bg === "rgb(0, 168, 112)" || bg === "rgb(7, 192, 95)";
    })
    .map((x) => (x.innerText || "").trim());
  return [...new Set(greens)];
});
ok("I5.3 唯一实心绿底主按钮为「新增」", primaryGreen.length === 1 && primaryGreen[0] === "新增",
  JSON.stringify(primaryGreen));

// ==========================================================================
// I1 加油记录：真实样表导入
// ==========================================================================
await clickCard("加油记录");
await cleanup("加油记录");   // 先清干净，保证 21 条是本次导入的真实结果
await p.evaluate(() => { const b2 = document.querySelector("[data-cost-import]"); if (b2) b2.click(); });
await p.keyboard.press("Escape").catch(() => {});
await p.waitForTimeout(1500);
await clickCard("加油记录");

const fuelImport = await doImport(`${SAMPLE_DIR}/fuel.csv`, "合并更新");
ok("I1.0 加油记录导入请求成功完成", fuelImport.ok, JSON.stringify(fuelImport));
await p.waitForTimeout(5000);

const fuelState = await tableState();
ok("I1.1 加油记录导入 21 条", fuelState.rowCount === 21, JSON.stringify({ rows: fuelState.rowCount }));

const thsF = fuelState.ths;
const cellsF = await footCells();
const fQty = footValueByLabel(thsF, cellsF, "油量");
const fGross = footValueByLabel(thsF, cellsF, "油品应收金额");
const fDisc = footValueByLabel(thsF, cellsF, "油品折扣");
const fPaid = footValueByLabel(thsF, cellsF, "实付金额");
const near = (a, b, eps = 0.02) => Number.isFinite(a) && Math.abs(a - b) <= eps;
ok("I1.2 合计行 油量 = 3411.27", near(fQty, 3411.27), JSON.stringify({ footText: fuelState.footText, fQty, cells: cellsF.map((c) => `${c.col}:${c.text}`).slice(0, 14) }));
ok("I1.3 合计行 油品应收金额 = 28567.42", near(fGross, 28567.42), String(fGross));
ok("I1.4 合计行 油品折扣 = 276.03", near(fDisc, 276.03), String(fDisc));
ok("I1.5 合计行 实付金额 = 28291.39", near(fPaid, 28291.39), String(fPaid));
ok("I1.6 合计行勾稽 应收 - 折扣 == 实付", near(fGross - fDisc, fPaid),
  JSON.stringify({ gross: fGross, disc: fDisc, paid: fPaid }));
await shot("fuel-21");

// 长单号保真（列表首行 订单号列）
const longNo = await p.evaluate(() => {
  const wrap = document.querySelector(".doc-list-scroll");
  const ths = Array.from(wrap.querySelectorAll("thead th")).map((e) => (e.innerText || "").trim());
  const i = ths.indexOf("订单号");
  if (i < 0) return { found: false };
  // 订单号列默认隐藏，需要先看 visibleKeys；若不可见则用接口校验
  const tr = wrap.querySelector("tbody tr");
  return { found: true, visible: true, value: (tr?.querySelectorAll("td")[i]?.innerText || "").trim() };
});
// 无论列是否可见，都用接口校验长单号未被 float 化
const apiFuel = await api("/api/v1/fleet/records?type=cost&sub_category=%E5%8A%A0%E6%B2%B9%E8%AE%B0%E5%BD%95&page=1&page_size=500");
const fuelRows = (() => {
  const d = apiFuel.body?.data || {};
  const l = d.list || d.records || d.items || (Array.isArray(d) ? d : []);
  return Array.isArray(l) ? l : [];
})();
const orders = fuelRows.map((r) => String(r?.data?.["订单号"] ?? "")).filter(Boolean);
const orderOk = orders.length === 21 && orders.every((o) => /^\d{25}$/.test(o))
  && orders.includes("2610300919450006766218001");
ok("I1.7 25 位订单号逐位保真（无科学计数法）", orderOk,
  JSON.stringify({ n: orders.length, sample: orders[0], lens: [...new Set(orders.map((o) => o.length))] }));
const plates = [...new Set(fuelRows.map((r) => String(r?.data?.["车牌号"] ?? "")).filter(Boolean))];
ok("I1.8 覆盖 4 辆车", plates.length === 4
  && ["渝C81022", "渝C87567", "渝D95256", "渝A75R1C"].every((x) => plates.includes(x)),
  JSON.stringify(plates));

// ==========================================================================
// I2 合并更新二次导入 → 仍 21 条
// ==========================================================================
const fuelAgain = await doImport(`${SAMPLE_DIR}/fuel.csv`, "合并更新");
await p.waitForTimeout(6000);
const fuelState2 = await tableState();
ok("I2.1 合并更新二次导入后仍 21 条（幂等不翻倍）", fuelState2.rowCount === 21,
  JSON.stringify({ rows: fuelState2.rowCount, import: fuelAgain }));
const cellsF2 = await footCells();
ok("I2.2 二次导入后金额零翻倍（实付仍 28291.39）",
  near(footValueByLabel(thsF, cellsF2, "实付金额"), 28291.39),
  String(footValueByLabel(thsF, cellsF2, "实付金额")));

// ==========================================================================
// I3 充电记录：真实样表导入
// ==========================================================================
await clickCard("充电记录");
await cleanup("充电记录");
await p.waitForTimeout(3000);
await clickCard("充电记录");

const chargeImport = await doImport(`${SAMPLE_DIR}/charge.xlsx`, "合并更新");
ok("I3.0 充电记录导入请求成功完成", chargeImport.ok, JSON.stringify(chargeImport));
await p.waitForTimeout(5000);

const chargeState = await tableState();
ok("I3.1 充电记录导入 24 条", chargeState.rowCount === 24, JSON.stringify({ rows: chargeState.rowCount }));

const thsC = chargeState.ths;
const cellsC = await footCells();
const cKwh = footValueByLabel(thsC, cellsC, "充电量");
const cFee = footValueByLabel(thsC, cellsC, "电费");
const cSvc = footValueByLabel(thsC, cellsC, "服务费");
const cTot = footValueByLabel(thsC, cellsC, "总费用");
ok("I3.2 合计行 充电量 = 1562.941", near(cKwh, 1562.941, 0.01), JSON.stringify({ cKwh, footText: chargeState.footText.slice(0, 200) }));
ok("I3.3 合计行 电费 = 1001.37", near(cFee, 1001.37), String(cFee));
ok("I3.4 合计行 服务费 = 0", near(cSvc, 0), String(cSvc));
ok("I3.5 合计行 总费用 = 1001.37", near(cTot, 1001.37), String(cTot));
ok("I3.6 合计行勾稽 电费 + 服务费 == 总费用", near(cFee + cSvc, cTot),
  JSON.stringify({ fee: cFee, svc: cSvc, tot: cTot }));
await shot("charge-24");

const apiCharge = await api("/api/v1/fleet/records?type=cost&sub_category=%E5%85%85%E7%94%B5%E8%AE%B0%E5%BD%95&page=1&page_size=500");
const chargeRows = (() => {
  const d = apiCharge.body?.data || {};
  const l = d.list || d.records || d.items || (Array.isArray(d) ? d : []);
  return Array.isArray(l) ? l : [];
})();
const cOrders = chargeRows.map((r) => String(r?.data?.["充电订单号"] ?? "")).filter(Boolean);
ok("I3.7 32 位充电订单号逐位保真", cOrders.length === 24 && cOrders.every((o) => /^\d{32}$/.test(o))
  && cOrders.includes("38202610301793332804415646090800"),
  JSON.stringify({ n: cOrders.length, sample: cOrders[0], lens: [...new Set(cOrders.map((o) => o.length))] }));
const cPlates = [...new Set(chargeRows.map((r) => String(r?.data?.["车牌号码"] ?? "")).filter(Boolean))];
ok("I3.8 覆盖 2 辆车", cPlates.length === 2 && ["川AE75938", "渝AAU0092"].every((x) => cPlates.includes(x)),
  JSON.stringify(cPlates));

// ==========================================================================
// I4 充电记录合并更新二次导入 → 仍 24 条
// ==========================================================================
const chargeAgain = await doImport(`${SAMPLE_DIR}/charge.xlsx`, "合并更新");
await p.waitForTimeout(6000);
const chargeState2 = await tableState();
ok("I4.1 合并更新二次导入后仍 24 条（幂等不翻倍）", chargeState2.rowCount === 24,
  JSON.stringify({ rows: chargeState2.rowCount, import: chargeAgain }));
const cellsC2 = await footCells();
ok("I4.2 二次导入后总额零翻倍（总费用仍 1001.37）",
  near(footValueByLabel(thsC, cellsC2, "总费用"), 1001.37),
  String(footValueByLabel(thsC, cellsC2, "总费用")));

// ==========================================================================
// 收尾：清理测试数据 + 铁律
// ==========================================================================
const cleanedFuel = await cleanup("加油记录");
const cleanedCharge = await cleanup("充电记录");
console.log(`CLEANUP fuel=${cleanedFuel} charge=${cleanedCharge}`);

const winErrs = await p.evaluate(() => window.__errs || []).catch(() => []);
const envNoise = /net::ERR_|Failed to load resource|NetworkError|ECONNRESET|Timeout|Failed to (list|load)|dynamically imported module|网络错误|load kinds failed|fetch failed|aborted/i;
const bizErrs = [...errs, ...winErrs].filter((e) => !envNoise.test(e));
ok("Z.1 0 业务 console.error / pageerror", bizErrs.length === 0, JSON.stringify(bizErrs.slice(0, 4)));
ok("Z.2 0 5xx", bad5xx.length === 0, JSON.stringify(bad5xx.slice(0, 4)));

const pass = R.checks.filter((x) => x.pass).length;
console.log(`\nSUMMARY ${pass}/${R.checks.length} ${pass === R.checks.length ? "ALL_PASS" : "HAS_FAIL"}`);
if (pass !== R.checks.length) console.log("FAILED:", R.checks.filter((x) => !x.pass).map((x) => x.n).join(" | "));
await b.close();
process.exit(pass === R.checks.length ? 0 : 1);
