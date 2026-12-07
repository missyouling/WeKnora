// 第 98 轮门禁：发票管理动态配置架构（一卡一设 / 动态卡片 / 胶囊分组 / 可逆内置）+ Demo 反向同步，1920×1080。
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
/**
 * 切换卡片（加固版）。
 *
 * 真机坑：页面刷新后卡片是异步渲染的，若在 `.dash-kpi-card` 还没出现时执行点击，
 * `find()` 返回 undefined，点击静默落空 —— 后续所有断言都停在旧卡片上
 * （真机表现：点了「其它票据」，设置抽屉标题仍是「能耗发票设置」）。
 * 因此这里「等卡片出现 → 点击 → 等激活态」三步循环重试。
 */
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
/** 轮询等待卡片出现（改名/新增后页面会重拉卡片与列定义，耗时不确定）。 */
async function waitCard(label, tries = 12) {
  for (let i = 0; i < tries; i++) {
    const cs = await cards();
    if (cs.some((x) => x.startsWith(label))) return true;
    await sleep(800);
    await killGuide();
  }
  return false;
}
const clickTab = async (label) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    await killGuide();
    const exists = await p.evaluate((t) => Array.from(document.querySelectorAll("[data-invoice-subtab]"))
      .some((x) => (x.innerText || "").trim() === t), label);
    if (!exists) { await sleep(800); continue; }
    await p.evaluate((t) => {
      Array.from(document.querySelectorAll("[data-invoice-subtab]")).find((x) => (x.innerText || "").trim() === t)?.click();
    }, label);
    for (let i = 0; i < 10; i++) {
      await sleep(600);
      await killGuide();
      const on = await p.evaluate((t) => {
        const el = Array.from(document.querySelectorAll("[data-invoice-subtab]"))
          .find((x) => (x.innerText || "").trim() === t);
        return !!el && el.className.includes("t-is-checked");
      }, label);
      if (on) return true;
    }
  }
  return false;
};
/** 打开工具栏「设置」抽屉，等字段行渲染（可传期望标题，避免读到上一张卡的旧抽屉）。 */
async function openSettings(expectTitle = "") {
  await killGuide();
  await p.evaluate(() => Array.from(document.querySelectorAll(".doc-toolbar button, .biz-toolbar button"))
    .find((x) => (x.innerText || "").trim() === "设置")?.click());
  for (let i = 0; i < 34; i++) {
    const st = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
      return d ? {
        open: true,
        title: (d.querySelector(".setting-drawer__title")?.innerText || "").trim(),
        fields: Array.from(d.querySelectorAll(".sfcf-row")).length,
        groups: Array.from(d.querySelectorAll("[data-ics-group]")).map((g) => (g.innerText || "").replace(/\s+/g, " ").trim()),
        activeGroup: (d.querySelector("[data-ics-group].active")?.innerText || "").replace(/\s+/g, " ").trim(),
      } : { open: false };
    });
    // 第 99 轮：新建卡片的初始字段为 0（用户自主配置），
    // 因此不能再要求 fields > 0 —— 只要抽屉打开且标题匹配即可。
    if (st.open && (!expectTitle || st.title === expectTitle)) return st;
    await sleep(700);
  }
  return { open: false };
}
async function closeDrawer() {
  await p.keyboard.press("Escape");
  await sleep(900);
  await killGuide();
}
const drawerInfo = () => p.evaluate(() => {
  const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
  if (!d) return { open: false };
  const heads = Array.from(d.querySelectorAll(".sfcf-head > span")).map((x) => (x.innerText || "").trim()).filter(Boolean);
  // 第 100 轮：两个开关已移入独立的模式控制栏（顶部第一层），
  // 旧的 .ics-switches 容器不再存在。
  const switches = Array.from(d.querySelectorAll("[data-ics-modebar] .t-switch")).map((s) => ({
    on: s.className.includes("t-is-checked"),
  }));
  // 第 100 轮：顶部改为「模式控制栏（上） + 全宽胶囊栏（下）」两层结构，
  // 不再是「胶囊与开关同排」。这里改为断言两层都存在且顺序正确。
  const modeBox = d.querySelector("[data-ics-modebar]")?.getBoundingClientRect();
  const groupBox = d.querySelector("[data-ics-groups]")?.getBoundingClientRect();
  return {
    open: true,
    title: (d.querySelector(".setting-drawer__title")?.innerText || "").trim(),
    heads,
    switches,
    // 两层结构：模式栏必须在胶囊栏之上（top 更小）
    twoTier: !!(modeBox && groupBox && modeBox.top < groupBox.top),
    modebarRightAligned: (() => {
      const bar = d.querySelector("[data-ics-modebar]")
      if (!bar) return false
      return getComputedStyle(bar).justifyContent === 'flex-end'
    })(),
    activeGroup: (d.querySelector("[data-ics-group].active")?.innerText || "").replace(/\s+/g, " ").trim(),
    groups: Array.from(d.querySelectorAll("[data-ics-group]")).map((g) => (g.innerText || "").replace(/\s+/g, " ").trim()),
    hasRefPicker: !!d.querySelector("[data-ics-ref]"),
    hasAdvanced: !!d.querySelector("[data-ics-advanced]"),
    rowCount: d.querySelectorAll(".sfcf-row").length,
    // ⋮ 是否被裁切：末列右边界必须落在行内
    opClipped: (() => {
      const rows = Array.from(d.querySelectorAll(".sfcf-row"));
      return rows.filter((r) => {
        const op = r.querySelector(".sfcf-op");
        if (!op) return false;
        const rb = r.getBoundingClientRect(); const ob = op.getBoundingClientRect();
        return ob.right > rb.right + 1 || ob.width < 18;
      }).length;
    })(),
  };
});

// ===========================================================================
// 断言 1：一卡一设 + 自动聚焦 + 无必填开关 + 开关同排 + 无拉伸/截断
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
await sleep(2500);

/**
 * 清理上一轮遗留的测试卡片（名字以「体检」开头）。
 * 验收脚本必须可重复执行：上一次中断会留下 体检发票 / 体检票据，导致后续断言串台。
 */
async function cleanupTestCards() {
  return p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem("weknora_token") || ""}` };
    const list = await (await fetch("/api/v1/fleet/invoice-cards", { headers: h })).json();
    const targets = (list?.data || []).filter((c) => !c.builtin && String(c.name || "").startsWith("体检"));
    for (const c of targets) {
      await fetch(`/api/v1/fleet/invoice-cards/${c.id}`, { method: "DELETE", headers: h });
    }
    return targets.map((c) => c.name);
  });
}
{
  const cleaned = await cleanupTestCards();
  info("A0 清理上一轮遗留测试卡片", JSON.stringify(cleaned));
  if (cleaned.length) {
    await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
    await sleep(2500);
  }
}
{
  await clickCard("能耗发票");
  await clickTab("水费发票");
  const st = await openSettings("能耗发票设置");
  ok("A1 能耗发票 → 水费发票 点设置，抽屉标题为「能耗发票设置」",
    st.open && st.title === "能耗发票设置", JSON.stringify(st));
  ok("A2 自动聚焦「水费发票」胶囊", (st.activeGroup || "").startsWith("水费发票"), JSON.stringify({ active: st.activeGroup, groups: st.groups }));

  const d1 = await drawerInfo();
  ok("A3 表头无「必填」列，六列为 字段名/数据类型/列宽/默认表头/启用字段/操作",
    !d1.heads.includes("必填")
    && ["字段名", "数据类型", "列宽(px)", "默认表头", "启用字段", "操作"].every((h) => d1.heads.includes(h)),
    JSON.stringify(d1.heads));
  // 第 100 轮：开关移入顶部独立「模式控制栏」（第一层），胶囊栏是全宽第二层。
  ok("A4 顶部两层：模式控制栏（右对齐）+ 全宽胶囊栏，两开关默认关闭",
    d1.twoTier && d1.modebarRightAligned && d1.switches.length === 2 && d1.switches.every((s) => !s.on),
    JSON.stringify({ twoTier: d1.twoTier, right: d1.modebarRightAligned, sw: d1.switches }));
  ok("A5 底部跨分类引用搜索存在", d1.hasRefPicker, JSON.stringify({ ref: d1.hasRefPicker }));

  // 开启「提取规则」：无拉伸、⋮ 无截断
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    d?.querySelector("[data-ics-extract-toggle]")?.click();
  });
  await sleep(1200);
  const d2 = await drawerInfo();
  ok("A6 开启提取规则后 ⋮ 全部未被裁切", d2.opClipped === 0, `clipped=${d2.opClipped} rows=${d2.rowCount}`);
  const stretch = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const sws = Array.from(d?.querySelectorAll(".sfcf-sw") || []);
    return sws.filter((s) => s.getBoundingClientRect().width > 46).length;
  });
  ok("A7 开关本体未被网格拉伸（宽度 ≤ 46px）", stretch === 0, `stretched=${stretch}`);

  // 引用其它分类字段并改别名
  const refDone = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const input = d?.querySelector("[data-ics-ref] input");
    if (!input) return { ok: false, why: "no-input" };
    input.focus();
    input.value = "通行";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 900));
    const opt = Array.from(document.querySelectorAll(".sfp-panel .sfp-option"))[0];
    if (!opt) return { ok: false, why: "no-option" };
    const label = opt.innerText.replace(/\s+/g, " ").trim();
    opt.click();
    await new Promise((r) => setTimeout(r, 900));
    return { ok: true, label };
  });
  ok("A8 底部搜索可引用「通行费发票」字段", refDone.ok && /通行费/.test(refDone.label || ""), JSON.stringify(refDone));

  // 保存（轮询等待抽屉关闭：落库是串行请求，耗时取决于改动分组数）
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    Array.from(d?.querySelectorAll("button") || [])
      .find((x) => (x.innerText || "").trim() === "保存")?.click();
  });
  let saved = true;
  for (let i = 0; i < 24; i++) {
    await sleep(600);
    await killGuide();
    saved = await p.evaluate(() => !!Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics")));
    if (!saved) break;
  }
  ok("A9 点底部唯一「保存」后抽屉关闭（统一落库）", !saved, `stillOpen=${saved}`);
  await p.screenshot({ path: `${SHOTS}/d98-a-settings.png` });
}

// ===========================================================================
// 断言 2：悬停 3 秒新增卡片 + 胶囊分组 + 长按改名/删除
// ===========================================================================
{
  await clickCard("历史记录");
  await sleep(1500);
  // 悬停到卡片条右侧空白（历史记录卡右边缘外 40px）
  const box = await p.evaluate(() => {
    const cs = Array.from(document.querySelectorAll(".dash-kpi-card"));
    const last = cs[cs.length - 1];
    if (!last) return null;
    const r = last.getBoundingClientRect();
    return { x: r.right + 40, y: r.top + r.height / 2 };
  });
  let addVisible = false;
  if (box) {
    await p.mouse.move(box.x, box.y);
    for (let i = 0; i < 12; i++) {
      await sleep(400);
      addVisible = await p.evaluate(() => !!document.querySelector("[data-card-add-slot]"));
      if (addVisible) break;
    }
  }
  ok("B1 历史记录卡右侧悬停 > 3s 浮现「+ 添加分类」卡", addVisible, JSON.stringify({ box, addVisible }));

  // 输入「体检发票」并失焦保存
  await p.evaluate(() => document.querySelector("[data-card-add-btn]")?.click());
  await sleep(700);
  await p.evaluate(() => {
    const i = document.querySelector("[data-card-add-input] input");
    if (i) { i.focus(); i.value = "体检发票"; i.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await sleep(400);
  await p.evaluate(() => {
    const i = document.querySelector("[data-card-add-input] input");
    i?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  // 轮询等待新卡片出现（POST 后页面会重拉卡片 + 列定义，实测 3~5s）
  const appeared = await waitCard("体检发票", 16);
  await killGuide();
  const cs = await cards();
  ok("B2 输入「体检发票」回车保存后新卡片立即出现", appeared, JSON.stringify(cs));

  // 刷新页面确认持久化
  await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady);
  await waitCard("体检发票", 16);
  const cs1 = await cards();
  ok("B3 刷新页面后新卡片持久保留", cs1.some((x) => x.startsWith("体检发票")), JSON.stringify(cs1));

  // 打开体检发票设置，新增胶囊分组并双击改名
  await clickCard("体检发票");
  await sleep(1500);
  let st = await openSettings("体检发票设置");
  ok("B4 新分类自动创建独立设置抽屉（标题 体检发票设置）",
    st.open && st.title === "体检发票设置", JSON.stringify(st));
  // 末尾 + 新增分组
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    d?.querySelector("[data-ics-add-group]")?.click();
  });
  await sleep(700);
  await p.evaluate(() => {
    const i = document.querySelector("[data-ics-new-group] input");
    if (i) { i.focus(); i.value = "入职体检"; i.dispatchEvent(new Event("input", { bubbles: true })); }
  });
  await sleep(300);
  await p.evaluate(() => {
    const i = document.querySelector("[data-ics-new-group] input");
    i?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await sleep(2600);
  let gAfterAdd = await drawerInfo();
  for (let i = 0; i < 10 && !(gAfterAdd.groups || []).some((g) => g.startsWith("入职体检")); i++) {
    await sleep(800);
    gAfterAdd = await drawerInfo();
  }
  ok("B5 胶囊栏末尾 + 可新增分组", (gAfterAdd.groups || []).some((g) => g.startsWith("入职体检")), JSON.stringify(gAfterAdd.groups));

  // 双击重命名为「入职体检A」
  const renamed = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const g = Array.from(d?.querySelectorAll("[data-ics-group]") || []).find((x) => (x.innerText || "").includes("入职体检"));
    if (!g) return { ok: false, why: "no-group" };
    g.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 700));
    const i = d.querySelector("[data-ics-rename-input] input");
    if (!i) return { ok: false, why: "no-input" };
    i.focus(); i.value = "入职体检A"; i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 300));
    i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((r) => setTimeout(r, 2200));
    return { ok: true };
  });
  const gRenamed = await drawerInfo();
  ok("B6 双击胶囊可直接行内重命名", renamed.ok && (gRenamed.groups || []).some((g) => g.startsWith("入职体检A")),
    JSON.stringify({ renamed, groups: gRenamed.groups }));

  // 保存后页面方块标签出现（同样轮询：保存 → 重拉卡片 → 重建列）
  await p.evaluate(() => {
    Array.from(document.querySelectorAll(".t-drawer--open button"))
      .find((x) => (x.innerText || "").trim() === "保存")?.click();
  });
  let tabs = [];
  for (let i = 0; i < 24; i++) {
    await sleep(700);
    await killGuide();
    const stillOpen = await p.evaluate(() => !!Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics")));
    if (stillOpen) continue;
    tabs = await subTabs();
    if (tabs.some((t) => t.includes("入职体检A"))) break;
  }
  ok("B7 保存后工具栏上方立即出现「入职体检A」方块标签", tabs.some((t) => t.includes("入职体检A")), JSON.stringify(tabs));
  await p.screenshot({ path: `${SHOTS}/d98-b-groups.png` });

  // 长按 3.1s 进入编辑态 → 改名「体检票据」
  await clickCard("体检发票");
  await sleep(1200);
  const longPressRename = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((x) => (x.innerText || "").includes("体检发票"));
    if (!el) return { ok: false, why: "no-card" };
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, clientX: r.left + 60, clientY: r.top + r.height / 2, pointerId: 1, pointerType: "mouse" };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    await new Promise((res) => setTimeout(res, 3200));
    const editing = !!document.querySelector("[data-card-edit-mask]");
    const i = document.querySelector("[data-card-rename-input] input");
    if (!i) return { ok: false, why: "no-rename-input", editing };
    i.focus(); i.value = "体检票据"; i.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((res) => setTimeout(res, 300));
    i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((res) => setTimeout(res, 2600));
    return { ok: true, editing };
  });
  await killGuide();
  const renamedOk = await waitCard("体检票据");
  const cs2 = await cards();
  ok("B8 长按 > 3.1s 进入编辑态并改名为「体检票据」",
    longPressRename.editing && renamedOk,
    JSON.stringify({ lp: longPressRename, cards: cs2 }));

  // 长按 → 删除 → CompactConfirm
  // 注意：编辑态的删除按钮只挂在**当前编辑卡**上，必须先确认卡片存在并进入编辑态。
  const delFlow = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((x) => (x.innerText || "").includes("体检票据"));
    if (!el) return { ok: false, why: "no-card" };
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: r.left + 60, clientY: r.top + r.height / 2, pointerId: 1, pointerType: "mouse" }));
    // 轮询等编辑态出现（最长 5s），不再固定睡 3.2s 后一次性判断
    let del = null;
    for (let i = 0; i < 20; i++) {
      await new Promise((res) => setTimeout(res, 250));
      del = document.querySelector("[data-card-delete]");
      if (del) break;
    }
    if (!del) return { ok: false, why: "no-del-btn" };
    del.click();
    await new Promise((res) => setTimeout(res, 1200));
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const popups = Array.from(document.querySelectorAll(".t-popup")).filter(vis).filter((x) => x.querySelector(".t-popconfirm__content"));
    return { ok: true, confirm: popups.length, text: popups[0]?.innerText?.replace(/\s+/g, " ").slice(0, 80) || "" };
  });
  ok("B9 长按编辑态点删除弹出 CompactConfirm 二次确认",
    delFlow.ok && delFlow.confirm === 1, JSON.stringify(delFlow));
  await p.evaluate(() => {
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const pop = Array.from(document.querySelectorAll(".t-popup")).filter(vis).find((x) => x.querySelector(".t-popconfirm__content"));
    Array.from(pop?.querySelectorAll("button") || []).find((b) => /^(删除|确定)$/.test((b.innerText || "").trim()))?.click();
  });
  // 删除后页面会重拉卡片列表；轮询等待该卡消失（最多 ~10s）
  let gone = false;
  for (let i = 0; i < 12; i++) {
    await sleep(900);
    await killGuide();
    const now = await cards();
    if (!now.some((x) => x.startsWith("体检票据"))) { gone = true; break; }
  }
  const cs3 = await cards();
  ok("B10 空分类确认删除成功（页面不再出现该卡）", gone, JSON.stringify(cs3));

  // 有数据的卡片尝试删除被拦截
  const guard = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".dash-kpi-card")).find((x) => (x.innerText || "").includes("能耗发票"));
    if (!el) return { ok: false, why: "no-card" };
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: r.left + 60, clientY: r.top + r.height / 2, pointerId: 1, pointerType: "mouse" }));
    await new Promise((res) => setTimeout(res, 3200));
    const editing = !!document.querySelector("[data-card-edit-mask]");
    return { ok: true, editing };
  });
  ok("B11 内置业务卡（能耗发票）长按不进入编辑态（内置不可改名/删除）",
    guard.ok && !guard.editing, JSON.stringify(guard));
  await p.screenshot({ path: `${SHOTS}/d98-b-cards.png` });
}

// ===========================================================================
// 断言 3：可逆「内置 / 取消内置」
// ===========================================================================
{
  await clickCard("其它票据");
  await sleep(1000);
  await clickTab("办公费");
  const st = await openSettings("其它票据设置");
  ok("C1 其它票据设置抽屉可打开",
    st.open && st.title === "其它票据设置"
    && (st.groups || []).some((g) => g.startsWith("办公费")),
    JSON.stringify(st));

  // 找一个可编辑字段（非内置），点 ⋮ 看菜单
  const menu = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const rows = Array.from(d?.querySelectorAll(".sfcf-row") || [])
      .filter((r) => !r.querySelector("input[disabled]"));
    const row = rows[0];
    if (!row) return { ok: false, why: "no-editable-row" };
    const field = row.getAttribute("data-sfcf-field");
    const btn = row.querySelector(".sfcf-op button");
    if (!btn) return { ok: false, why: "no-op-btn" };
    btn.click();
    await new Promise((r) => setTimeout(r, 900));
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const items = Array.from(document.querySelectorAll(".t-popup .t-dropdown__item")).filter(vis)
      .map((x) => (x.innerText || "").replace(/\s+/g, " ").trim());
    return { ok: true, field, items };
  });
  ok("C2 ⋮ 菜单依次为 复制 → 删除 → 设为内置",
    menu.ok && menu.items[0] === "复制" && menu.items[1] === "删除" && menu.items[2] === "设为内置",
    JSON.stringify(menu));

  // 点「内置」→ 字段变灰、删除置灰
  const setBuiltin = await p.evaluate(async (field) => {
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const item = Array.from(document.querySelectorAll(".t-popup .t-dropdown__item")).filter(vis)
      .find((x) => (x.innerText || "").trim() === "设为内置");
    if (!item) return { ok: false, why: "no-builtin-item" };
    item.click();
    await new Promise((r) => setTimeout(r, 1200));
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const row = d?.querySelector(`[data-sfcf-field="${field}"]`);
    return {
      ok: true,
      nameDisabled: !!row?.querySelector("input[disabled]"),
      rowLocked: !!row?.className.includes("is-locked"),
    };
  }, menu.field);
  ok("C3 点「内置」后字段名/类型灰显只读",
    setBuiltin.ok && setBuiltin.nameDisabled && setBuiltin.rowLocked, JSON.stringify(setBuiltin));

  // 再次打开 ⋮：应显示「取消内置」，且删除置灰
  const menu2 = await p.evaluate(async (field) => {
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const row = d?.querySelector(`[data-sfcf-field="${field}"]`);
    row?.querySelector(".sfcf-op button")?.click();
    await new Promise((r) => setTimeout(r, 1100));
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const items = Array.from(document.querySelectorAll(".t-popup .t-dropdown__item")).filter(vis);
    return {
      labels: items.map((x) => (x.innerText || "").replace(/\s+/g, " ").trim()),
      delDisabled: !!items[1]?.className.includes("t-dropdown__item--disabled"),
      rowDeletable: row?.getAttribute("data-sfcf-deletable"),
      rowBuiltin: row?.getAttribute("data-sfcf-builtin"),
    };
  }, menu.field);
  ok("C4 内置后菜单显示「取消内置」且删除项置灰不可点",
    menu2.labels[2] === "取消内置" && menu2.delDisabled && menu2.rowDeletable === "0" && menu2.rowBuiltin === "1",
    JSON.stringify(menu2));

  // 点「取消内置」→ 恢复可编辑
  const unset = await p.evaluate(async (field) => {
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    const item = Array.from(document.querySelectorAll(".t-popup .t-dropdown__item")).filter(vis)
      .find((x) => (x.innerText || "").trim() === "取消内置");
    if (!item) return { ok: false, why: "no-unset-item" };
    item.click();
    await new Promise((r) => setTimeout(r, 1200));
    const d = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector(".ics"));
    const row = d?.querySelector(`[data-sfcf-field="${field}"]`);
    return { ok: true, nameDisabled: !!row?.querySelector("input[disabled]") };
  }, menu.field);
  ok("C5 点「取消内置」后恢复正常可编辑", unset.ok && !unset.nameDisabled, JSON.stringify(unset));
  await p.screenshot({ path: `${SHOTS}/d98-c-builtin.png` });
  await closeDrawer();
}

// ===========================================================================
// 断言 4：Demo 反向同步
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/_standard-demo`, () => p.evaluate(() => !!document.querySelector("[data-demo-settings], .dash-kpi-card")));
await sleep(3000);
{
  const demoReady = await p.evaluate(() => !!document.querySelector(".dash-kpi-card"));
  ok("D1 Demo 沙盒页面可打开", demoReady);
  // 打开设置抽屉
  await p.evaluate(() => Array.from(document.querySelectorAll("button"))
    .find((x) => (x.innerText || "").trim() === "设置")?.click());
  let d = { open: false };
  for (let i = 0; i < 25; i++) {
    d = await p.evaluate(() => {
      const el = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector("[data-demo-settings]"));
      if (!el) return { open: false };
      return {
        open: true,
        title: (el.querySelector(".setting-drawer__title")?.innerText || "").trim(),
        heads: Array.from(el.querySelectorAll(".sfcf-head > span")).map((x) => (x.innerText || "").trim()).filter(Boolean),
        fields: el.querySelectorAll(".sfcf-row").length,
      };
    });
    if (d.open && d.fields > 0) break;
    await sleep(700);
  }
  ok("D2 Demo 设置抽屉已移除「必填」开关列", d.open && !d.heads.includes("必填"), JSON.stringify(d));

  // ⋮ 菜单第三项为内置
  const demoMenu = await p.evaluate(async () => {
    const el = Array.from(document.querySelectorAll(".t-drawer--open")).find((x) => x.querySelector("[data-demo-settings]"));
    const row = Array.from(el?.querySelectorAll(".sfcf-row") || []).filter((r) => !r.querySelector("input[disabled]"))[0];
    if (!row) return { ok: false, why: "no-row" };
    row.querySelector(".sfcf-op button")?.click();
    await new Promise((r) => setTimeout(r, 900));
    const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
    return {
      ok: true,
      items: Array.from(document.querySelectorAll(".t-popup .t-dropdown__item")).filter(vis)
        .map((x) => (x.innerText || "").replace(/\s+/g, " ").trim()),
    };
  });
  ok("D3 Demo 字段 ⋮ 支持 设为内置 / 取消内置",
    demoMenu.ok && (demoMenu.items[2] === "设为内置" || demoMenu.items[2] === "取消内置"), JSON.stringify(demoMenu));
  await p.keyboard.press("Escape");
  await sleep(600);
  await closeDrawer();

  // 明细子表：绿色竖条标题 + 细横线 + 合计行
  // 明细表在「票据分页 / 单据档案」的编辑抽屉内，先切卡并打开一条记录。
  await p.evaluate(() => {
    Array.from(document.querySelectorAll(".dash-kpi-card"))
      .find((x) => (x.innerText || "").includes("票据分页"))?.click();
  });
  await sleep(2200);
  await killGuide();
  await p.evaluate(() => {
    const tr = document.querySelector(".t-table__body tr");
    const link = tr?.querySelector("a, .t-link, .demo-invoice-no");
    (link || tr)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await sleep(2500);
  const lines = await p.evaluate(() => {
    const s = document.querySelector("[data-demo-detail-lines]");
    if (!s) return { ok: false, why: "no-lines" };
    const t = s.querySelector(".demo-lines-title");
    const cs = t ? getComputedStyle(t, "::before") : null;
    return {
      ok: true,
      hasBar: !!cs && cs.content !== "none" && parseFloat(cs.width) >= 3,
      barColor: cs?.backgroundColor || "",
      table: !!s.querySelector(".demo-lines-table"),
      totalRow: !!s.querySelector(".demo-lines-total-row"),
      borderBottom: s.querySelector(".demo-lines-table td")
        ? getComputedStyle(s.querySelector(".demo-lines-table td")).borderBottomWidth : "",
    };
  });
  ok("D4 Demo 明细表 = 发票「项目明细」风格（绿竖条 + 细横线 + 合计行）",
    lines.ok && lines.hasBar && lines.table && lines.totalRow, JSON.stringify(lines));
  await p.screenshot({ path: `${SHOTS}/d98-d-demo.png` });
}

// ===========================================================================
// 上游隔离 + 零错误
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
  ok("E1 WeKnora 原项目侧边栏零污染（无可见拖拽手柄）",
    side && side.visible === 0 && side.da === 0, JSON.stringify(side));
}
ok("E2 全流程 0 console.error / 0 pageerror", errs.length === 0, errs.slice(0, 4).join(" | "));
ok("E3 全流程 0 个 5xx", bad.length === 0, bad.slice(0, 3).join(" | "));
info("E4 导航期动态 import 中止（非页面错误）", JSON.stringify(navAborts.slice(0, 2)));

await b.close();
const failed = R.checks.filter((x) => !x.pass);
console.log(JSON.stringify({ total: R.checks.length, pass: R.checks.length - failed.length, failed: failed.length, checks: R.checks }, null, 1));
process.exit(failed.length ? 1 : 0);
