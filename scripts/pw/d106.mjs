// 第 106 轮真机验收（1920×1080）
//
// 断言 5 组：
//   1 重新提取三按钮（无「删除」；取消/仅提取/确定齐全；仅提取不发 reparse）
//   2 新建卡片 & 新建胶囊删除气泡稳固（1000ms 持续可见、不飘左下角、删除生效）
//   3 电费 P2 票号恢复 + 其它票据正则齐全
//   4 胶囊清晰（无常驻 transform/will-change）+ `+` 展开左推与空失焦隐藏
//   5 项目明细间距/列对齐/去废话 + 全量回归
//
// 铁律：所有写操作在 try 内，finally 只清理**本轮自建**数据（RUN 后缀精确匹配），
// 严禁删除用户自建的测试卡片。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

const RUN = String(Date.now()).slice(-6)
const created = { cards: [], files: [], categories: [] }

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
const reparseCalls = []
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
// 记录 reparse 请求（断言「仅提取」不发它）
p.on('request', (r) => {
  if (r.method() !== 'POST') return
  const u = r.url()
  if (/\/reparse/.test(u)) reparseCalls.push(u.replace(APP, ''))
})

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

async function waitCards(minCount = 3, timeoutMs = 120000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = await p.evaluate(() => {
      const cards = document.querySelectorAll('.dash-kpi-card')
      const texts = Array.from(cards).map((x) => (x.innerText || '').replace(/\s+/g, ' '))
      const allZero = texts.length > 0 && texts.every((t) => /\s0张$|\s0份$/.test(t))
      return { n: cards.length, allZero }
    }).catch(() => ({ n: 0, allZero: true }))
    if (st.n >= minCount && !st.allZero) { await sleep(700); await killGuide(); return true }
    await sleep(800)
    await killGuide()
  }
  return false
}

const goto = async (url) => {
  navigating = true
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  const ready = await waitCards()
  await sleep(2500)
  await killGuide()
  return ready
}

const reload = async () => {
  navigating = true
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  const ready = await waitCards()
  await sleep(2500)
  await killGuide()
  return ready
}

const clickCard = async (label) => {
  await killGuide()
  for (let i = 0; i < 15; i++) {
    await p.evaluate((t) => {
      Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(t))?.click()
    }, label)
    await sleep(800)
    await killGuide()
    const act = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card.is-active')
      return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    if (act.includes(label)) return true
  }
  return false
}

// 页面内 fetch 必须带超时（第 105 轮教训：页面跳转时裸 fetch 永久挂起）
const api = (path, init = {}) => p.evaluate(async ({ path, init }) => {
  const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, ...(init.headers || {}) }
  if (init.body && !h['Content-Type']) h['Content-Type'] = 'application/json'
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 60000)
  try {
    const res = await fetch(path, { ...init, headers: h, signal: ctrl.signal })
    let body = null
    try { body = await res.json() } catch { /* 非 JSON */ }
    return { status: res.status, body }
  } catch (e) {
    return { status: 0, body: null, error: String(e).slice(0, 120) }
  } finally {
    clearTimeout(timer)
  }
}, { path, init })

async function createCard(name) {
  const r = await api('/api/v1/fleet/invoice-cards', {
    method: 'POST', body: JSON.stringify({ scope: 'invoice', name }),
  })
  const rows = Array.isArray(r?.body?.data) ? r.body.data : []
  const row = rows.find((x) => String(x?.name || '') === name)
  const id = String(row?.id || '')
  if (id) created.cards.push(id)
  return id
}

async function cleanup() {
  const failed = []
  // 只删本轮自建（created 里记录的就是本轮 id），绝不按名字模糊删
  for (const id of created.cards) {
    const r = await api(`/api/v1/fleet/invoice-cards/${id}`, { method: 'DELETE' }).catch(() => null)
    if (!r || r.status >= 400) failed.push({ id, status: r?.status })
  }
  for (const id of created.categories) {
    await api(`/api/v1/fleet/categories/${id}`, { method: 'DELETE' }).catch(() => {})
  }
  const left = await api('/api/v1/fleet/invoice-cards').then((r) =>
    (r?.body?.data || []).filter((x) => created.cards.includes(String(x.id || ''))).map((x) => x.name),
  ).catch(() => ['check-failed'])
  ok('C-1 finally 清理生效：本轮创建的测试卡片 0 残留', left.length === 0, JSON.stringify({ left, failed }))
}

let crashed = null
try {
  const loaded = await goto(`${APP}/platform/daily-affairs/invoices`)
  ok('A0 发票管理页加载完成', loaded === true, String(loaded))

  // =========================================================================
  // 断言 1：重新提取三按钮
  // =========================================================================
  await clickCard('其它票据')
  await sleep(2500)
  // 勾选第一行 → **轮询等浮动栏按钮挂载且可用**。
  //
  // 真机取证（与 d105 同一根因）：浮动栏走 v-if，未选中时按钮根本不在 DOM；
  // 且 `.t-checkbox` 外层 div 的 click 不保证切换。必须点 __input 再等按钮就绪。
  const picked = await p.evaluate(() => {
    const cb = document.querySelector('.doc-table tbody .t-checkbox__input, .doc-table tbody input[type="checkbox"]')
    if (!cb) return false
    const checked = cb.checked || cb.closest('.t-checkbox')?.classList.contains('t-is-checked') || false
    if (!checked) cb.click()
    return true
  })
  let batchReady = false
  for (let i = 0; i < 20; i++) {
    batchReady = await p.evaluate(() => {
      const b = document.querySelector('[data-invoice-batch-reextract]')
      if (!b || b.disabled) return false
      const r = b.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }).catch(() => false)
    if (batchReady) break
    await sleep(250)
  }

  let popupInfo = null
  if (picked && batchReady) {
    // **必须用真实鼠标按视口坐标点击**：locator.click 会被残留遮罩判「被遮挡」，
    // force:true 内部 hit-test 仍失败，dispatchEvent 的合成坐标不驱动 TDesign 定位。
    const rect = await p.evaluate(() => {
      const b = document.querySelector('[data-invoice-batch-reextract]')
      if (!b) return null
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (rect) await p.mouse.click(rect.x, rect.y)
    await sleep(1200)
    popupInfo = await p.evaluate(() => {
      const pop = document.querySelector('.cc-extra') || document.querySelector('.t-popup__content')
      if (!pop) return null
      const btns = Array.from(pop.querySelectorAll('button')).map((x) => ({
        text: (x.innerText || '').trim(),
        cls: x.className,
      }))
      return { btns, text: (pop.innerText || '').replace(/\s+/g, ' ').slice(0, 160) }
    })
  }
  const btnTexts = (popupInfo?.btns || []).map((x) => x.text)
  ok('B1 重新提取气泡不含「删除」按钮', !!popupInfo && !btnTexts.includes('删除'),
    JSON.stringify(popupInfo))
  // 第 107 轮契约变更：三按钮收敛为两按钮（去掉「取消」——点外部/Esc 即可关闭）
  ok('B2 气泡按序含「仅提取 / 确定」两按钮（无「取消」）',
    btnTexts.length === 2 && btnTexts[0] === '仅提取' && btnTexts[1] === '确定',
    JSON.stringify(btnTexts))
  // 「确定」必须是主题绿实心（primary），「仅提取」是描边
  const confirmBtn = (popupInfo?.btns || []).find((x) => x.text === '确定')
  const extraBtn = (popupInfo?.btns || []).find((x) => x.text === '仅提取')
  ok('B3 「确定」为主题绿实心、「仅提取」为描边',
    !!confirmBtn && /t-button--theme-primary/.test(confirmBtn.cls)
    && !!extraBtn && /variant-outline|t-button--variant-outline/.test(extraBtn.cls),
    JSON.stringify({ confirm: confirmBtn?.cls, extra: extraBtn?.cls }))
  await p.screenshot({ path: `${SHOTS}/d106-b1-reextract.png` })

  // 点「仅提取」→ 断言不发 reparse
  const beforeReparse = reparseCalls.length
  let clickedOnly = false
  const onlyRect = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.cc-extra button'))
      .find((x) => (x.innerText || '').trim() === '仅提取')
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (onlyRect) {
    await p.mouse.click(onlyRect.x, onlyRect.y)
    clickedOnly = true
  }
  await sleep(4000)
  ok('B4 点「仅提取」不触发 reparse 请求',
    clickedOnly && reparseCalls.length === beforeReparse,
    JSON.stringify({ clicked: clickedOnly, before: beforeReparse, after: reparseCalls.length }))

  // =========================================================================
  // 断言 2：新建卡片 & 新建胶囊删除气泡稳固
  // =========================================================================
  await reload()
  const cardName = `临时卡${RUN}`
  const cardId = await createCard(cardName)
  // 建卡必须带子分类才会显示（前端按「有分类」过滤）
  if (cardId) {
    const r = await api('/api/v1/fleet/categories', {
      method: 'POST',
      body: JSON.stringify({
        scope: 'invoice', name: `${cardName}-子`, group_id: cardId, enabled: true,
        subs: [{ name: 'f1', label: '字段一', enabled: true, data_type: 'text', width: 0 }],
      }),
    })
    const cid = String((r?.body?.data || {}).id || '')
    if (cid) created.categories.push(cid)
  }
  ok('C0 临时卡片已创建（finally 删除）', !!cardId, JSON.stringify({ cardId }))
  await reload()

  // 悬停 3.1s 让操作组浮现。
  //
  // 组件监听 @mouseenter 且要求「持续停留 3 秒」（hoverRevealMs=3000）。
  // 合成 mouseenter 不改变真实指针位置，任何一次布局重排都会让组件判定离开，
  // 因此必须用**真实鼠标**移到卡片中心并保持不动，再轮询等操作组出现。
  let opsVisible = false
  const cardBox = await p.evaluate((nm) => {
    const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
      .find((x) => (x.innerText || '').includes(nm))
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, cardName)
  if (cardBox) {
    await p.mouse.move(cardBox.x, cardBox.y, { steps: 10 })
    for (let i = 0; i < 24 && !opsVisible; i++) {
      await sleep(400)
      opsVisible = await p.evaluate(() => !!document.querySelector('[data-card-hover-ops]'))
      // 指针若被布局变化甩出卡片，重新对准中心（保持悬停）
      if (!opsVisible) await p.mouse.move(cardBox.x, cardBox.y, { steps: 3 }).catch(() => {})
    }
  }
  ok('C1 卡片悬浮操作组已浮现（前置条件）', opsVisible === true, JSON.stringify({ opsVisible, cardBox }))

  // 点删除图标 → 断言气泡 1000ms 仍可见、不飘左下角。
  //
  // 用 JS click 而不是 p.mouse.click：真实鼠标移向图标会让指针短暂离开卡片，
  // 那是**用户真实操作**里也会发生的事 —— 本轮修复（pinCard）正是要保证
  // 这种情况下气泡不消失。JS click 直接命中按钮，能稳定复现「点完指针不在卡上」。
  let cardPopup = null
  const clickedDel = await p.evaluate(() => {
    const btn = document.querySelector('[data-card-delete]')
    if (!btn) return false
    btn.click()
    return true
  }).catch(() => false)
  if (clickedDel) {
    await sleep(1000)
    cardPopup = await p.evaluate(() => {
      const vis = Array.from(document.querySelectorAll('.t-popup__content')).filter((x) => {
        const r = x.getBoundingClientRect()
        const cs = getComputedStyle(x)
        return r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      if (!vis.length) return null
      const r = vis[0].getBoundingClientRect()
      return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), text: (vis[0].innerText || '').replace(/\s+/g, ' ').slice(0, 60) }
    })
  }
  ok('C2 卡片删除气泡点击后 1000ms 仍持续可见',
    !!cardPopup, JSON.stringify({ clicked: clickedDel, cardPopup }))
  ok('C3 卡片删除气泡锚定在按钮附近（非左下角）',
    !!cardPopup && cardPopup.left > 200 && cardPopup.top > 60,
    JSON.stringify(cardPopup))
  await p.screenshot({ path: `${SHOTS}/d106-c2-carddel.png` })

  // 点「删除」完成删除
  if (cardPopup) {
    const okBtn = p.locator('.t-popup__content button:has-text("删除")').first()
    await okBtn.click({ timeout: 8000 }).catch(() => {})
    await sleep(3000)
  }
  const stillThere = await api('/api/v1/fleet/invoice-cards').then((r) =>
    (r?.body?.data || []).some((x) => String(x.id || '') === cardId),
  ).catch(() => true)
  ok('C4 点「删除」后卡片真正删除并持久化', stillThere === false, JSON.stringify({ stillThere }))

  // ---- 新建胶囊分组 × 删除气泡 ----
  await reload()
  await clickCard('其它票据')
  await sleep(2500)
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const ready = await p.evaluate(() => !!document.querySelector('.standard-settings-drawer [data-sfcf-row]'))
    if (ready) break
  }
  await sleep(1200)
  // 点 + 新建分组
  const addBtn = p.locator('[data-ics-add-group]').first()
  await addBtn.click({ timeout: 10000 }).catch(() => {})
  await sleep(900)
  const grpName = `临时组${RUN}`
  const inputOk = await p.evaluate((nm) => {
    const el = document.querySelector('[data-ics-new-group] input')
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(el, nm)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  }, grpName)
  await sleep(600)
  await p.evaluate(() => {
    const el = document.querySelector('[data-ics-new-group] input')
    el?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    el?.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
  })
  await sleep(3500)
  // 记录新分组 id 供清理
  const grpId = await api('/api/v1/fleet/categories?scope=invoice').then((r) =>
    String(((r?.body?.data || []).find((x) => String(x.name || '') === grpName) || {}).id || ''),
  ).catch(() => '')
  if (grpId) created.categories.push(grpId)
  ok('C5 临时胶囊分组已创建（finally 删除）', !!inputOk && !!grpId, JSON.stringify({ inputOk, grpId }))

  // 点该分组的 ×
  let grpPopup = null
  const grpDelClicked = await p.evaluate((nm) => {
    const tab = document.querySelector(`[data-ics-group="${nm}"]`)
    const del = tab?.querySelector('[data-ics-group-del]')
    if (!del) return false
    del.click()
    return true
  }, grpName).catch(() => false)
  if (grpDelClicked) {
    await sleep(1000)
    grpPopup = await p.evaluate(() => {
      const vis = Array.from(document.querySelectorAll('.t-popup__content')).filter((x) => {
        const r = x.getBoundingClientRect()
        const cs = getComputedStyle(x)
        return r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      if (!vis.length) return null
      const r = vis[0].getBoundingClientRect()
      return { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), text: (vis[0].innerText || '').replace(/\s+/g, ' ').slice(0, 60) }
    })
  }
  ok('C6 胶囊删除气泡点击后 1000ms 仍持续可见', !!grpPopup, JSON.stringify({ grpDelClicked, grpPopup }))
  ok('C7 胶囊删除气泡不飘左下角（left>400 且 top<400）',
    !!grpPopup && grpPopup.left > 400 && grpPopup.top < 400,
    JSON.stringify(grpPopup))
  await p.screenshot({ path: `${SHOTS}/d106-c6-grpdel.png` })

  // 点删除完成
  if (grpPopup) {
    await p.locator('.t-popup__content button:has-text("删除")').first().click({ timeout: 8000 }).catch(() => {})
    await sleep(2500)
  }
  const grpGone = await api('/api/v1/fleet/categories?scope=invoice').then((r) =>
    !(r?.body?.data || []).some((x) => String(x.name || '') === grpName),
  ).catch(() => false)
  ok('C8 点「删除」后胶囊分组真正删除', grpGone === true, JSON.stringify({ grpGone }))

  // =========================================================================
  // 断言 3：电费 P2 票号 + 其它票据正则齐全
  // =========================================================================
  await p.locator('.standard-settings-drawer .t-drawer__close-btn').first().click({ timeout: 8000 }).catch(() => {})
  await sleep(1200)
  await reload()
  await clickCard('电费发票')
  await sleep(3000)
  // 直接从业务列表 DOM 读「2026-12-05 + P2」行的发票号码列。
  // 不用 /api/v1/knowledge 列表接口：它按知识库分页，且 custom_metadata 的
  // 结构随版本变化，从 DOM 读到的就是用户看到的那个值（更有说服力）。
  const p2Rows = await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const out = []
    for (const r of rows) {
      const cells = Array.from(r.querySelectorAll('td')).map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim())
      const txt = cells.join(' | ')
      if (!/2026-12-05/.test(txt)) continue
      out.push({ cells, txt: txt.slice(0, 220) })
    }
    return out
  })
  // P2 行的判据：同一日期下，票号列必须是 20 位数字。
  //
  // 注意：票号单元格里带页码徽标（如 `26507000000351962607P2`），
  // 因此用「包含 20 位数字且不是 P1 那个」判定，不能要求整格纯数字。
  const P1NO = '26507000000351962606'
  const find20 = (cells) => {
    for (const cell of cells) {
      const m = String(cell).match(/([0-9]{20})/)
      if (m && m[1] !== P1NO) return m[1]
    }
    return ''
  }
  const p2No = p2Rows.map((x) => find20(x.cells)).find(Boolean) || ''
  ok('D1 电费 P2 票号为真实 20 位数字（非空、非 --）',
    /^[0-9]{20}$/.test(String(p2No)),
    JSON.stringify({ p2No, p2RowCount: p2Rows.length, sample: p2Rows.map((x) => x.txt).slice(0, 2) }))
  await p.screenshot({ path: `${SHOTS}/d106-d1-p2.png` })

  // 其它票据设置 → 提取规则 → 办公费/快递费/其它发票 正则非空
  await reload()
  await clickCard('其它票据')
  await sleep(2500)
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const ready = await p.evaluate(() => !!document.querySelector('.standard-settings-drawer [data-sfcf-row]'))
    if (ready) break
  }
  await sleep(1200)
  // 开「提取规则」开关
  const ruleOn = await p.evaluate(() => {
    const sw = document.querySelector('[data-ics-modebar] .t-switch')
      || Array.from(document.querySelectorAll('.t-switch')).find((x) => {
        const t = (x.closest('label,div')?.innerText || '')
        return /提取规则/.test(t)
      })
    if (!sw) return false
    const btn = sw.querySelector('.t-switch__node') || sw
    btn.click()
    return true
  }).catch(() => false)
  await sleep(2500)

  const ruleStats = []
  for (const cat of ['办公费', '快递费', '其它发票']) {
    const picked2 = await p.evaluate((nm) => {
      const tab = document.querySelector(`[data-ics-group="${nm}"]`)
      if (!tab) return false
      tab.click()
      return true
    }, cat).catch(() => false)
    if (!picked2) { ruleStats.push({ cat, ok: false, why: 'no-tab' }); continue }
    await sleep(1800)
    const st = await p.evaluate(() => {
      const inputs = Array.from(document.querySelectorAll('[data-sfcf-rule] input'))
      const filled = inputs.filter((x) => String(x.value || '').trim() !== '')
      return { total: inputs.length, filled: filled.length, sample: filled.slice(0, 2).map((x) => x.value.slice(0, 30)) }
    })
    ruleStats.push({ cat, ...st, ok: st.filled > 0 })
  }
  ok('D2 办公费/快递费/其它发票 提取规则已配有效正则（非全「未配置」）',
    ruleStats.length === 3 && ruleStats.every((x) => x.ok),
    JSON.stringify({ ruleOn, ruleStats }))
  await p.screenshot({ path: `${SHOTS}/d106-d2-rules.png` })

  // =========================================================================
  // 断言 4：胶囊清晰 + `+` 展开左推与空失焦隐藏
  // =========================================================================
  const capStyle = await p.evaluate(() => {
    const g = document.querySelector('.ics-groups')
    const pill = document.querySelector('.sfcf-group-tab')
    if (!g) return null
    const gs = getComputedStyle(g)
    const ps = pill ? getComputedStyle(pill) : null
    return {
      groupsTransform: gs.transform,
      groupsWillChange: gs.willChange,
      pillTransform: ps ? ps.transform : null,
      pillWillChange: ps ? ps.willChange : null,
    }
  })
  ok('E1 胶囊栏静止态 transform=none 且 will-change=auto',
    !!capStyle && capStyle.groupsTransform === 'none'
    && (capStyle.groupsWillChange === 'auto' || capStyle.groupsWillChange === ''),
    JSON.stringify(capStyle))
  ok('E2 胶囊按钮静止态 transform=none（文字不发糊）',
    !!capStyle && (capStyle.pillTransform === 'none' || capStyle.pillTransform === null),
    JSON.stringify({ pillTransform: capStyle?.pillTransform }))

  // `+` 展开：输入框必须完整可见（right <= bar.right + 1）
  const plusInfo = await p.evaluate(async () => {
    const bar = document.querySelector('.ics-groups')
    const add = document.querySelector('[data-ics-add-group]')
    if (!bar || !add) return { found: false }
    add.click()
    await new Promise((r) => setTimeout(r, 900))
    const inp = document.querySelector('[data-ics-new-group]')
    if (!inp) return { found: true, inputShown: false }
    const ir = inp.getBoundingClientRect()
    const br = bar.getBoundingClientRect()
    return {
      found: true, inputShown: true,
      inputRight: Math.round(ir.right), barRight: Math.round(br.right),
      fullyVisible: ir.right <= br.right + 1,
      focused: document.activeElement === inp.querySelector('input'),
    }
  })
  ok('E3 点 `+` 输入框完整可见（right <= bar.right + 1）',
    !!plusInfo && plusInfo.fullyVisible === true, JSON.stringify(plusInfo))
  ok('E4 点 `+` 后输入框自动 focus', !!plusInfo && plusInfo.focused === true, JSON.stringify({ focused: plusInfo?.focused }))
  await p.screenshot({ path: `${SHOTS}/d106-e3-plus.png` })

  // 空值失焦 → 自动收起
  const blurInfo = await p.evaluate(async () => {
    const inp = document.querySelector('[data-ics-new-group] input')
    if (!inp) return { found: false }
    inp.blur()
    await new Promise((r) => setTimeout(r, 900))
    return { found: true, stillShown: !!document.querySelector('[data-ics-new-group]') }
  })
  ok('E5 空值失焦后输入框自动收起（恢复为 + 按钮）',
    !!blurInfo && blurInfo.stillShown === false, JSON.stringify(blurInfo))

  // =========================================================================
  // 断言 5：项目明细间距/列对齐/去废话
  // =========================================================================
  // **必须先关掉「提取规则」**：开启时主行是 5 列布局（正则列吃满），
  // 子行仍是 7 列，两者本就不可比。关闭后主行恢复 7 列，才是真实对齐场景。
  await p.evaluate(() => {
    const sw = document.querySelector('[data-ics-modebar] .t-switch')
      || Array.from(document.querySelectorAll('.t-switch')).find((x) => {
        const t = (x.closest('label,div')?.innerText || '')
        return /提取规则/.test(t)
      })
    if (!sw) return
    const isOn = sw.classList.contains('t-is-checked')
    if (isOn) (sw.querySelector('.t-switch__node') || sw).click()
  }).catch(() => {})
  await sleep(1800)

  // 展开「项目明细」
  const expandInfo = await p.evaluate(async () => {
    const btn = document.querySelector('[data-sfcf-expand]')
    if (!btn) return { found: false }
    btn.click()
    await new Promise((r) => setTimeout(r, 900))
    return { found: true, expanded: document.querySelectorAll('[data-ics-sub-row]').length }
  })
  ok('F0 「项目明细」可展开（前置条件）', !!expandInfo && expandInfo.found === true, JSON.stringify(expandInfo))

  // 废话文案必须不存在
  const hintGone = await p.evaluate(() =>
    !(document.body.innerText || '').includes('这些列会同时出现在'))
  ok('F1 页面不含「这些列会同时出现在…」废话文案', hintGone === true, String(hintGone))

  // 主行间距 + 子行对齐。
  //
  // 主行必须取**展开的那一行**（itemsToggle）：页面上第一行可能是普通字段，
  // 其开关列数量与项目明细行不同，用它当基准会取不到主行开关列。
  const alignInfo = await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('[data-sfcf-row]'))
    const row = rows.find((r) => r.querySelector('[data-sfcf-expand]')) || rows[0]
    const nameCell = row?.querySelector('.sfcf-name-cell')
    const typeCell = row?.querySelector('.sfcf-type')
    const sub = document.querySelector('[data-ics-sub-row]')
    if (!row || !nameCell || !typeCell) return { found: false }
    const nr = nameCell.getBoundingClientRect()
    const tr = typeCell.getBoundingClientRect()
    const out = {
      found: true,
      mainGap: Math.round(tr.left - nr.right),
      mainTypeLeft: Math.round(tr.left),
      rowName: row.getAttribute('data-sfcf-field') || '',
    }
    if (sub) {
      const st = sub.querySelector('.ics-sub-type')
      const sw = sub.querySelector('.ics-sub-swcell')
      const sd = sub.querySelector('.ics-sub-del')
      if (st) out.subTypeLeft = Math.round(st.getBoundingClientRect().left)
      if (sw) out.subSwitchLeft = Math.round(sw.getBoundingClientRect().left)
      if (sd) out.subDelCenter = Math.round(sd.getBoundingClientRect().left + sd.getBoundingClientRect().width / 2)
      // 主行开关列：取「字段」那一列（最后一列开关），与子行语义一致
      const msw = Array.from(row.querySelectorAll('.sfcf-swcell'))
      if (msw.length) out.mainSwitchLeft = Math.round(msw[msw.length - 1].getBoundingClientRect().left)
      out.mainSwitchCount = msw.length
      const mop = row.querySelector('.sfcf-op')
      if (mop) {
        const or = mop.getBoundingClientRect()
        out.mainOpCenter = Math.round(or.left + or.width / 2)
      }
    }
    return out
  })
  ok('F2 子字段「数据类型」与主字段类型列对齐（偏差 <= 3px）',
    !!alignInfo && alignInfo.subTypeLeft != null
    && Math.abs(alignInfo.subTypeLeft - alignInfo.mainTypeLeft) <= 3,
    JSON.stringify(alignInfo))
  ok('F3 子字段「启用开关」与主字段开关列对齐（偏差 <= 3px）',
    !!alignInfo && alignInfo.subSwitchLeft != null && alignInfo.mainSwitchLeft != null
    && Math.abs(alignInfo.subSwitchLeft - alignInfo.mainSwitchLeft) <= 3,
    JSON.stringify({ sub: alignInfo?.subSwitchLeft, main: alignInfo?.mainSwitchLeft }))
  ok('F4 子字段删除图标与主字段操作列中心对齐（偏差 <= 3px）',
    !!alignInfo && alignInfo.subDelCenter != null && alignInfo.mainOpCenter != null
    && Math.abs(alignInfo.subDelCenter - alignInfo.mainOpCenter) <= 3,
    JSON.stringify({ sub: alignInfo?.subDelCenter, main: alignInfo?.mainOpCenter }))
  await p.screenshot({ path: `${SHOTS}/d106-f2-align.png` })

  // 主行名称与类型间距必须与普通字段行一致（同一套网格）
  ok('F5 主行名称框与类型框有稳定间距（>= 6px 且 <= 14px）',
    !!alignInfo && alignInfo.mainGap >= 6 && alignInfo.mainGap <= 14,
    JSON.stringify({ mainGap: alignInfo?.mainGap }))

  // =========================================================================
  // 零污染
  // =========================================================================
  ok('Z1 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('Z2 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  try {
    await Promise.race([
      cleanup(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('cleanup timeout 120s')), 120000)),
    ])
  } catch (e) { ok('C-2 cleanup 执行异常', false, String(e)) }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d106-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
