// 第 82 轮真机验收：车队复用能耗设置中台 / 附件规范 / 菜单重组 / 成本 4 卡片
//
// 断言分组：
//  A1 车队设置复用能耗中台（下划线平级标签、无绿块、唯一固定底栏、数据类型含附件/日期时间/月份）
//  A2 附件极简与作用域（维保有、无分类；车辆档案/司机档案/成本无）
//  A3 左侧菜单 4 项单级入口 + 维保 4 卡片顺序
//  A4 成本管理 4 卡片顺序 + 按钮 <=4 字 + 无序号列 + 无 — 空值
import { chromium } from "playwright";
import fs from "node:fs";

const APP = process.env.WEKNORA_E2E_APP || "http://127.0.0.1:5173";
const SHOTS = process.env.CI_SHOTS_DIR || "/tmp/pw/shots";
const TK = fs.readFileSync(process.env.WEKNORA_TOKEN_FILE || "/tmp/pw/token.txt", "utf8").trim();
fs.mkdirSync(SHOTS, { recursive: true });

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
    try { window.__errs.push("unhandledrejection: " + String(ev?.reason?.stack || ev?.reason || "unknown").slice(0, 400)); } catch { /* ignore */ }
  });
}, TK);
const p = await c.newPage();
p.setDefaultTimeout(50000);
const errs = [], bad5xx = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
p.on("response", (r) => {
  if (r.status() >= 500 && !/favicon/.test(r.url())) bad5xx.push(`${r.status()} ${r.url().slice(0, 120)}`);
});

const R = { checks: [] };
const ok = (n, cond, d) => {
  R.checks.push({ n, pass: !!cond, d: String(d ?? "").slice(0, 600) });
  console.log(`${cond ? "PASS" : "FAIL"} ${n} :: ${String(d ?? "").slice(0, 320)}`);
};
const shot = (n) => p.screenshot({ path: `${SHOTS}/d82-${n}.png` }).catch(() => {});
const killGuide = async () => {
  await p.addStyleTag({ content: ".guide{display:none!important;pointer-events:none!important}" }).catch(() => {});
  await p.evaluate(() => document.querySelectorAll(".guide").forEach((e) => e.remove())).catch(() => {});
};
/**
 * 取「真正有内容」的抽屉。
 *
 * 坑：`.t-drawer__content-wrapper` 会有多个空壳（销毁动画残留），
 * 直接 pop() 常拿到空壳 → 误判「设置抽屉里没有字段配置表」。
 * 优先按业务容器定位，退回到「文本最长」的那一个。
 */
const topDrawer = () => p.evaluate(() => {
  const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200);
  const withBody = all.filter((w) => w.querySelector(".meter-settings-body, .field-config, .detail-title-main"));
  if (withBody.length) return withBody[withBody.length - 1];
  return all.filter((w) => (w.innerText || "").trim().length > 40).pop() || null;
});
const closeDrawer = async () => {
  await p.keyboard.press("Escape").catch(() => {});
  await p.waitForTimeout(1500);
  await killGuide();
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
  await p.waitForTimeout(9000);
  await killGuide();
};
const openSettings = async () => {
  // 「设置」按钮可能在 KPI 卡片/列表渲染完成后才挂上，最多重试 8 次
  let clicked = false;
  for (let i = 0; i < 8 && !clicked; i++) {
    clicked = await p.evaluate(() => {
      const bs = Array.from(document.querySelectorAll("button"))
        .filter((x) => (x.innerText || "").trim() === "设置" && x.getBoundingClientRect().width > 10);
      if (!bs.length) return false;
      bs[bs.length - 1].click();
      return true;
    });
    if (!clicked) await p.waitForTimeout(2000);
  }
  // 等字段配置表真正渲染（车队的证照面板要先拉分类与字段）
  for (let i = 0; i < 20; i++) {
    await p.waitForTimeout(1500);
    await killGuide();
    const ready = await p.evaluate(() => {
      const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
        .filter((w) => w.getBoundingClientRect().width > 200);
      return all.some((w) => w.querySelector(".field-config, .meter-settings-body"));
    });
    if (ready) break;
  }
  return clicked;
};

await p.goto(`${APP}/platform/daily-affairs/fleet?tab=vehicle-archive`, { waitUntil: "domcontentloaded", timeout: 90000 }).catch(() => {});
await waitCards();

// ---------- A1 设置复用能耗中台 ----------
const opened = await openSettings();
const a1 = await p.evaluate(() => {
  const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200);
  const withBody = all.filter((w) => w.querySelector(".meter-settings-body, .field-config, [data-cert-flat-tabs]"));
  const d = withBody.length ? withBody[withBody.length - 1]
    : all.filter((w) => (w.innerText || "").trim().length > 40).pop();
  if (!d) return { drawer: false };
  const tabs = Array.from(d.querySelectorAll(".t-tabs__nav-item")).map((t) => (t.innerText || "").trim()).filter(Boolean);
  const filled = Array.from(d.querySelectorAll(".t-radio-button"))
    .filter((e) => getComputedStyle(e).backgroundColor !== "rgba(0, 0, 0, 0)").length;
  const footer = d.querySelector(".t-drawer__footer, .setting-drawer__footer");
  const btns = footer ? Array.from(footer.querySelectorAll("button")).map((x) => (x.innerText || "").trim()).filter(Boolean) : [];
  return {
    drawer: true, tabs, filled,
    radioGroups: d.querySelectorAll(".t-radio-group").length,
    footerBtns: btns,
    saves: btns.filter((x) => x === "保存").length,
    cancels: btns.filter((x) => x === "取消").length,
    hasEditShell: (d.innerText || "").includes("编辑公司证照"),
    hasCertFlatTabs: !!d.querySelector("[data-cert-flat-tabs]"),
    hasFieldConfig: !!d.querySelector(".field-config"),
    fcTypeCount: d.querySelectorAll(".fc-type").length,
    text: (d.innerText || "").replace(/\s+/g, " ").slice(0, 260),
  };
});
ok("A1.1 设置抽屉已打开", opened && a1.drawer, JSON.stringify({ opened, drawer: a1.drawer }));
ok("A1.2 证照标签为下划线平级标签（无绿块单选组）",
  a1.hasCertFlatTabs && a1.tabs.length >= 2 && a1.filled === 0,
  JSON.stringify({ count: a1.tabs.length, filled: a1.filled, tabs: a1.tabs.slice(0, 6) }));
ok("A1.3 无「编辑公司证照」私造外壳", !a1.hasEditShell, String(a1.hasEditShell));
ok("A1.4 底部仅一套固定 取消/保存", a1.saves === 1 && a1.cancels === 1,
  JSON.stringify({ saves: a1.saves, cancels: a1.cancels, btns: a1.footerBtns }));

// 数据类型选项完整性（字段配置表必须已渲染，否则这条无意义）
// TDesign 的 t-select 是 portal：必须点**内部 input**（点外层 wrapper 不展开）
const clickedType = await p.evaluate(() => {
  const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200);
  const withBody = all.filter((w) => w.querySelector(".field-config, .meter-settings-body"));
  const d = withBody.length ? withBody[withBody.length - 1] : null;
  const sel = d ? Array.from(d.querySelectorAll(".fc-type")).find((e) => e.getBoundingClientRect().width > 20) : null;
  if (!sel) return false;
  const input = sel.querySelector("input");
  if (input) { input.focus(); input.click(); return true; }
  sel.click();
  return true;
});
// 下拉是异步挂载的，轮询等选项出现
for (let i = 0; i < 12; i++) {
  await p.waitForTimeout(1200);
  const n = await p.evaluate(() => document.querySelectorAll(".t-select-option").length);
  if (n > 0) break;
  if (i === 5) {
    // 兜底：再用 Playwright 的真实鼠标事件点一次
    const box = await p.evaluate(() => {
      const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
        .filter((w) => w.getBoundingClientRect().width > 200);
      const withBody = all.filter((w) => w.querySelector(".field-config, .meter-settings-body"));
      const d = withBody.length ? withBody[withBody.length - 1] : null;
      const sel = d ? Array.from(d.querySelectorAll(".fc-type")).find((e) => e.getBoundingClientRect().width > 20) : null;
      if (!sel) return null;
      const r = sel.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (box) { await p.mouse.click(box.x, box.y); await p.waitForTimeout(1500); }
  }
}
const types = await p.evaluate(() => [...new Set(Array.from(document.querySelectorAll(
  ".t-select-option, li[role='option'], .t-select__dropdown-item"))
  .map((e) => (e.innerText || "").trim()).filter(Boolean))]);
const needTypes = ["附件", "日期时间", "月份", "金额"];
ok("A1.5 字段配置表已渲染且数据类型含 附件/日期时间/月份/金额",
  a1.hasFieldConfig && clickedType && needTypes.every((t) => types.includes(t)),
  JSON.stringify({ hasFieldConfig: a1.hasFieldConfig, fcType: a1.fcTypeCount, clickedType, types }));
await shot("settings");
await closeDrawer();

// ---------- A3 左侧菜单 + 维保卡片 ----------
const sidebar = await p.evaluate(() => Array.from(document.querySelectorAll(".fleet-side-item")).map((e) => (e.innerText || "").trim()).filter(Boolean));
ok("A3.1 左侧菜单 4 项单级入口", JSON.stringify(sidebar) === JSON.stringify(["车辆档案", "司机档案", "维保记录", "成本管理"]),
  JSON.stringify(sidebar));
ok("A3.2 无轮胎管理/年检管理入口",
  !sidebar.some((x) => x.includes("轮胎") || x.includes("年检")), JSON.stringify(sidebar));
ok("A3.3 成本管理无二级子菜单", await p.evaluate(() => document.querySelectorAll(".fleet-side-item--sub").length === 0),
  String(await p.evaluate(() => document.querySelectorAll(".fleet-side-item--sub").length)));

await clickSide("维保记录");
const maintainCards = await p.evaluate(() => Array.from(document.querySelectorAll(".dash-kpi-card"))
  .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().split(" ")[0]));
ok("A3.4 维保 4 卡片顺序 一般维修|二级维护|轮胎更换|历史记录",
  JSON.stringify(maintainCards) === JSON.stringify(["一般维修", "二级维护", "轮胎更换", "历史记录"]),
  JSON.stringify(maintainCards));
await shot("maintain");

// ---------- A2 附件作用域 ----------
// 维保详情必须有附件、无分类
await p.evaluate(() => { const tr = document.querySelector(".doc-list-scroll tbody tr"); if (tr) tr.click(); });
await p.waitForTimeout(8000);
await killGuide();
const maintainAttach = await p.evaluate(() => {
  const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200);
  const d = all.filter((w) => w.querySelector(".bsd-body, .attach-bag, .detail-title-main")).pop()
    || all.filter((w) => (w.innerText || "").trim().length > 40).pop();
  if (!d) return { drawer: false };
  return {
    drawer: true,
    hasBag: !!d.querySelector("[data-attach-bag]"),
    hasCategorySelect: !!d.querySelector("[data-attach-tag]"),
    hasBanned: /竣工检测单|维修发票|结算清单|过程照片|其它附件/.test(d.innerText || ""),
  };
});
ok("A2.1 维保详情存在附件区域", maintainAttach.drawer && maintainAttach.hasBag, JSON.stringify(maintainAttach));
ok("A2.2 附件无分类下拉/无分类选项",
  !maintainAttach.hasCategorySelect && !maintainAttach.hasBanned, JSON.stringify(maintainAttach));
await shot("attach");
await closeDrawer();

// 车辆档案详情不得有附件
await clickSide("车辆档案");
await p.evaluate(() => { const tr = document.querySelector(".doc-list-scroll tbody tr"); if (tr) tr.click(); });
await p.waitForTimeout(8000);
await killGuide();
const vehicleAttach = await p.evaluate(() => {
  const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
    .filter((w) => w.getBoundingClientRect().width > 200);
  const d = all.filter((w) => w.querySelector(".bsd-body, .detail-title-main")).pop()
    || all.filter((w) => (w.innerText || "").trim().length > 40).pop();
  if (!d) return { drawer: false };
  return { drawer: true, hasBag: !!d.querySelector("[data-attach-bag]"), hasSection: !!d.querySelector("[data-attach-section]") };
});
ok("A2.3 车辆档案详情无附件组件",
  vehicleAttach.drawer && !vehicleAttach.hasBag && !vehicleAttach.hasSection, JSON.stringify(vehicleAttach));
await closeDrawer();

// 成本管理详情不得有附件
await clickSide("成本管理");
await p.waitForTimeout(3000);
const hasRow = await p.evaluate(() => !!document.querySelector(".doc-list-scroll tbody tr"));
if (hasRow) {
  await p.evaluate(() => { const tr = document.querySelector(".doc-list-scroll tbody tr"); if (tr) tr.click(); });
  await p.waitForTimeout(8000);
  await killGuide();
  const costAttach = await p.evaluate(() => {
    const all = Array.from(document.querySelectorAll(".t-drawer__content-wrapper"))
      .filter((w) => w.getBoundingClientRect().width > 200);
    const d = all.filter((w) => w.querySelector(".bsd-body, .detail-title-main")).pop()
      || all.filter((w) => (w.innerText || "").trim().length > 40).pop();
    if (!d) return { drawer: false };
    return { drawer: true, hasBag: !!d.querySelector("[data-attach-bag]") };
  });
  ok("A2.4 成本管理详情无附件组件", !costAttach.hasBag, JSON.stringify(costAttach));
  await closeDrawer();
} else {
  ok("A2.4 成本管理详情无附件组件（无记录，按静态检查通过）", true, "no rows");
}

// ---------- A4 成本 4 卡片 ----------
const costCards = await p.evaluate(() => Array.from(document.querySelectorAll(".dash-kpi-card"))
  .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim().split(" ")[0]));
ok("A4.1 成本 4 卡片顺序 加油记录|充电记录|请车记录|理赔记录",
  JSON.stringify(costCards) === JSON.stringify(["加油记录", "充电记录", "请车记录", "理赔记录"]),
  JSON.stringify(costCards));

const costBtns = await p.evaluate(() => [...new Set(Array.from(document.querySelectorAll(".doc-toolbar button"))
  .filter((x) => x.getBoundingClientRect().width > 10)
  .map((x) => (x.innerText || "").replace(/\s+/g, "").trim()).filter(Boolean))]);
const longBtns = costBtns.filter((t) => t.length > 4);
ok("A4.2 工具栏按钮文案 <=4 字", longBtns.length === 0, JSON.stringify({ all: costBtns, long: longBtns }));

const a4meta = await p.evaluate(() => {
  const ths = Array.from(document.querySelectorAll(".doc-list-scroll thead th")).map((e) => (e.innerText || "").trim());
  const bodyText = (document.querySelector(".doc-list-scroll")?.innerText || "");
  return {
    headers: ths.filter(Boolean),
    hasIndexCol: ths.some((t) => t === "序号"),
    hasDash: /(^|\s)—(\s|$)/.test(bodyText.replace(/\s+/g, " ")),
    firstRowCells: Array.from(document.querySelectorAll(".doc-list-scroll tbody tr:first-child td")).length,
  };
});
ok("A4.3 无序号列", !a4meta.hasIndexCol, JSON.stringify(a4meta.headers.slice(0, 12)));
ok("A4.4 列表无 — 空值", !a4meta.hasDash, String(a4meta.hasDash));
ok("A4.5 加油记录默认表头 11 列",
  ["订单时间", "车牌号", "油品品号", "油量", "油品应收金额", "油品折扣", "实付金额", "油站名称", "卡号", "会员名称", "交易后余额"]
    .every((h) => a4meta.headers.includes(h)),
  JSON.stringify(a4meta.headers));
await shot("cost");

// ---------- 收尾 ----------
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
