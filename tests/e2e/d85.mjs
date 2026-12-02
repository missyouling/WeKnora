// 第 85 轮真机验收
//
// 断言组：
//  A 唯一白色卡片行风格全站一致（花名册 / 道路运输经营许可证 / 一般维修 / 加油记录 / 电费核算）
//  B 车队一卡一设 + 合并提取规则列 + 六同步免重置
//  C 成本管理 4 卡片各自独立设置（标题 + 字段集合）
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
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 800) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 400)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d85-${n}.png` }).catch(() => {});
const kill = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const sleep = async (ms) => { await p.waitForTimeout(ms); await kill(); };
const go = async (path, ms = 12000) => {
  await p.goto(`${APP}${path}`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
  await sleep(ms);
};
const waitCards = async (max = 25) => {
  for (let i = 0; i < max; i++) {
    await sleep(2000);
    if (await p.evaluate(() => document.querySelectorAll(".dash-kpi-card").length > 0)) return true;
  }
  return false;
};
const clickText = async (txt, sel = "button") => p.evaluate(({ t, s }) => {
  const el = Array.from(document.querySelectorAll(s)).find((x) => (x.innerText || "").replace(/\s+/g, "") === t);
  if (!el) return false;
  el.click();
  return true;
}, { t: txt, s: sel });
const pickCard = async (label) => {
  const hit = await p.evaluate((l) => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes(l));
    if (!el) return false;
    el.click();
    return true;
  }, label);
  await sleep(1600);
  return hit;
};
/** 卡片组必须真的就绪：后端重启后首屏明显变慢，必要时整页重载一次。 */
const ensureCards = async () => {
  if (await waitCards(30)) return true;
  await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 16000);
  return waitCards(30);
};
/**
 * 定位当前设置抽屉。
 *
 * 页面常驻多枚空壳 `.t-drawer`（宽度都是 1920 的遮罩容器），按可见性取最后一个
 * 会命中空壳。唯一可靠的锚点是中台字段配置根节点 —— 它只存在于当前打开的设置抽屉里。
 */
const visibleRoot = `(() => {
  const list = Array.from(document.querySelectorAll('[data-standard-field-config]')).filter((r) => {
    const b = r.getBoundingClientRect();
    return b.width > 0 && b.height > 0;
  });
  return list.pop() || null;
})()`;
const visibleDrawer = `(() => {
  const root = ${visibleRoot};
  if (!root) return null;
  return root.closest('.t-drawer') || root.parentElement;
})()`;
const drawerInfo = async () => p.evaluate(`(() => {
  const d = ${visibleDrawer};
  if (!d) return { found: false };
  const header = d.querySelector('.t-drawer__header, [class*="drawer__header"]');
  const title = (header?.innerText || '').replace(/\\s+/g, ' ').trim();
  const btns = Array.from(d.querySelectorAll('button')).map((x) => (x.innerText || '').replace(/\\s+/g, '')).filter(Boolean);
  const tabs = Array.from(d.querySelectorAll('.t-tabs__nav-item')).map((x) => (x.innerText || '').replace(/\\s+/g, '')).filter(Boolean);
  return {
    found: true,
    title,
    tabs,
    saveCount: btns.filter((t) => t === '保存').length,
    cancelCount: btns.filter((t) => t === '取消').length,
    hasRoot: !!d.querySelector('[data-standard-field-config]'),
    rowCount: d.querySelectorAll('[data-sfcf-row]').length,
  };
})()`);
const styleInfo = async () => p.evaluate(`(() => {
  const root = ${visibleRoot};
  const row = root ? root.querySelector('[data-sfcf-row]') : null;
  if (!root || !row) return { hasRoot: !!root, hasRow: !!row };
  const rs = getComputedStyle(root);
  const cs = getComputedStyle(row);
  const headText = (document.querySelector('.sfcf-head')?.innerText || '').replace(/\\s+/g, ' ').trim();
  return {
    hasRoot: true,
    hasRow: true,
    containerBg: rs.backgroundColor,
    containerRadius: rs.borderRadius,
    rowBg: cs.backgroundColor,
    rowRadius: cs.borderRadius,
    rowBorder: cs.borderColor,
    headText,
    hasLegacyTitle: !!document.querySelector('.field-config-head, .field-config-title'),
  };
})()`);
const closeDrawer = async () => {
  const anyRoot = await p.evaluate(`!!${visibleRoot}`).catch(() => false);
  if (!anyRoot) {
    await p.keyboard.press("Escape").catch(() => {});
    await sleep(1200);
    return false;
  }
  const hit = await p.evaluate(`(() => {
    const d = ${visibleDrawer};
    if (!d) return false;
    const btn = Array.from(d.querySelectorAll('button')).find((x) => (x.innerText || '').replace(/\\s+/g, '') === '取消');
    if (btn) { btn.click(); return true; }
    const close = d.querySelector('.t-drawer__close-btn');
    if (close) { close.click(); return true; }
    return false;
  })()`);
  await sleep(1500);
  return hit;
};
const saveDrawer = async (ms = 9000) => {
  const hit = await p.evaluate(`(() => {
    const d = ${visibleDrawer};
    if (!d) return false;
    const btn = Array.from(d.querySelectorAll('button')).find((x) => (x.innerText || '').replace(/\\s+/g, '') === '保存' && !x.disabled);
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  await sleep(ms);
  return hit;
};
/** 等设置抽屉里的字段配置根节点真正挂载（后端重启后首屏会明显变慢）。 */
const waitRoot = async (max = 20) => {
  for (let i = 0; i < max; i++) {
    await sleep(1500);
    const hit = await p.evaluate(`!!${visibleRoot}`).catch(() => false);
    if (hit) return true;
  }
  return false;
};
const fieldNames = async () => p.evaluate(`(() => {
  const root = ${visibleRoot};
  return root ? Array.from(root.querySelectorAll('[data-sfcf-row]')).map((x) => x.getAttribute('data-sfcf-field') || '') : [];
})()`);

// ==========================================================================
// A 唯一白色卡片行风格全站一致
// ==========================================================================
const styleResults = {};
const grabStyle = async (key) => {
  let snap = { drawer: await drawerInfo(), style: await styleInfo() };
  // 首屏偶发慢渲染：字段根节点没挂上时重开一次（不掩盖真实失败，只吸收抖动）。
  if (!snap.style?.hasRoot) {
    await clickText("设置");
    await waitRoot();
    snap = { drawer: await drawerInfo(), style: await styleInfo() };
  }
  styleResults[key] = snap;
};

// A1 人事花名册设置
await go("/platform/daily-affairs/hr", 14000);
await waitCards(12);
await clickText("设置");
await waitRoot();
await grabStyle("花名册");
await shot("A-roster");

// A2 车队道路运输经营许可证
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 14000);
await ensureCards();
await pickCard("道路运输经营许可证");
await sleep(8000);
await clickText("设置");
await waitRoot();
await grabStyle("道路运输经营许可证");
await shot("A-license");
await closeDrawer();

// A3 维保一般维修
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "维保记录");
  if (it) it.click();
});
await sleep(9000);
await waitCards(10);
await pickCard("一般维修");
await sleep(7000);
await clickText("设置");
await waitRoot();
await grabStyle("一般维修");
await shot("A-maintain");
await closeDrawer();

// A4 成本加油记录
await closeDrawer();
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "成本管理");
  if (it) it.click();
});
await sleep(9000);
await waitCards(10);
await pickCard("加油记录");
await sleep(6000);
await clickText("设置");
await waitRoot();
await grabStyle("加油记录");
await shot("A-fuel");
await closeDrawer();

// A5 能耗 · 电费核算
await go("/platform/daily-affairs/utilities", 13000);
await waitCards(10);
await clickText("设置");
await waitRoot();
await p.evaluate(() => {
  const tab = Array.from(document.querySelectorAll(".t-tabs__nav-item")).find((x) => (x.innerText || "").trim() === "电费核算");
  if (tab) tab.click();
});
await sleep(8000);
await grabStyle("电费核算");
await shot("A-electric");
await closeDrawer();

const styleOk = Object.entries(styleResults).every(([, v]) =>
  v.style?.hasRoot && v.style?.hasRow
  && /rgb\(247, 248, 250\)/.test(v.style.containerBg)
  && /10px/.test(v.style.containerRadius)
  && /rgb\(255, 255, 255\)/.test(v.style.rowBg)
  && /8px/.test(v.style.rowRadius)
  && /rgb\(235, 238, 245\)/.test(v.style.rowBorder)
  && v.style.hasLegacyTitle === false
  && v.drawer?.saveCount === 1 && v.drawer?.cancelCount === 1);
const styleDetail = Object.fromEntries(Object.entries(styleResults).map(([k, v]) => [k, {
  title: v.drawer?.title || "",
  root: v.style?.hasRoot, row: v.style?.hasRow,
  bg: v.style?.containerBg, cr: v.style?.containerRadius,
  rbg: v.style?.rowBg, rr: v.style?.rowRadius, rb: v.style?.rowBorder,
  legacy: v.style?.hasLegacyTitle, save: v.drawer?.saveCount, cancel: v.drawer?.cancelCount,
}]));
ok("A1 五处设置：同一浅灰容器 + 白色圆角卡片行 + 无「字段配置」标题 + 唯一底部保存/取消",
  styleOk, JSON.stringify(styleDetail));

// ==========================================================================
// B 车队一卡一设 + 提取规则列 + 六同步免重置
// ==========================================================================
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 15000);
await ensureCards();
await sleep(4000);

// B1 道路运输经营许可证
await pickCard("道路运输经营许可证");
await sleep(8000);
await clickText("设置");
await waitRoot();
const lic = await drawerInfo();
const licExtra = await p.evaluate(`(() => {
  const d = ${visibleDrawer};
  return {
    rules: d ? d.querySelectorAll('[data-sfcf-rule]').length : 0,
    advanced: !!d?.querySelector('[data-extract-advanced]'),
    testBtn: !!d?.querySelector('[data-extract-test]'),
    hasRulesTab: Array.from(d?.querySelectorAll('.t-tabs__nav-item') || []).some((x) => (x.innerText || '').includes('提取规则')),
    otherCerts: ['道路运输证', '车辆登记证书', '行驶证', '保险单'].filter((n) =>
      Array.from(d?.querySelectorAll('.t-tabs__nav-item') || []).some((x) => (x.innerText || '').trim() === n)),
  };
})()`);
ok("B1 许可证设置：标题正确、无其它证照标签、无独立提取规则标签页",
  lic.title === "道路运输经营许可证设置" && licExtra.otherCerts.length === 0 && !licExtra.hasRulesTab,
  JSON.stringify({ title: lic.title, tabs: lic.tabs, other: licExtra.otherCerts }));
ok("B2 许可证设置：字段行内直接有正则列 + 高级模式 + 测试",
  licExtra.rules > 0 && licExtra.advanced && licExtra.testBtn,
  JSON.stringify(licExtra));
await shot("B-license-settings");

// B3 六同步免重置：挑一个当前**在表头**且可写的字段，关掉默认表头 → 保存 → 立即从表头消失
const headerHas = async (name) => p.evaluate((n) => {
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  return ths.includes(n);
}, name);
const pickVisibleField = async () => p.evaluate(`(() => {
  const root = ${visibleRoot};
  if (!root) return "";
  const ths = new Set(Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim()));
  const row = Array.from(root.querySelectorAll("[data-sfcf-row]")).find((r) => {
    const n = r.getAttribute("data-sfcf-field") || "";
    return n && ths.has(n) && !r.classList.contains("is-locked");
  });
  return row ? (row.getAttribute("data-sfcf-field") || "") : "";
})()`);
const targetField = await pickVisibleField();
const toggleDefault = async (f) => p.evaluate(({ field, rootSel }) => {
  const roots = Array.from(document.querySelectorAll(rootSel)).filter((r) => r.getClientRects().length > 0);
  const root = roots.pop() || document.querySelectorAll(rootSel)[document.querySelectorAll(rootSel).length - 1];
  const row = root?.querySelector(`[data-sfcf-row][data-sfcf-field="${field}"]`);
  const sw = row?.querySelectorAll(".t-switch")[0];
  if (!sw) return false;
  sw.click();
  return true;
}, { field: f, rootSel: "[data-standard-field-config]" });

const beforeHeader = targetField ? await headerHas(targetField) : null;
const toggled = targetField ? await toggleDefault(targetField) : false;
const saved = toggled ? await saveDrawer(12000) : false;
const afterHeader = targetField ? await headerHas(targetField) : null;
ok("B3 关闭默认表头并保存：不点重置即同步列表表头",
  !!targetField && toggled && saved && beforeHeader === true && afterHeader === false,
  JSON.stringify({ targetField, beforeHeader, afterHeader, toggled, saved }));

// 还原：再切一次并保存
if (targetField && toggled) {
  await clickText("设置");
  await waitRoot();
  await toggleDefault(targetField);
  await saveDrawer(11000);
  const restoredHeader = await headerHas(targetField);
  ok("B4 还原后表头恢复原状", restoredHeader === true, JSON.stringify({ targetField, restoredHeader }));
}

// B5 保险单：标题 + 交强险/商业险/险种类别
await pickCard("保险单");
await sleep(8000);
await clickText("设置");
await waitRoot();
const ins = await drawerInfo();
const insTabs = await p.evaluate(`(() => {
  const d = ${visibleDrawer};
  const txt = (d?.innerText || '').replace(/\\s+/g, ' ');
  return ['交强险', '商业险', '险种类别'].filter((n) => txt.includes(n));
})()`);
ok("B5 保险单设置：标题为「保险单设置」且保留三类标签",
  ins.title === "保险单设置" && insTabs.length === 3,
  JSON.stringify({ title: ins.title, tabs: ins.tabs, insTabs }));
await shot("B-insurance");
await closeDrawer();

// ==========================================================================
// B6 能耗设置跨标签草稿：市电账单改默认表头 → 切电费核算 → 点保存 → 已落库
// ==========================================================================
const apiIsDefault = async (scope, cat, field) => p.evaluate(async ({ sc, c, f, token }) => {
  const r = await fetch(`/api/v1/fleet/categories?scope=${sc}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = await r.json();
  const hit = (j.data || []).find((x) => x.name === c);
  const sub = (hit?.subs || []).find((x) => x.name === f);
  return sub ? !!sub.is_default : null;
}, { sc: scope, c: cat, f: field, token: TK });

await go("/platform/daily-affairs/utilities", 14000);
await waitCards(12);
await clickText("设置");
await waitRoot();
// 能耗抽屉只显示当前分组的字段（默认「账单概况」），不必与列表表头对名字：
// 取第一个可写字段即可验证「切标签草稿不丢」。
const billField = await p.evaluate(`(() => {
  const root = ${visibleRoot};
  if (!root) return "";
  const row = Array.from(root.querySelectorAll("[data-sfcf-row]")).find((r) => !r.classList.contains("is-locked"));
  return row ? (row.getAttribute("data-sfcf-field") || "") : "";
})()`);
const billBefore = billField ? await apiIsDefault("energy", "市电账单", billField) : null;
const billToggled = billField ? await toggleDefault(billField) : false;
// 切到另一个标签（旧实现会把市电的草稿丢掉）
await p.evaluate(() => {
  const tab = Array.from(document.querySelectorAll(".t-tabs__nav-item")).find((x) => (x.innerText || "").trim() === "电费核算");
  if (tab) tab.click();
});
await sleep(7000);
const billSaved = await saveDrawer(13000);
const billAfter = billField ? await apiIsDefault("energy", "市电账单", billField) : null;
ok("B6 能耗跨标签：市电改默认表头 → 切电费核算 → 保存，变更完整落库",
  !!billField && billToggled && billSaved && billBefore !== null && billAfter === !billBefore,
  JSON.stringify({ billField, billBefore, billAfter, billToggled, billSaved }));
await closeDrawer();

// 还原市电默认表头
if (billField && billToggled) {
  await clickText("设置");
  await waitRoot();
  await toggleDefault(billField);
  await p.evaluate(() => {
    const tab = Array.from(document.querySelectorAll(".t-tabs__nav-item")).find((x) => (x.innerText || "").trim() === "电费核算");
    if (tab) tab.click();
  });
  await sleep(6000);
  await saveDrawer(12000);
  const restored = await apiIsDefault("energy", "市电账单", billField);
  ok("B7 能耗还原默认表头成功", restored === billBefore, JSON.stringify({ billField, restored }));
}
await closeDrawer();

// ==========================================================================
// C 成本管理 4 卡片各自独立设置
// ==========================================================================
// B6 已跳到能耗页面，必须先回到车队再切「成本管理」侧边项。
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 15000);
await ensureCards();
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "成本管理");
  if (it) it.click();
});
await sleep(9000);
await waitCards(10);

const COST_CASES = [
  { card: "加油记录", must: ["订单时间", "油品品号", "油量"], deny: ["交易类型", "消费类型", "油品/电价类型"] },
  { card: "充电记录", must: ["开始充电时间", "站点名称", "充电量"], deny: ["交易类型"] },
  { card: "请车记录", must: ["用车时间", "平台", "运费"], deny: ["交易类型"] },
  { card: "理赔记录", must: ["出险日期", "报案号", "理赔金额"], deny: ["交易类型"] },
];
const costResults = {};
for (const cs of COST_CASES) {
  await pickCard(cs.card);
  await sleep(6000);
  await clickText("设置");
  await waitRoot();
  const d = await drawerInfo();
  const names = await fieldNames();
  costResults[cs.card] = {
    title: d.title,
    count: names.length,
    missing: cs.must.filter((n) => !names.includes(n)),
    denied: cs.deny.filter((n) => names.includes(n)),
  };
  await shot(`C-${cs.card}`);
  await closeDrawer();
}
const costOk = COST_CASES.every((cs) => {
  const r = costResults[cs.card];
  return r && r.title === `${cs.card}设置` && r.missing.length === 0 && r.denied.length === 0;
});
ok("C1 成本 4 卡片：标题与字段各自独立绑定（不再错误打开旧「加油充电」）", costOk, JSON.stringify(costResults));
ok("C2 成本 4 卡片：字段数 26 / 44 / 15 / 15",
  costResults["加油记录"]?.count === 26 && costResults["充电记录"]?.count === 44
  && costResults["请车记录"]?.count === 15 && costResults["理赔记录"]?.count === 15,
  JSON.stringify(Object.fromEntries(Object.entries(costResults).map(([k, v]) => [k, v.count]))));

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
