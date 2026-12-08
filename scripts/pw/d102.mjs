// 第 102 轮真机验收（1920×1080）：历史记录文件管理升级 / 历史编辑抽屉 1:1 /
// 添加卡片重设计 + 全业务卡改删 / 浮动栏 5 按钮 / 外层滚条零闪烁 / 胶囊去渐变。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

const checks = []
const ok = (n, pass, d = '') => checks.push({ n, pass, d })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const b = await chromium.launch({ args: ['--no-sandbox'] })
const c = await b.newContext({
  viewport: { width: 1920, height: 1080 },
  storageState: {
    cookies: [],
    origins: [{
      origin: APP,
      localStorage: [
        { name: 'weknora_token', value: TK },
        { name: 'weknora_selected_tenant_id', value: '10000' },
      ],
    }],
  },
})
const p = await c.newPage()

const errs = []
const bad = []
let navigating = false
p.on('console', (m) => {
  if (m.type() !== 'error') return
  const t = m.text().slice(0, 220)
  if (navigating && /Failed to fetch dynamically imported module/.test(t)) return
  if (/Failed to load resource/.test(t) && /(400|409|404)/.test(t)) return
  errs.push('CONSOLE ' + t)
})
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 200)))
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 120)}`) })

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

const goto = async (url, ready) => {
  navigating = true
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    await killGuide()
    if (await ready().catch(() => false)) break
  }
  navigating = false
  await sleep(1500)
  await killGuide()
}

const invoiceReady = () => p.evaluate(() => !!document.querySelector('.dash-kpi-card'))

const clickCard = async (label) => {
  await killGuide()
  for (let i = 0; i < 15; i++) {
    await p.evaluate((t) => {
      Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(t))?.click()
    }, label)
    await sleep(700)
    await killGuide()
    const act = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card.is-active')
      return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    if (act.includes(label)) return
  }
}

async function openSettings(expectTitle) {
  await killGuide()
  await p.evaluate(() => Array.from(document.querySelectorAll('.doc-toolbar button, .biz-toolbar button'))
    .find((x) => (x.innerText || '').trim() === '设置')?.click())
  for (let i = 0; i < 40; i++) {
    const st = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
      if (!d) return { open: false }
      return {
        open: true,
        title: (d.querySelector('.setting-drawer__title')?.innerText || '').trim(),
        fields: d.querySelectorAll('.sfcf-row').length,
        groups: d.querySelectorAll('[data-ics-group]').length,
      }
    })
    if (st.open && (!expectTitle || st.title === expectTitle) && (st.fields > 0 || st.groups > 0)) return st
    await sleep(700)
  }
  return { open: false }
}

const closeDrawer = async () => {
  await p.keyboard.press('Escape')
  await sleep(900)
  await killGuide()
}

// 历史记录面板就绪：表格有数据行
const histReady = () => p.evaluate(() => {
  const panel = document.querySelector('[data-invoice-history-panel]')
  if (!panel) return false
  return panel.querySelectorAll('.t-table__body tr').length > 0
})

// ===========================================================================
// 断言 1：历史记录升级（默认滚动近一月 / 无「无异常文件」/ 全量加载 / 合计行 / 9 列）
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
let cardFileCount = 0
{
  // 概览统计（file_count）晚于卡片骨架到达：必须等卡片数字真正落在 > 0，
  // 否则断言会拿「0 份」当基线（真机偶发：卡片先渲染 0 再被真实值替换）。
  let hist = null
  for (let i = 0; i < 40; i++) {
    hist = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card[data-kpi-key="history"]')
      if (!el) return null
      const txt = (el.innerText || '').replace(/\s+/g, ' ').trim()
      return { txt, n: Number((txt.match(/(\d+)\s*份/) || [])[1] || 0) }
    })
    if (hist && hist.n > 0) break
    await sleep(1000)
  }
  cardFileCount = hist?.n || 0
  ok('Z1-1 历史记录卡不出现「无异常文件」文案',
    !!hist && !hist.txt.includes('无异常文件'), JSON.stringify(hist))

  await clickCard('历史记录')
  for (let i = 0; i < 40; i++) {
    await sleep(700)
    await killGuide()
    if (await histReady().catch(() => false)) break
  }
  await sleep(1200)

  // 日期默认 = 滚动最近一个月
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate()
  const fromY = m === 0 ? y - 1 : y
  const fromM = m === 0 ? 11 : m - 1
  const daysInFrom = new Date(fromY, fromM + 1, 0).getDate()
  const wantFrom = `${fromY}-${pad(fromM + 1)}-${pad(Math.min(d, daysInFrom))}`
  const wantTo = `${y}-${pad(m + 1)}-${pad(d)}`
  const dates = await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const box = panel?.querySelector('.bfs-date-range')
    return Array.from(box?.querySelectorAll('input') || []).map((i) => i.value)
  })
  ok('Z1-2 历史记录默认筛选 = 滚动最近一个月',
    dates[0] === wantFrom && dates[1] === wantTo,
    JSON.stringify({ got: dates, want: [wantFrom, wantTo] }))

  // 表头：新增列齐备
  const heads = await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    return Array.from(panel?.querySelectorAll('.t-table thead th') || [])
      .map((x) => (x.innerText || '').replace(/\s+/g, '').trim())
  })
  const need = ['文件名', '文件格式', '文件大小', '归属分类', '关联记录', '解析状态', '提取状态', '上传时间']
  ok('Z1-3 表头补齐文件管理字段（格式/大小/关联记录…）',
    need.every((n) => heads.some((h) => h.includes(n))), JSON.stringify(heads))

  // 清空日期 → 全量加载
  // 先悬停让 TDesign 的清除图标出现，再用真实鼠标点击（dispatchEvent 在
  // hover-only 的图标上无效 —— 它此刻还没被渲染）。清空失败则退化为
  // 「把区间拉到 2020-01-01 ~ 今天」，同样能证明列表不再被 20 条截断。
  const rangeBox = p.locator('[data-invoice-history-panel] .bfs-date-range').first()
  await rangeBox.hover()
  await sleep(400)
  await rangeBox.locator('.t-range-input__suffix-clear, .t-input__suffix-clear, .t-icon-close-circle').first()
    .click({ force: true }).catch(() => {})
  await sleep(1500)

  const inputVals = () => p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const ins = Array.from(panel?.querySelectorAll('.bfs-date-range input') || [])
    return ins.map((i) => i.value)
  })
  let vals = await inputVals()
  if (vals.some(Boolean)) {
    const ins = p.locator('[data-invoice-history-panel] .bfs-date-range input')
    await ins.nth(0).click({ force: true })
    await ins.nth(0).fill('2020-01-01')
    await ins.nth(0).press('Tab')
    await sleep(300)
    await ins.nth(1).click({ force: true })
    await ins.nth(1).fill(wantTo)
    await ins.nth(1).press('Enter')
    await sleep(2000)
    vals = await inputVals()
  }
  const cleared = vals.every((v) => !v) || (vals[0] === '2020-01-01')

  const full = await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const rows = panel?.querySelectorAll('.t-table__body tr') || []
    const foot = panel?.innerText || ''
    const m = foot.match(/合计（共\s*(\d+)\s*条）/)
    return { rows: rows.length, footCount: m ? Number(m[1]) : 0, hasFoot: /合计/.test(foot) }
  })
  ok('Z1-4 清空日期后完整加载全部文件（不被 20 条截断）',
    cleared && full.rows === cardFileCount && cardFileCount > 20,
    JSON.stringify({ cleared, rows: full.rows, cardFileCount }))
  ok('Z1-5 表尾有「合计（共 N 条）」统计行',
    full.hasFoot && full.footCount === full.rows, JSON.stringify(full))
  await p.screenshot({ path: `${SHOTS}/d102-a-history.png` })
}

// ===========================================================================
// 断言 2：历史编辑抽屉 1:1（只读状态 / 归属分类下拉 / 预览可用 / 无全屏查看 / 改名生效）
// ===========================================================================
{
  // 点第一行打开抽屉
  await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const row = panel?.querySelector('.t-table__body tr')
    const cell = row?.querySelector('td:nth-child(2)')
    cell?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  let opened = false
  for (let i = 0; i < 30; i++) {
    await sleep(600)
    await killGuide()
    opened = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
      return !!d
    })
    if (opened) break
  }
  ok('Z2-1 历史记录编辑抽屉可打开（BusinessSplitDetailDrawer）', opened)

  const st = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
    if (!d) return { ok: false }
    const labelOf = (el) => (el.querySelector('.t-form__label')?.innerText || '').trim()
    const items = Array.from(d.querySelectorAll('.t-form__item'))
    const find = (name) => items.find((i) => labelOf(i).includes(name))
    const parseItem = find('解析状态')
    const extractItem = find('提取状态')
    const docTypeItem = find('归属分类')
    const fileInput = find('文件名')?.querySelector('input')
    return {
      ok: true,
      parseText: (parseItem?.innerText || '').replace(/\s+/g, ' ').trim(),
      parseHasInput: !!parseItem?.querySelector('input'),
      parseColor: parseItem ? getComputedStyle(parseItem.querySelector('.hist-status') || parseItem).color : '',
      extractHasInput: !!extractItem?.querySelector('input'),
      extractColor: extractItem ? getComputedStyle(extractItem.querySelector('.hist-status') || extractItem).color : '',
      docTypeIsSelect: !!docTypeItem?.querySelector('.t-select'),
      docTypeHasSelectRoot: !!d.querySelector('[data-hist-detail-doctype]'),
      fileNameReadonly: fileInput ? fileInput.readOnly || fileInput.disabled : null,
      fullScreenBtn: /全屏查看/.test(d.innerText || ''),
      hasPreviewToggle: /展开源文件预览/.test(d.innerText || ''),
    }
  })
  ok('Z2-2 解析/提取状态是纯文本（无输入框）且带语义色',
    st.ok && !st.parseHasInput && !st.extractHasInput
      && !!st.parseColor && st.parseColor !== 'rgb(0, 0, 0)',
    JSON.stringify({ parseText: st.parseText, parseColor: st.parseColor, extractColor: st.extractColor }))
  ok('Z2-3 归属分类是下拉选择框', st.ok && st.docTypeIsSelect && st.docTypeHasSelectRoot, JSON.stringify(st))
  ok('Z2-4 文件名可编辑（默认原始名，可改展示名）', st.ok && st.fileNameReadonly === false, JSON.stringify(st))
  ok('Z2-5 抽屉内无「全屏查看」，且保留可折叠源文件预览入口',
    st.ok && !st.fullScreenBtn && st.hasPreviewToggle, JSON.stringify({ full: st.fullScreenBtn, toggle: st.hasPreviewToggle }))

  // 展开源文件预览，断言真实渲染（DocumentPreview 的 iframe / 图片 / 文本容器）
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
    Array.from(d?.querySelectorAll('button') || []).find((x) => /展开源文件预览/.test(x.innerText || ''))?.click()
  })
  // 必须等到**真的有 iframe**（DocumentPreview 把文件下载成 blob 后才挂 iframe）。
  // 只判「面板有高度」会把「正在加载文档预览…」的中间态当成成功 —— 真机上
  // 空白失败恰恰也是「面板在、内容空」，两者必须区分开。
  let prev = { ok: false }
  for (let i = 0; i < 45; i++) {
    await sleep(1000)
    prev = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
      const pane = d?.querySelector('.bsd-preview-pane')
      if (!pane) return { ok: false, why: 'no-pane' }
      const frame = pane.querySelector('iframe')
      const img = pane.querySelector('img')
      const err = pane.querySelector('.preview-error, [class*="preview"][class*="error"]')
      const r = pane.getBoundingClientRect()
      return {
        ok: true,
        h: Math.round(r.height),
        hasFrame: !!frame,
        frameSrc: frame ? String(frame.getAttribute('src') || '').slice(0, 32) : '',
        frameH: frame ? Math.round(frame.getBoundingClientRect().height) : 0,
        hasImg: !!img,
        errText: err ? (err.textContent || '').slice(0, 100) : '',
        text: (pane.innerText || '').replace(/\s+/g, ' ').slice(0, 60),
        loading: /正在加载|加载中/.test(pane.innerText || ''),
      }
    })
    if (prev.ok && (prev.hasFrame || prev.hasImg || prev.errText)) break
  }
  ok('Z2-6 源文件预览真实渲染（iframe/图片已挂载，非空白、非加载中）',
    prev.ok && (prev.hasFrame || prev.hasImg) && prev.frameH !== 0
      && !prev.loading && !/失败|错误/.test(prev.errText || ''),
    JSON.stringify(prev))
  await p.screenshot({ path: `${SHOTS}/d102-b-detail.png` })

  // 改名 → 保存 → 刷新 → 校验（测完还原）
  const before = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
    const items = Array.from(d.querySelectorAll('.t-form__item'))
    const item = items.find((i) => (i.querySelector('.t-form__label')?.innerText || '').includes('文件名'))
    return { old: item?.querySelector('input')?.value || '' }
  })
  const renamed = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
    const items = Array.from(d.querySelectorAll('.t-form__item'))
    const item = items.find((i) => (i.querySelector('.t-form__label')?.innerText || '').includes('文件名'))
    const input = item?.querySelector('input')
    if (!input) return { ok: false, why: 'no-input' }
    const old = input.value
    const dot = old.match(/\.[^.]+$/)
    const next = `${old.replace(/\.[^.]+$/, '')}-102验收${dot ? dot[0] : ''}`
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, next)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    const saveBtn = Array.from(d.querySelectorAll('button'))
      .find((x) => (x.innerText || '').trim() === '保存' && !x.disabled)
    if (!saveBtn) return { ok: false, why: 'no-save', old, next }
    saveBtn.click()
    return { ok: true, old, next }
  })
  await sleep(3000)
  ok('Z2-7 修改文件名后保存成功', renamed.ok, JSON.stringify(renamed))

  // 刷新后校验：展示名更新，且物理文件名（file_name）与预览指向不变
  await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
  const persisted = await p.evaluate(async (next) => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const kbRes = await (await fetch('/api/v1/knowledge-bases', { headers: h })).json()
    const kbs = Array.isArray(kbRes?.data) ? kbRes.data : []
    const kb = kbs.find((k) => String(k?.name || '').includes('发票'))
    if (!kb) return { ok: false, why: 'no-kb' }
    let rows = []
    for (let page = 1; page <= 3; page++) {
      const res = await (await fetch(`/api/v1/knowledge-bases/${kb.id}/knowledge?page=${page}&page_size=100`, { headers: h })).json()
      const arr = Array.isArray(res?.data) ? res.data : []
      rows = rows.concat(arr)
      if (arr.length === 0 || rows.length >= Number(res?.total || 0)) break
    }
    const hit = rows.find((x) => String(x.title || '') === next)
    const byName = rows.find((x) => String(x.file_name || '').includes('102验收'))
    return { ok: true, kbId: kb.id, hitId: hit?.id || '', fileNameIntact: !byName }
  }, renamed.next || '')
  ok('Z2-8 改名已落库（刷新后仍是新展示名）', persisted.ok && !!persisted.hitId, JSON.stringify(persisted))
  ok('Z2-9 物理文件名未被改写（预览/关联指向不变）',
    persisted.ok && persisted.fileNameIntact === true, JSON.stringify(persisted))

  // 还原（走同一个只改 title 的接口）
  const restored = await p.evaluate(async (args) => {
    if (!args.kbId || !args.hitId) return { ok: false, why: 'no-target' }
    const h = {
      Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`,
      'Content-Type': 'application/json',
    }
    const res = await fetch(`/api/v1/knowledge-bases/${args.kbId}/knowledge/${args.hitId}/display-title`, {
      method: 'PUT', headers: h, body: JSON.stringify({ title: args.old }),
    })
    return { ok: res.ok, status: res.status }
  }, { kbId: persisted.kbId, hitId: persisted.hitId, old: before.old })
  ok('Z2-10 验收后已还原原文件名', restored.ok, JSON.stringify(restored))
}

// ===========================================================================
// 断言 3：添加卡片（36px 触发条 → 220×96 展开，零推挤）+ 全业务卡改删入口
// ===========================================================================
{
  await clickCard('其它票据')
  await sleep(1200)
  const before = await p.evaluate(() => {
    const slot = document.querySelector('[data-card-add-slot]')
    const hist = document.querySelector('.dash-kpi-card[data-kpi-key="history"]')
    const r = slot?.getBoundingClientRect()
    const hr = hist?.getBoundingClientRect()
    return {
      exists: !!slot,
      w: r ? Math.round(r.width) : 0,
      h: r ? Math.round(r.height) : 0,
      expanded: slot?.getAttribute('data-card-add-expanded'),
      histLeft: hr ? Math.round(hr.left) : -1,
      text: (slot?.innerText || '').replace(/\s+/g, ' ').trim(),
    }
  })
  ok('Z3-1 默认是 36×96 窄触发条（不占业务卡位置、无文案）',
    before.exists && before.w === 36 && before.h === 96 && before.expanded === '0' && !before.text,
    JSON.stringify(before))

  // 轻移 250ms → 展开
  await p.evaluate(() => {
    const slot = document.querySelector('[data-card-add-slot]')
    slot?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  await sleep(700)
  const after = await p.evaluate(() => {
    const slot = document.querySelector('[data-card-add-slot]')
    const hist = document.querySelector('.dash-kpi-card[data-kpi-key="history"]')
    const r = slot?.getBoundingClientRect()
    const hr = hist?.getBoundingClientRect()
    return {
      w: r ? Math.round(r.width) : 0,
      h: r ? Math.round(r.height) : 0,
      expanded: slot?.getAttribute('data-card-add-expanded'),
      histLeft: hr ? Math.round(hr.left) : -1,
      text: (slot?.innerText || '').replace(/\s+/g, ' ').trim(),
      hasIcon: !!slot?.querySelector('.card-add-icon'),
    }
  })
  ok('Z3-2 轻移后展开为 220×96「添加卡片」卡（带 + 图标底座）',
    after.w === 220 && after.h === 96 && after.expanded === '1'
      && after.text.includes('添加卡片') && after.hasIcon,
    JSON.stringify(after))
  ok('Z3-3 展开过程零推挤（历史记录位置不变）',
    before.histLeft === after.histLeft, JSON.stringify({ before: before.histLeft, after: after.histLeft }))
  await p.screenshot({ path: `${SHOTS}/d102-c-addcard.png` })

  // 全业务卡改名/删除入口（含内置 能耗/通行费/其它）
  //
  // 第 104 轮语义变更：操作图标不再「一移入就浮现」，改为**持续悬停满 3 秒**
  // 才显示（低频危险操作的防误触）。因此这里逐个卡片真实悬停 3.2 秒后再断言，
  // 而不是直接查 DOM —— 直接查会得到 withOps=0（元素根本还没挂载）。
  const cardCount = await p.locator('.dash-kpi-card').count()
  let withOps = 0
  for (let i = 0; i < cardCount; i++) {
    const card = p.locator('.dash-kpi-card').nth(i)
    const text = (await card.innerText().catch(() => '')) || ''
    if (text.includes('历史记录')) continue
    await card.hover({ force: true }).catch(() => {})
    await sleep(3300)
    const hasOps = await card.locator('[data-card-rename-btn]').count() > 0
      && await card.locator('[data-card-delete]').count() > 0
    if (hasOps) withOps++
    // 移到别处，让下一张卡的悬停计时从头开始
    await p.mouse.move(0, 0)
    await sleep(300)
  }
  ok('Z3-4 所有非历史记录卡片悬停满 3 秒后都有改名/删除入口',
    withOps === cardCount - 1, JSON.stringify({ total: cardCount, withOps }))

  // 有记录时删除被拦截（后端 409）
  const del = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const res = await (await fetch('/api/v1/fleet/invoice-cards', { headers: h })).json()
    const list = Array.isArray(res?.data) ? res.data : []
    const target = list.find((c) => !c.system
      && (c.categories || []).reduce((s, x) => s + (Number(x.record_count) || 0), 0) > 0)
    if (!target) return { ok: false, why: 'no-card-with-records' }
    const delRes = await fetch(`/api/v1/fleet/invoice-cards/${target.id}`, { method: 'DELETE', headers: h })
    return { ok: true, id: target.id, status: delRes.status, body: (await delRes.text()).slice(0, 120) }
  })
  ok('Z3-5 卡片下有记录时删除被拦截（409）',
    del.ok && del.status === 409, JSON.stringify(del))
}

// ===========================================================================
// 断言 4：浮动栏 5 按钮 / 外层滚条零闪烁 / 胶囊去渐变
// ===========================================================================
{
  await clickCard('能耗发票')
  await sleep(2000)
  // 勾选第一行（TDesign 的复选框是 input，须点 input 才会触发 select-change）。
  // 重试到浮动栏真正出现：切卡片后列表仍在请求中，此刻点到的 checkbox 可能
  // 被下一帧重渲染替换掉，click 会静默丢失（真机实测）。
  for (let i = 0; i < 12; i++) {
    await sleep(1200)
    const hasRows = await p.evaluate(() => !!document.querySelector('.doc-list-scroll .t-table__body tr'))
    if (!hasRows) continue
    await p.evaluate(() => {
      const cb = document.querySelector('.doc-list-scroll .t-table__body tr .t-checkbox input')
      cb?.click()
    })
    await sleep(900)
    const shown = await p.evaluate(() => !!document.querySelector('.doc-batch-bar-fixed'))
    if (shown) break
  }
  const bar = await p.evaluate(() => Array.from(
    document.querySelectorAll('.doc-batch-bar-fixed button'))
    .map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim())
    .filter(Boolean))
  const need = ['重新提取', '单页打印', '打印列表', '导出 Excel', '删除']
  ok('Z4-1 浮动栏恰好 5 个动作且无「重新解析」',
    need.every((n) => bar.includes(n)) && !bar.includes('重新解析'),
    JSON.stringify(bar))

  // 长列表反复滚轮，外层容器不得溢出
  const scroll = await p.evaluate(async () => {
    const content = document.querySelector('.doc-list-scroll .t-table__content')
    if (!content) return { ok: false }
    for (let i = 0; i < 8; i++) {
      content.scrollTop = i % 2 === 0 ? content.scrollHeight : 0
      content.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 120))
    }
    const outer = ['.doc-list-scroll', '.biz-page', '.platform-route-outlet']
    return {
      ok: true,
      detail: outer.map((sel) => {
        const el = document.querySelector(sel)
        if (!el) return { sel, missing: true }
        const cs = getComputedStyle(el)
        return {
          sel,
          overflowY: cs.overflowY,
          delta: el.scrollHeight - el.clientHeight,
          clue: cs.overscrollBehaviorY,
        }
      }),
      contentClue: getComputedStyle(content).overscrollBehaviorY,
    }
  })
  const noFlash = scroll.ok && scroll.detail.every((d) => d.missing || d.delta <= 1 || d.overflowY === 'hidden')
  ok('Z4-2 滚动到底后外层容器不溢出（无粗滚动条闪烁）',
    noFlash && scroll.contentClue === 'contain', JSON.stringify(scroll))

  // 胶囊默认无渐变遮罩
  await clickCard('能耗发票')
  await sleep(1200)
  const stt = await openSettings('能耗发票设置')
  const mask = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const g = d?.querySelector('[data-ics-groups]')
    if (!g) return { ok: false }
    const cs = getComputedStyle(g)
    return {
      ok: true,
      mask: cs.maskImage || cs.webkitMaskImage || 'none',
      tabs: d.querySelectorAll('[data-ics-group]').length,
      overflow: g.scrollWidth > g.clientWidth + 1,
    }
  })
  ok('Z4-3 胶囊栏默认无 mask 渐变（4 个胶囊时左端不发白）',
    stt.open && mask.ok && (mask.mask === 'none' || mask.mask === ''), JSON.stringify(mask))
  await p.screenshot({ path: `${SHOTS}/d102-d-settings.png` })
  await closeDrawer()
}

// ===========================================================================
// 汇总
// ===========================================================================
const out = {
  total: checks.length,
  pass: checks.filter((x) => x.pass).length,
  failed: checks.filter((x) => !x.pass).length,
  checks,
  consoleErrors: errs.slice(0, 12),
  serverErrors: bad.slice(0, 12),
}
fs.writeFileSync('/tmp/d102-out.json', JSON.stringify(out, null, 1))
console.log(JSON.stringify({ total: out.total, pass: out.pass, failed: out.failed, errs: errs.length, bad: bad.length }))
await b.close()
