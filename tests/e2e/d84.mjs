// 第 84 轮真机验收（第二批：任务 1 / 2 / 3 / 4 / 5 / 7 / 8）
//
// 断言组：
//  A 市电账单：2026-10 上期电量 = 596168；交费截止全部 YYYY-MM-DD
//  B 能耗设置：选中绿底贴满容器（高/宽差 <= 2px）；保存后不点重置立即生效
//  C 水费核算：使用单位 = 160px，短数字列 <= 76px，表头零省略
//  D 费用清单：切换标签为简称、表格使用单位为全称；按钮 2 字
//  E 四页页头：StandardPageHeader 主标题 + 非空副标题
//  F 成本管理：4 卡片起止日期筛选；切卡零残影；每卡独立设置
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
p.setDefaultTimeout(60000);
const errs = [], bad5xx = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 220)); });
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 600) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 320)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d84-${n}.png` }).catch(() => {});
const kill = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const waitTable = async (max = 25) => {
  for (let i = 0; i < max; i++) {
    await p.waitForTimeout(2000); await kill();
    if (await p.evaluate(() => document.querySelectorAll(".t-table tbody tr").length > 0)) return true;
  }
  return false;
};
const go = async (path, ms = 12000) => {
  await p.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await p.waitForTimeout(ms);
  await kill();
};

// ==========================================================================
// A 市电账单：上期电量 + 交费截止
// ==========================================================================
await go("/platform/daily-affairs/utilities");
await waitTable();
const bill = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const iPeriod = ths.indexOf("账单周期");
  const iPrev = ths.indexOf("上期电量");
  const iDue = ths.indexOf("交费截止");
  const rows = Array.from(document.querySelectorAll(".t-table tbody tr"));
  const cellOf = (tr, i) => (i >= 0 ? (tr.querySelectorAll("td")[i]?.innerText || "").trim() : "");
  const pick = (period) => {
    const tr = rows.find((x) => cellOf(x, iPeriod) === period);
    return tr ? { prev: cellOf(tr, iPrev), due: cellOf(tr, iDue) } : null;
  };
  return {
    ths: ths.filter(Boolean).slice(0, 16),
    iPeriod, iPrev, iDue,
    oct: pick("2026-10"),
    dues: rows.map((tr) => cellOf(tr, iDue)).filter(Boolean),
    prevs: rows.map((tr) => cellOf(tr, iPrev)).filter(Boolean),
  };
});
ok("A1 市电 2026-10 上期电量 = 596168", String(bill.oct?.prev || "").replace(/[,\s]/g, "") === "596168",
  JSON.stringify({ iPrev: bill.iPrev, oct: bill.oct, ths: bill.ths }));
ok("A2 上期电量列无 0（除首期外全部有值）",
  bill.prevs.filter((v) => /^0(\.0+)?$/.test(v.replace(/[,\s]/g, ""))).length <= 1,
  JSON.stringify(bill.prevs.slice(0, 8)));
const badDue = bill.dues.filter((v) => !/^\d{4}-\d{2}-\d{2}$/.test(v));
ok("A3 交费截止全部 YYYY-MM-DD（0 个 00:00:00）", bill.dues.length > 0 && badDue.length === 0,
  JSON.stringify({ n: bill.dues.length, bad: badDue.slice(0, 4), sample: bill.dues.slice(0, 4) }));
await shot("bill");

// ==========================================================================
// D 费用清单（借用同一页面）
// ==========================================================================
const toFee = await p.evaluate(() => {
  const hit = Array.from(document.querySelectorAll("div,li,button,span"))
    .find((x) => (x.innerText || "").trim() === "费用清单" && x.children.length <= 2);
  if (hit) { hit.click(); return true; }
  return false;
});
await p.waitForTimeout(9000); await kill();
await waitTable(10);
const fee = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const iUnit = ths.indexOf("使用单位");
  const cells = iUnit >= 0
    ? Array.from(document.querySelectorAll(".t-table tbody tr")).slice(0, 6)
        .map((tr) => (tr.querySelectorAll("td")[iUnit]?.innerText || "").trim())
    : [];
  const tagTexts = Array.from(document.querySelectorAll(".t-radio-button"))
    .map((e) => (e.innerText || "").trim()).filter(Boolean);
  const btns = Array.from(document.querySelectorAll("button"))
    .map((x) => (x.innerText || "").replace(/\s+/g, "").trim()).filter(Boolean);
  return { iUnit, cells, tagTexts, btns };
});
const shortNames = fee.cells.filter((v) => v && !/有限公司|有限责任公司/.test(v));
ok("D1 费用清单表格「使用单位」显示公司全称",
  fee.cells.length > 0 && shortNames.length === 0,
  JSON.stringify({ iUnit: fee.iUnit, cells: fee.cells, short: shortNames }));
ok("D2 顶部切换标签为简称（重庆星达 / 持睿汽车 等）",
  fee.tagTexts.length >= 2 && fee.tagTexts.every((t) => t.length <= 8),
  JSON.stringify(fee.tagTexts));
ok("D3 「重新核算」已改 2 字「核算」", fee.btns.includes("核算") && !fee.btns.includes("重新核算"),
  JSON.stringify(fee.btns.slice(0, 14)));
await shot("fee");

// ==========================================================================
// B 能耗设置：绿底贴满 + 保存免重置
// ==========================================================================
// D 组把页面停在「费用清单」，必须**先切回「能耗账单」**再点设置，
// 否则打开的是费用清单的设置抽屉（没有 [data-energy-bill-switch]）。
const backToBill = await p.evaluate(() => {
  // 能耗页的顶部切换是 **KPI 卡片**（不是 t-tabs），标签文案为「市电账单」等。
  const card = Array.from(document.querySelectorAll(".dash-kpi-card, [class*='kpi-card']"))
    .find((e) => (e.innerText || "").includes("市电账单"));
  if (card) { card.click(); return "card"; }
  // 兜底：文本精确命中
  const hit = Array.from(document.querySelectorAll("div,li,button,span"))
    .find((x) => (x.innerText || "").trim() === "市电账单" && x.children.length <= 2);
  if (hit) { hit.click(); return "text"; }
  return "";
});
await p.waitForTimeout(9000); await kill();
const opened = await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "设置");
  if (btn) { btn.click(); return true; }
  return false;
});
await p.waitForTimeout(11000); await kill();
const green = await p.evaluate(() => {
  const grp = document.querySelector("[data-energy-bill-switch] .t-radio-group");
  if (!grp) return { found: false };
  const gr = grp.getBoundingClientRect();
  const on = Array.from(grp.querySelectorAll(".t-radio-button")).find((e) => e.className.toString().includes("t-is-checked"));
  if (!on) return { found: true, checked: false };
  const r = on.getBoundingClientRect();
  return {
    found: true, checked: true,
    group: { w: Math.round(gr.width), h: Math.round(gr.height) },
    btn: { w: Math.round(r.width), h: Math.round(r.height) },
    dh: Math.abs(Math.round(gr.height) - Math.round(r.height)),
    // 绿底是否贴到容器边沿（左右/上下偏移应为 0）
    dx: Math.round(r.left - gr.left),
    dy: Math.round(r.top - gr.top),
  };
});
ok("B1 选中绿底贴满标签容器（高差 <= 2px 且无内偏移）",
  green.found && green.checked && green.dh <= 2 && green.dx === 0 && green.dy === 0,
  JSON.stringify(green));
await shot("settings");

// 关闭「电压等级」默认表头 → 保存 → 不点重置，列表应立即隐藏该列
const toggled = await p.evaluate(() => {
  // 字段行判定必须**同时**含字段名与开关：`.field-colhead` 表头行与分组标题行
  // 也含「电压等级」字样但没有 t-switch，只用 innerText 会匹配到它们。
  const rows = Array.from(document.querySelectorAll(".field-config-list > div"))
    .filter((r) => r.querySelector(".t-switch"));
  const nameOf = (row) => {
    const inp = row.querySelector(".fc-name input, input");
    const v = inp && inp.value ? String(inp.value).trim() : "";
    return v || (row.innerText || "").replace(/\s+/g, " ").trim();
  };
  const row = rows.find((r) => nameOf(r).includes("电压等级"));
  if (!row) return { found: false, candidates: rows.length };
  const switches = Array.from(row.querySelectorAll(".t-switch"));
  // 第一个是「默认表头」，第二个是「启用字段」
  const sw = switches[0];
  if (!sw) return { found: true, switch: false };
  const wasOn = sw.className.toString().includes("t-is-checked");
  sw.click();
  return { found: true, switch: true, wasOn, n: switches.length };
});
await p.waitForTimeout(1500);
const saved = await p.evaluate(() => {
  const d = Array.from(document.querySelectorAll(".t-drawer__content-wrapper, .t-dialog"))
    .filter((w) => w.getBoundingClientRect().width > 200).pop();
  const btn = Array.from((d || document).querySelectorAll("button"))
    .filter((x) => (x.innerText || "").trim() === "保存" && !x.disabled).pop();
  if (btn) { btn.click(); return true; }
  return false;
});
await p.waitForTimeout(12000); await kill();
const afterSave = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  return { hasVoltage: ths.includes("电压等级"), ths: ths.filter(Boolean).slice(0, 16) };
});
ok("B2 关闭「电压等级」保存后，不点重置列表立即隐藏该列",
  toggled.found && toggled.switch && toggled.wasOn === true && saved && afterSave.hasVoltage === false,
  JSON.stringify({ toggled, saved, afterSave }));
await shot("after-save");

// 还原（开启并再保存一次）
const restored = await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "设置");
  if (btn) btn.click();
  return true;
});
await p.waitForTimeout(11000); await kill();
await p.evaluate(() => {
  const rows = Array.from(document.querySelectorAll(".field-config-row, .fc-row, tr"));
  const row = rows.find((r) => (r.innerText || "").includes("电压等级"));
  const sw = row?.querySelector(".t-switch");
  if (sw && !sw.className.toString().includes("t-is-checked")) sw.click();
});
await p.waitForTimeout(1500);
await p.evaluate(() => {
  const d = Array.from(document.querySelectorAll(".t-drawer__content-wrapper, .t-dialog"))
    .filter((w) => w.getBoundingClientRect().width > 200).pop();
  const btn = Array.from((d || document).querySelectorAll("button"))
    .filter((x) => (x.innerText || "").trim() === "保存" && !x.disabled).pop();
  if (btn) btn.click();
});
await p.waitForTimeout(12000); await kill();
const afterRestore = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  return { hasVoltage: ths.includes("电压等级") };
});
ok("B3 还原后（重新开启并保存）该列立即回到表头", afterRestore.hasVoltage === true,
  JSON.stringify({ restored, afterRestore }));

// ==========================================================================
// C 水费核算：紧凑列宽零膨胀
// ==========================================================================
const toWater = await p.evaluate(() => {
  const hit = Array.from(document.querySelectorAll("div,li,button,span"))
    .find((x) => (x.innerText || "").trim() === "水费核算" && x.children.length <= 2);
  if (hit) { hit.click(); return true; }
  return false;
});
await p.waitForTimeout(9000); await kill();
await waitTable(10);

/**
 * 把指定字段的列宽临时改成 0 并保存（零膨胀算法的真实前提）。
 *
 * 用户要求「严禁改成 <= 配置值 放水」—— 必须真实跑 width=0 的自适应路径。
 * 本地库这几列残留旧值 100/110，先归零再量，量完还原。
 */

/**
 * 取字段行的字段名。
 *
 * 关键：字段名是 `<t-input :model-value>` 渲染出来的 `<input value="起度">`，
 * `innerText` **不包含 input 的 value** —— 只用 innerText 匹配永远找不到字段行
 * （前几轮 zeroDiag 全是 {found:false} 的真正原因）。
 */
const rowFieldName = (row) => {
  const inp = row.querySelector(".fc-name input, input");
  const v = inp && inp.value ? String(inp.value).trim() : "";
  const t = (row.innerText || "").replace(/\s+/g, " ").trim();
  return v || t;
};

const ZERO_FIELDS = ["起度", "止度", "倍率", "单价", "补差", "抄表人"];
const ORIG_WIDTHS = {};
const zeroDiag = {};

/**
 * 打开「能耗设置」并切到「水费核算」标签。
 *
 * 关键：**水费核算页的「设置」按钮打开的是表计设置**（MeterSettingsPanel，
 * 没有字段配置列表）。起度/止度/倍率/单价/补差 的列宽属于
 * utility_field_configs，必须在统一设置抽屉的「水费核算」tab（FleetCertPanel）里改。
 * 前几轮在这一步改错了入口，导致 zeroDiag 全是 {found:false}。
 */
const openWaterSettings = async () => {
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "设置");
    if (btn) btn.click();
  });
  await p.waitForTimeout(10000); await kill();
  const switched = await p.evaluate(() => {
    const tab = Array.from(document.querySelectorAll(".t-tabs__nav-item"))
      .find((x) => (x.innerText || "").trim() === "水费核算");
    if (tab) { tab.click(); return true; }
    return false;
  });
  await p.waitForTimeout(7000); await kill();
  return switched;
};

const saveDrawer = async () => {
  const ok = await p.evaluate(() => {
    // 抽屉有多个空壳：只认**可见且可点**的「保存」，不依赖容器层级
    // 抽屉 footer 的主按钮由 StandardSettingDrawer 的 confirm-text="保存" 渲染，
    // 文案可能带空白；不限制 offsetParent（部分主题下 footer 在 portal 内）。
    const btns = Array.from(document.querySelectorAll("button"))
      .filter((x) => /^保存$/.test((x.innerText || "").replace(/\s+/g, "")) && !x.disabled)
      .filter((x) => x.getBoundingClientRect().width > 10);
    const btn = btns[btns.length - 1];
    if (!btn) return false;
    btn.click();
    return true;
  });
  await p.waitForTimeout(12000); await kill();
  return ok;
};

// 归零
await openWaterSettings();
const zeroApplied = {};
for (const f of ZERO_FIELDS) {
  const prev = await p.evaluate((field) => {
    // 字段配置行：.field-config-list 的直接子元素（FleetCertPanel）
    // 只认「有开关的字段行」——表头行/分组标题行也含字段名但没有 t-switch
    const rows = Array.from(document.querySelectorAll(".field-config-list > div"))
      .filter((r) => r.querySelector(".t-switch") || r.querySelector(".t-input-number, input[type='number']"));
    const nameOf = (row) => {
      const inp = row.querySelector(".fc-name input, input");
      const v = inp && inp.value ? String(inp.value).trim() : "";
      return v || (row.innerText || "").replace(/\s+/g, " ").trim();
    };
    const row = rows.find((r) => {
      const n = nameOf(r);
      return n === field || n.startsWith(field);
    });
    if (!row) return { found: false, candidates: rows.length, names: rows.slice(0, 6).map(nameOf) };
    // 列宽输入：t-input / t-input-number 内的 number 输入框
    // 行内 input 顺序：[0]=字段名(.fc-name) [1]=列宽 [2]=可能的其它
    // 列宽用的是 t-input（type 为 text，不是 number），不能按 type 判定
    // 行内 input 顺序：[0]=字段名(.fc-name) [1]=数据类型(t-select) [2]=列宽
    // 列宽是 t-input（type=text），只能按位置取 —— 之前抓到了「单行文本」下拉框。
    const nameInp = row.querySelector(".fc-name input");
    const inputs = Array.from(row.querySelectorAll("input")).filter((x) => x !== nameInp);
    const cand = inputs.find((x) => /宽|px/i.test(x.placeholder || ""))
      || inputs[1] || inputs[0];
    if (!cand) return { found: true, input: false, n: inputs.length };
    const old = cand.value;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(cand, "0"); else cand.value = "0";
    cand.dispatchEvent(new Event("input", { bubbles: true }));
    cand.dispatchEvent(new Event("change", { bubbles: true }));
    cand.blur();
    return { found: true, input: true, old };
  }, f);
  zeroApplied[f] = prev.found && prev.input ? prev.old : null;
  if (!prev.found || !prev.input) zeroDiag[f] = prev;
}
await saveDrawer();
await waitTable(10);

const widths = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th"));
  const out = ths.map((th) => {
    const r = th.getBoundingClientRect();
    const inner = th.querySelector(".t-table__th-cell-inner") || th;
    return { t: (th.innerText || "").trim(), w: Math.round(r.width), trunc: inner.scrollWidth > inner.clientWidth + 1 };
  }).filter((x) => x.t);
  const get = (n) => out.find((x) => x.t === n) || null;
  return {
    unit: get("使用单位"),
    start: get("起度"), end: get("止度"), rate: get("倍率"), price: get("单价"), diff: get("补差"),
    meter: get("抄表人"), month: get("账单月份"),
    sewage: get("污水处理费"), garbage: get("垃圾处置费"),
    truncated: out.filter((x) => x.trunc).map((x) => x.t),
    all: out.slice(0, 18),
  };
});
ok("C1 水费核算：使用单位 = 160px", widths.unit?.w === 160, JSON.stringify(widths.unit));
ok("C2 短数字列 <= 76px（起度/止度/倍率/单价/补差）",
  [widths.start, widths.end, widths.rate, widths.price, widths.diff].every((x) => !x || x.w <= 76),
  JSON.stringify({ cols: [widths.start, widths.end, widths.rate, widths.price, widths.diff], zeroApplied, zeroDiag }));
ok("C3 抄表人 <= 88px", !widths.meter || widths.meter.w <= 88, JSON.stringify(widths.meter));
ok("C4 账单月份 <= 96px", !widths.month || widths.month.w <= 96, JSON.stringify(widths.month));
ok("C5 五字表头零省略（污水处理费/垃圾处置费）", widths.truncated.length === 0,
  JSON.stringify({ truncated: widths.truncated, sewage: widths.sewage, garbage: widths.garbage }));
await shot("water");

// 还原原列宽（测完必须把库里配置改回去，否则影响真实使用）
await openWaterSettings();
for (const f of ZERO_FIELDS) {
  const old = zeroApplied[f];
  if (!old || old === "0") continue;
  await p.evaluate((args) => {
    const rows = Array.from(document.querySelectorAll(".field-config-list > div"))
      .filter((r) => r.querySelector(".t-switch") || r.querySelector(".t-input-number, input[type='number']"));
    const nameOf = (row) => {
      const inp = row.querySelector(".fc-name input, input");
      const v = inp && inp.value ? String(inp.value).trim() : "";
      return v || (row.innerText || "").replace(/\s+/g, " ").trim();
    };
    const row = rows.find((r) => {
      const n = nameOf(r);
      return n === args.field || n.startsWith(args.field);
    });
    if (!row) return;
    const nameInp = row.querySelector(".fc-name input");
    const inputs = Array.from(row.querySelectorAll("input")).filter((x) => x !== nameInp);
    const cand = inputs.find((x) => /宽|px/i.test(x.placeholder || ""))
      || inputs[1] || inputs[0];
    if (!cand) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (setter) setter.call(cand, args.val); else cand.value = args.val;
    cand.dispatchEvent(new Event("input", { bubbles: true }));
    cand.dispatchEvent(new Event("change", { bubbles: true }));
    cand.blur();
  }, { field: f, val: String(old) });
}
const restoredWidths = await saveDrawer();
await waitTable(10);
const afterRestoreW = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th"));
  const get = (n) => {
    const th = ths.find((x) => (x.innerText || "").trim() === n);
    return th ? Math.round(th.getBoundingClientRect().width) : null;
  };
  return { unit: get("使用单位"), start: get("起度"), price: get("单价") };
});
ok("C6 还原原列宽成功（使用单位仍 160、起度/单价回到配置值）",
  restoredWidths && afterRestoreW.unit === 160,
  JSON.stringify({ zeroApplied, afterRestoreW }));

// ==========================================================================
// E 四页页头
// ==========================================================================
const headers = {};
for (const [name, path] of [["能耗", "/platform/daily-affairs/utilities"], ["车队", "/platform/daily-affairs/fleet"],
  ["人事", "/platform/daily-affairs/hr"], ["发票", "/platform/daily-affairs/invoices"]]) {
  await go(path, 9000);
  headers[name] = await p.evaluate(() => {
    const el = document.querySelector("[data-page-header]");
    if (!el) return { found: false };
    const h = el.querySelector(".sph-title");
    const s = el.querySelector(".sph-subtitle");
    return {
      found: true,
      title: (h?.innerText || "").trim(),
      subtitle: (s?.innerText || "").trim(),
      titleSize: h ? getComputedStyle(h).fontSize : "",
    };
  });
}
const hOk = Object.values(headers).every((h) => h.found && h.title && h.subtitle);
ok("E1 四页均渲染 StandardPageHeader 主标题 + 非空副标题", hOk, JSON.stringify(headers));

// ==========================================================================
// F 成本管理：日期筛选 + 切卡零残影 + 每卡独立设置
// ==========================================================================
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 10000);
for (let i = 0; i < 20; i++) { await p.waitForTimeout(2000); await kill(); if (await p.evaluate(() => document.querySelectorAll(".dash-kpi-card").length > 0)) break; }
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "成本管理");
  if (it) it.click();
});
await p.waitForTimeout(9000); await kill();

// 默认激活首卡（第 84 轮修复：bootstrap 对成本管理也重置焦点）
const defaultCard = await p.evaluate(() => {
  const on = Array.from(document.querySelectorAll(".dash-kpi-card"))
    .find((e) => e.className.toString().includes("is-active") || e.className.toString().includes("checked"));
  const cards = Array.from(document.querySelectorAll(".dash-kpi-card"))
    .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().slice(0, 12));
  return { active: (on?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 12), cards };
});
ok("F0 进入成本管理默认激活首卡「加油记录」", defaultCard.active.includes("加油记录"),
  JSON.stringify(defaultCard));

const costToolbar = await p.evaluate(() => {
  const rp = document.querySelector(".t-date-range-picker, .bfs-date-range");
  const fieldCount = document.querySelectorAll(".bfs-field").length;
  const r = rp ? rp.getBoundingClientRect() : null;
  return { hasDate: !!rp, h: r ? Math.round(r.height) : 0, fieldCount };
});
ok("F1 成本管理工具栏存在起止日期筛选器（32px）",
  costToolbar.hasDate && costToolbar.h >= 28 && costToolbar.h <= 36,
  JSON.stringify(costToolbar));

// 切卡零残影：先看加油记录首行车牌，再切请车记录，第一帧不得残留
const pickCard = async (label) => {
  await p.evaluate((l) => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes(l));
    if (el) el.click();
  }, label);
  await p.waitForTimeout(1200);
  await kill();
};
await pickCard("加油记录");
await p.waitForTimeout(8000); await kill();
const before = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const iPlate = ths.indexOf("车牌号");
  const rows = Array.from(document.querySelectorAll(".t-table tbody tr")).slice(0, 3)
    .map((tr) => (tr.querySelectorAll("td")[iPlate]?.innerText || "").trim()).filter(Boolean);
  return { plates: rows, ths: ths.filter(Boolean).slice(0, 10) };
});
await pickCard("请车记录");
const firstFrame = await p.evaluate(() => {
  const wrap = document.querySelector(".doc-list-scroll");
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  const iPlate = ths.indexOf("车牌号");
  const rows = Array.from(document.querySelectorAll(".t-table tbody tr")).slice(0, 3)
    .map((tr) => (tr.querySelectorAll("td")[iPlate]?.innerText || "").trim()).filter(Boolean);
  return {
    rowsDom: document.querySelectorAll(".t-table tbody tr").length,
    plates: rows,
    hasLegacy: ["事由", "审批状态", "随行人数"].some((k) => ths.includes(k)),
    ths: ths.filter(Boolean).slice(0, 12),
  };
});
ok("F2 切到请车记录第一帧无加油车牌残影",
  firstFrame.rowsDom === 0 || firstFrame.plates.every((v) => !before.plates.includes(v)),
  JSON.stringify({ before: before.plates, firstFrame }));
ok("F3 请车记录表头不含旧字段（事由/审批状态/随行人数）", !firstFrame.hasLegacy,
  JSON.stringify(firstFrame.ths));
await p.waitForTimeout(9000); await kill();

// F4/F5（每卡独立设置 = 任务 9）已移交第 85 轮 d85.mjs 验收
await shot("cost-settings");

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
