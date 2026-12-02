// 第 86 轮真机验收
//
// 断言组：
//  A 活体标准 Demo（页头 / KPI / 筛选 / 紧凑列宽表 / 两种设置抽屉 / 两种详情抽屉 / 变色校验）
//  B 全站编辑抽屉像素与手柄一致性（6 个业务抽屉：手柄几何 / 底栏 / 标题样式 / 宽度与栅格）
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
const errs = [], bad5xx = [], apiHits = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 220)); });
p.on("request", (r) => { if (/\/api\/v1\//.test(r.url())) apiHits.push(r.url()); });
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 900) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 420)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d86-${n}.png` }).catch(() => {});
const kill = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
const sleep = async (ms) => { await p.waitForTimeout(ms); await kill(); };
const go = async (path, ms = 12000) => {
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
const clickFirstRow = async () => {
  const hit = await p.evaluate(() => {
    const tr = document.querySelector(".t-table tbody tr");
    if (!tr) return false;
    tr.click();
    return true;
  });
  await sleep(4000);
  return hit;
};
/**
 * 只认真正打开的抽屉。
 *
 * 页面常驻多枚「已渲染但关闭」的抽屉壳（实测 6 个 content-wrapper 都有尺寸且
 * opacity=1），不能按尺寸/透明度判定 —— 唯一可靠信号是根节点带 `t-drawer--open`。
 */
const visibleWrapper = `Array.from(document.querySelectorAll('.t-drawer__content-wrapper')).filter((w) => {
  const d = w.closest('.t-drawer');
  if (!d || !d.classList.contains('t-drawer--open')) return false;
  const r = w.getBoundingClientRect();
  return r.width > 200 && getComputedStyle(w).visibility !== 'hidden';
}).pop()`;

// ==========================================================================
// A 活体标准 Demo
// ==========================================================================
await go("/platform/daily-affairs/_standard-demo", 16000);
const demo = await p.evaluate(() => {
  const text = (s) => (document.querySelector(s)?.innerText || "").replace(/\s+/g, " ").trim();
  const ths = Array.from(document.querySelectorAll(".t-table th")).map((e) => (e.innerText || "").trim());
  return {
    header: { title: text("[data-page-header] .sph-title"), sub: text("[data-page-header] .sph-subtitle") },
    kpiCount: document.querySelectorAll(".dash-kpi-card").length,
    hasFilter: !!document.querySelector(".bfs-date-range"),
    ths,
    hasFoot: /合计/.test(text(".t-table tfoot")),
    spacer: !!document.querySelector(".da-spacer-col, th:last-child"),
    demoRoot: !!document.querySelector("[data-standard-demo]"),
  };
});
ok("A1 Demo 页头 + 2 张 KPI + 筛选栏 + 紧凑表 + 合计行",
  demo.demoRoot && demo.header.title === "标准样板" && demo.header.sub.length > 0
  && demo.kpiCount === 2 && demo.hasFilter && demo.ths.length >= 5 && demo.hasFoot,
  JSON.stringify(demo));

// 设置抽屉：普通态
await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll("button")).find((x) => (x.innerText || "").trim() === "设置");
  if (btn) btn.click();
});
await sleep(4000);
const settingsForm = await p.evaluate(() => {
  const w = document.querySelector("[data-standard-field-config]");
  const d = w?.closest(".t-drawer");
  return {
    hasRoot: !!w,
    rows: w ? w.querySelectorAll("[data-sfcf-row]").length : 0,
    ruleCols: w ? w.querySelectorAll("[data-sfcf-rule]").length : 0,
    title: (d?.querySelector(".t-drawer__header")?.innerText || "").trim(),
  };
});
ok("A2 Demo 设置抽屉：普通字段模式（无规则列）",
  settingsForm.hasRoot && settingsForm.rows === 5 && settingsForm.ruleCols === 0,
  JSON.stringify(settingsForm));

// 切到提取规则列模式
await p.evaluate(() => {
  const sw = document.querySelector("[data-demo-extract-toggle]");
  if (sw) sw.click();
});
await sleep(1500);
const settingsRule = await p.evaluate(() => {
  const w = document.querySelector("[data-standard-field-config]");
  return {
    ruleCols: w ? w.querySelectorAll("[data-sfcf-rule]").length : 0,
    hasHead: !!w?.querySelector(".sfcf-h-rule"),
  };
});
ok("A3 Demo 设置抽屉：含提取规则列模式", settingsRule.ruleCols === 5 && settingsRule.hasHead,
  JSON.stringify(settingsRule));
await shot("A-demo-settings");
await p.keyboard.press("Escape");
await sleep(1500);

// 详情抽屉：普通表单（8 类型 + 变色校验）—— 第 87 轮起改为点击表格行
await p.evaluate(() => {
  const tr = document.querySelector(".t-table tbody tr");
  if (tr) tr.click();
});
await sleep(3000);
const formDrawer = await p.evaluate(`(() => {
  const w = ${visibleWrapper};
  if (!w) return { found: false };
  const text = (w.innerText || "").replace(/\\s+/g, " ");
  return {
    found: true,
    mode: w.closest('.t-drawer')?.getAttribute('data-detail-mode') || '',
    hasHandle: !!w.querySelector('.panel-resize-handle'),
    hasFooter: !!w.querySelector('.t-drawer__footer'),
    labels: ['名称','编号','金额','日期','日期时间','月份','备注','附件'].filter((n) => text.includes(n)),
    title: (w.closest('.t-drawer')?.querySelector('.t-drawer__header')?.innerText || '').trim(),
  };
})()`);
ok("A4 Demo 详情抽屉（form）：8 种字段 + 原生手柄 + 底栏",
  formDrawer.found && formDrawer.mode === "form" && formDrawer.hasHandle && formDrawer.hasFooter
  && formDrawer.labels.length === 8,
  JSON.stringify(formDrawer));
await shot("A-demo-form");

// 纯变色校验：清空名称点保存 → 输入框 error，不出红字
const nameSel = `(() => {
  const w = ${visibleWrapper};
  if (!w) return null;
  const item = Array.from(w.querySelectorAll('.t-form__item')).find((x) => (x.innerText || '').includes('名称'));
  return item ? item.querySelector('input') : null;
})()`;
await p.evaluate(`(() => { const i = ${nameSel}; if (i) { i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); } })()`);
await p.evaluate(`(() => {
  const w = ${visibleWrapper};
  const btn = Array.from(w.querySelectorAll('button')).find((x) => (x.innerText || '').trim() === '保存');
  if (btn) btn.click();
})()`);
await sleep(1200);
const validate = await p.evaluate(`(() => {
  const w = ${visibleWrapper};
  const item = Array.from(w.querySelectorAll('.t-form__item')).find((x) => (x.innerText || '').includes('名称'));
  const input = item?.querySelector('input');
  const wrap = input?.closest('.t-input');
  return {
    stillOpen: !!w,
    status: wrap?.className || '',
    hasRedText: /输入有误|不能为空|请填写名称/.test(w?.innerText || ''),
  };
})()`);
ok("A5 Demo 纯变色校验：控件标红且无红字提示条",
  validate.stillOpen && /t-is-error|t-input--error|is-error/.test(validate.status) && !validate.hasRedText,
  JSON.stringify(validate));
await p.keyboard.press("Escape");
await sleep(1200);

// 分栏抽屉 —— 切到「单据档案」卡片后点首行
await p.evaluate(() => {
  const card = Array.from(document.querySelectorAll(".dash-kpi-card")).find((e) => (e.innerText || "").includes("单据档案"));
  if (card) card.click();
});
await sleep(4000);
await p.evaluate(() => {
  const tr = document.querySelector(".t-table tbody tr");
  if (tr) tr.click();
});
await sleep(2500);
const splitInfo = await p.evaluate(`(() => {
  const w = ${visibleWrapper};
  if (!w) return { found: false };
  const d = w.closest('.t-drawer');
  return {
    found: true,
    mode: d?.getAttribute('data-detail-mode') || '',
    width: Math.round(w.getBoundingClientRect().width),
    hasPreview: !!w.querySelector('[data-demo-preview]'),
    hasSplitForm: !!w.querySelector('[data-demo-split-form]'),
  };
})()`);
ok("A6 Demo 分栏抽屉：mode=split、>=960 宽、左预览右表单",
  splitInfo.found && splitInfo.mode === "split" && splitInfo.width >= 960 && splitInfo.hasPreview && splitInfo.hasSplitForm,
  JSON.stringify(splitInfo));
await shot("A-demo-split");
await p.keyboard.press("Escape");
await sleep(1000);

// Demo 零后端请求：只允许鉴权 / 租户 / 知识库列表等全局请求，不允许业务数据请求
const demoApi = apiHits.filter((u) => /\/api\/v1\/(fleet|hr|energy|invoice|utility)/.test(u));
ok("A7 Demo 零业务后端请求", demoApi.length === 0, JSON.stringify(demoApi.slice(0, 4)));
ok("A8 Demo 渲染 0 console.error", errs.length === 0, JSON.stringify(errs.slice(0, 3)));

// ==========================================================================
// B 全站编辑抽屉像素与手柄一致性
// ==========================================================================
const probes = [];
const probeDrawer = async (label) => {
  const info = await p.evaluate(`(() => {
    const w = ${visibleWrapper};
    if (!w) return { found: false };
    const d = w.closest('.t-drawer');
    const dr = w.getBoundingClientRect();
    const handle = w.querySelector('.panel-resize-handle');
    const hr = handle ? handle.getBoundingClientRect() : null;
    const footer = w.querySelector('.t-drawer__footer');
    const fr = footer ? footer.getBoundingClientRect() : null;
    const btns = footer ? Array.from(footer.querySelectorAll('button')) : [];
    const find = (t) => btns.find((x) => (x.innerText || '').replace(/\\s+/g, '') === t);
    const cancel = find('取消') || find('关闭');
    const save = find('保存');
    const cr = cancel ? cancel.getBoundingClientRect() : null;
    const sr = save ? save.getBoundingClientRect() : null;
    const titleEl = d?.querySelector('.setting-drawer__title');
    const tcs = titleEl ? getComputedStyle(titleEl) : null;
    const grid = w.querySelector('.bsd-fields, .sdd-grid');
    const gcs = grid ? getComputedStyle(grid) : null;
    return {
      found: true,
      drawer: { x: Math.round(dr.left), w: Math.round(dr.width) },
      handle: hr ? { dx: Math.round(hr.left - dr.left), w: Math.round(hr.width), h: Math.round(hr.height), cls: handle.className } : null,
      footer: fr ? { h: Math.round(fr.height), top: Math.round(fr.top) } : null,
      cancel: cr ? { w: Math.round(cr.width), h: Math.round(cr.height), x: Math.round(cr.left - dr.left) } : null,
      save: sr ? { w: Math.round(sr.width), h: Math.round(sr.height), x: Math.round(sr.left - dr.left), bg: getComputedStyle(save).backgroundColor, cls: save.className, disabled: save.disabled } : null,
      title: { text: (titleEl?.innerText || '').trim(), size: tcs?.fontSize || '', weight: tcs?.fontWeight || '' },
      gridCols: gcs?.gridTemplateColumns || '',
      dash: (w.innerText || '').includes('—'),
    };
  })()`);
  probes.push({ label, ...info });
  return info;
};

const clickPrimary = async () => {
  const hit = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button"))
      .find((x) => ["新增", "上传证照", "上传文件", "上传"].includes((x.innerText || "").replace(/\s+/g, "")));
    if (!btn) return false;
    btn.click();
    return true;
  });
  await sleep(3500);
  return hit;
};
const openAndProbe = async (label, path, prep) => {
  await go(path, 13000);
  await waitRows(20);
  if (prep) { await prep(); }
  let hit = await clickFirstRow();
  if (hit) {
    const opened = await p.evaluate(`!!${visibleWrapper}`);
    if (!opened) hit = false;
  }
  // 行详情不可用（该卡片暂无记录）时退化为「新增」——同样是 StandardDetailDrawer。
  if (!hit) hit = await clickPrimary();
  if (!hit) { probes.push({ label, found: false, reason: "no-row-no-primary" }); return; }
  await sleep(3000);
  let info = await probeDrawer(label);
  // 首屏偶发慢：抽屉没起来时再点一次行（不掩盖真实缺失，只吸收抖动）。
  if (!info?.found) {
    await p.keyboard.press("Escape");
    await sleep(1500);
    await clickFirstRow();
    await sleep(3500);
    probes.pop();
    info = await probeDrawer(label);
  }
  await p.keyboard.press("Escape");
  await sleep(1200);
};

// B1 人事花名册详情
await openAndProbe("人事花名册", "/platform/daily-affairs/hr");

// B2 人事宿舍详情（切到宿舍胶囊）
await go("/platform/daily-affairs/hr", 13000);
await waitRows(20);
await p.evaluate(() => {
  const tab = Array.from(document.querySelectorAll(".hr-tab, .t-tabs__nav-item"))
    .find((x) => (x.innerText || "").includes("宿舍"));
  if (tab) tab.click();
});
await sleep(6000);
await waitRows(15);
await clickFirstRow();
await sleep(3500);
await probeDrawer("人事宿舍");
await p.keyboard.press("Escape");
await sleep(1200);

// B3 能耗电费记录
await go("/platform/daily-affairs/utilities", 13000);
await waitRows(18);
// 市电账单（默认标签）本身就是电费台账；点第一行即「编辑电费记录」。
await clickFirstRow();
await sleep(3500);
// 能耗账单的详情是「整页详情视图」，抽屉入口是「编辑字段」按钮。
if (!(await p.evaluate(`!!${visibleWrapper}`))) {
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll("button"))
      .find((x) => (x.innerText || "").replace(/\s+/g, "") === "编辑字段");
    if (btn) btn.click();
  });
  await sleep(3500);
}
// 仍无数据行时退化为「新增」（同样是 StandardDetailDrawer）。
if (!(await p.evaluate(`!!${visibleWrapper}`))) await clickPrimary();
await sleep(3500);
await probeDrawer("能耗电费");
await p.keyboard.press("Escape");
await sleep(1200);

// B4 车队档案详情
await openAndProbe("车队档案", "/platform/daily-affairs/fleet?tab=vehicle-archive");

// B5 维保详情
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 13000);
await sleep(3000);
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "维保记录");
  if (it) it.click();
});
await sleep(7000);
await waitRows(15);
await p.evaluate(() => {
  const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes("一般维修"));
  if (el) el.click();
});
await sleep(6000);
await clickFirstRow();
await sleep(3500);
await probeDrawer("维保详情");
await p.keyboard.press("Escape");
await sleep(1200);

// B6 加油记录详情
await go("/platform/daily-affairs/fleet?tab=vehicle-archive", 13000);
await sleep(3000);
await p.evaluate(() => {
  const it = Array.from(document.querySelectorAll(".fleet-side-item")).find((e) => (e.innerText || "").trim() === "成本管理");
  if (it) it.click();
});
await sleep(8000);
await waitRows(15);
await p.evaluate(() => {
  const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((q) => (q.innerText || "").includes("加油记录"));
  if (el) el.click();
});
await sleep(6000);
await clickFirstRow();
await sleep(3500);
await probeDrawer("加油记录");
await p.keyboard.press("Escape");
await sleep(1000);

// ---- 一致性判定 ----
const valid = probes.filter((x) => x.found && x.handle && x.footer && x.cancel && x.save);
ok("B0 六个业务抽屉全部打开并渲染基座要素", valid.length === 6,
  JSON.stringify(probes.map((x) => ({ label: x.label, found: !!x.found, handle: !!x.handle, footer: !!x.footer }))));

const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;
const handleOk = valid.length === 6 && valid.every((x) =>
  /panel-resize-handle/.test(x.handle.cls) && near(x.handle.dx, valid[0].handle.dx) && near(x.handle.w, valid[0].handle.w) && near(x.handle.h, valid[0].handle.h));
ok("B1 六处抽屉均用 PanelResizeHandle（几何误差 <= 1px）", handleOk,
  JSON.stringify(valid.map((x) => ({ label: x.label, handle: x.handle }))));

const base = valid[0] || { footer: {}, cancel: {}, save: {}, drawer: {} };
const rightGap = (d, b) => d.drawer.w - (b.x + b.w);
const footerDiff = (x) => ({
  label: x.label, footerH: x.footer.h, cancelW: x.cancel.w, cancelH: x.cancel.h,
  saveW: x.save.w, saveH: x.save.h, gapCancel: rightGap(x, x.cancel), gapSave: rightGap(x, x.save),
});
const footerOk = valid.length === 6 && valid.every((x) =>
  near(x.footer.h, base.footer.h) && near(x.cancel.w, base.cancel.w) && near(x.cancel.h, base.cancel.h)
  && near(x.save.w, base.save.w) && near(x.save.h, base.save.h)
  && near(rightGap(x, x.save), rightGap(base, base.save))
  && near(rightGap(x, x.cancel), rightGap(base, base.cancel)));
ok("B2 六处抽屉底栏高度与取消/保存按钮尺寸位置一致（<= 1px）", footerOk,
  JSON.stringify(valid.map(footerDiff)));

const saveThemeOk = valid.length === 6 && valid.every((x) => /t-button--theme-primary/.test(x.save.cls || ''));
// 品牌色从页面上任意「未禁用」的主按钮取（禁用态会被 TDesign 淡化到 55%）。
const brandBg = await p.evaluate(() => {
  const btn = Array.from(document.querySelectorAll(".t-button--theme-primary"))
    .find((x) => !x.className.includes("t-is-disabled"));
  return btn ? getComputedStyle(btn).backgroundColor : "";
});
// 实心绿底 = 项目主题 token（theme.css --td-brand-color，当前 #07c05f）。
// 六处按钮必须同色同主题；禁用态由 TDesign 淡化到 55%，因此用全局非禁用主按钮取基准色。
const enabledBgs = valid.filter((x) => !x.save.disabled).map((x) => x.save.bg);
const disabledBgs = valid.filter((x) => x.save.disabled).map((x) => x.save.bg);
const enabledOk = enabledBgs.length >= 1 && enabledBgs.every((bg) => bg === brandBg);
const disabledOk = new Set(disabledBgs).size <= 1;
ok("B3 保存按钮：六处同一主题实心绿底（启用 = --td-brand-color，禁用态同色淡化）",
  saveThemeOk && enabledOk && disabledOk,
  JSON.stringify({ brandBg, enabledBgs, disabledBgs }));

const titleOk = valid.length === 6 && valid.every((x) =>
  x.title.text.length > 0 && x.title.text.length <= 12 && x.title.size === valid[0].title.size && x.title.weight === valid[0].title.weight);
ok("B4 抽屉标题样式一致且简洁（<= 12 字）", titleOk,
  JSON.stringify(valid.map((x) => ({ label: x.label, title: x.title }))));

const widthOk = valid.length === 6 && valid.every((x) => x.drawer.w >= 680 && x.gridCols.split(" ").length >= 2);
ok("B5 抽屉最小宽度 >= 680 且双列栅格成立", widthOk,
  JSON.stringify(valid.map((x) => ({ label: x.label, w: x.drawer.w, cols: x.gridCols }))));

const dashFree = valid.length === 6 && valid.every((x) => x.dash === false);
ok("B6 抽屉内无「—」空值占位", dashFree, JSON.stringify(valid.filter((x) => x.dash).map((x) => x.label)));

await shot("B-drawers");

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
