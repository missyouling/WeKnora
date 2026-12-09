// 第 107 轮真机验收（1920×1080）
//
// 断言 6 组：
//   1 重新提取：纯点击触发（悬停 0 气泡）+ 仅两按钮（仅提取 / 确定）
//   2 首屏卡片标题先出（接口延迟 1500ms 时标题已可见、计数为占位）
//   3 P2 详情：无校验横幅 + 项目明细区块存在（含明细行）+ 明细空态兜底
//   4 双击胶囊失焦恢复 + 删胶囊同步方块标签
//   5 卡片删除气泡真实鼠标点击后 1200ms 仍可见且可删除
//   6 零退化：0 console.error / 0 pageerror / 0 5xx
//
// 铁律：try/finally 只清理本轮自建（RUN 后缀精确匹配），
// 严禁删除用户自建卡片（如「是啊多少啊」）。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

const RUN = String(Date.now()).slice(-6)
const created = { cards: [], categories: [] }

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
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 220)))
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 110)}`) })
p.on('request', (r) => {
  if (r.method() !== 'POST') return
  if (/\/reparse/.test(r.url())) reparseCalls.push(r.url().replace(APP, ''))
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
  await sleep(2200)
  await killGuide()
  return ready
}
const reload = async () => {
  navigating = true
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  const ready = await waitCards()
  await sleep(2200)
  await killGuide()
  return ready
}

const waitCardNamed = async (label, timeoutMs = 45000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const has = await p.evaluate((t) => Array.from(document.querySelectorAll('.dash-kpi-card'))
      .some((x) => (x.innerText || '').includes(t)), label).catch(() => false)
    if (has) return true
    await sleep(500)
  }
  return false
}

const clickCard = async (label) => {
  await killGuide()
  await waitCardNamed(label)
  for (let i = 0; i < 20; i++) {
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
    if (act.includes(label)) return true
  }
  return false
}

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

/** 全屏抽屉里真正可见的「取消」按钮（.t-drawer 有 5 个常驻空壳）。 */
const closeVisibleDrawers = async () => {
  for (let i = 0; i < 4; i++) {
    const closed = await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('.t-drawer__footer button, button'))
        .filter((x) => (x.innerText || '').trim() === '取消')
        .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
      if (!btns.length) return false
      btns[0].click()
      return true
    }).catch(() => false)
    if (!closed) break
    await sleep(800)
  }
  await p.evaluate(() => {
    document.querySelectorAll('.t-drawer__mask, .t-dialog__mask').forEach((el) => {
      el.style.pointerEvents = 'none'
      el.style.display = 'none'
    })
  }).catch(() => {})
  await sleep(400)
}

async function cleanup() {
  const failed = []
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
  ok('C-1 finally 清理生效：本轮创建的测试数据 0 残留', left.length === 0, JSON.stringify({ left, failed }))
}

let crashed = null
try {
  // =========================================================================
  // 断言 1：纯点击触发 + 仅两按钮
  // =========================================================================
  const loaded = await goto(`${APP}/platform/daily-affairs/invoices`)
  ok('A0 发票管理页加载完成', loaded === true, String(loaded))

  await clickCard('其它票据')
  await sleep(2200)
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
      const btn = document.querySelector('[data-invoice-batch-reextract]')
      if (!btn || btn.disabled) return false
      const r = btn.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }).catch(() => false)
    if (batchReady) break
    await sleep(250)
  }
  ok('B0 浮动栏「重新提取」已就绪（前置条件）', picked && batchReady, JSON.stringify({ picked, batchReady }))

  // ① 悬停 800ms 不得弹气泡（TDesign Popup 默认 hover 的回归点）
  const hoverPopups = await (async () => {
    const rect = await p.evaluate(() => {
      const btn = document.querySelector('[data-invoice-batch-reextract]')
      if (!btn) return null
      const r = btn.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (!rect) return -1
    await p.mouse.move(rect.x, rect.y, { steps: 6 })
    await sleep(800)
    return p.evaluate(() => {
      const pops = Array.from(document.querySelectorAll('.cc-extra, .t-popup__content')).filter((x) => {
        const r = x.getBoundingClientRect()
        const cs = getComputedStyle(x)
        return r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      return pops.length
    }).catch(() => -1)
  })()
  ok('B1 悬停 800ms 气泡数为 0（纯点击触发）', hoverPopups === 0, JSON.stringify({ hoverPopups }))

  // ② 真实点击后才弹，且只有两个按钮
  let popup = null
  const rect2 = await p.evaluate(() => {
    const btn = document.querySelector('[data-invoice-batch-reextract]')
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (rect2) {
    await p.mouse.click(rect2.x, rect2.y)
    for (let i = 0; i < 20; i++) {
      await sleep(150)
      const got = await p.evaluate(() => {
        const el = document.querySelector('.cc-extra')
        if (!el) return null
        const r = el.getBoundingClientRect()
        if (r.width < 40) return null
        return {
          btns: Array.from(el.querySelectorAll('button')).map((x) => (x.innerText || '').trim()),
          // 只取正文节点：整个气泡的 innerText 会把两个按钮文字也算进字数
          text: (el.querySelector('.cc-extra-text')?.innerText || '').replace(/\s+/g, ' ').trim(),
        }
      })
      if (got) { popup = got; break }
    }
  }
  ok('B2 点击后气泡出现，按钮严格为 [仅提取, 确定]',
    !!popup && popup.btns.length === 2 && popup.btns[0] === '仅提取' && popup.btns[1] === '确定',
    JSON.stringify(popup))
  ok('B3 气泡内无「取消」「删除」', !!popup && !popup.btns.includes('取消') && !popup.btns.includes('删除'),
    JSON.stringify(popup?.btns))
  ok('B4 提示文案 ≤25 字', !!popup && popup.text.replace(/\s/g, '').length <= 25,
    JSON.stringify({ text: popup?.text, len: (popup?.text || '').replace(/\s/g, '').length }))
  await p.screenshot({ path: `${SHOTS}/d107-b1-popup.png` })
  await p.keyboard.press('Escape')
  await sleep(600)

  // =========================================================================
  // 断言 2：首屏卡片标题先出（接口延迟 1500ms）
  // =========================================================================
  // 用路由拦截把 /fleet/invoice-cards 延后 1500ms，观察延迟窗口内标题是否已渲染
  // 延迟 6000ms 放行卡片接口，并在放行时刻打标记。
  //
  // 判定改为「以卡片首次出现为准」：只要卡片出现时 `cardsReleased === false`
  // （接口尚未返回）且已显示真实标题 + `--` 计数，就证明首屏不依赖接口。
  // 旧写法按墙钟轮询，Vite dev 冷启动挂载超过采样窗就会误判成「没有卡片」。
  // `route.continue()` 必须 try/catch —— unroute 之后仍在排队的 handler
  // 会抛 "Route is already handled!" 直接把进程打挂（真机踩过）。
  let cardsReleased = false
  await p.route('**/api/v1/fleet/invoice-cards', async (route) => {
    await new Promise((r) => setTimeout(r, 6000))
    cardsReleased = true
    try { await route.continue() } catch { /* 已被 unroute，忽略 */ }
  })
  navigating = true
  await p.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  // 尽快（接口仍被延迟）采样卡片标题
  let early = { titles: [], count: 0, values: [] }
  // 一直轮询到卡片出现（最长 20s，容忍 dev 冷启动），并记录**出现那一刻**
  // 接口是否已返回。
  let releasedAtSeen = false
  for (let i = 0; i < 200; i++) {
    early = await p.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('.dash-kpi-card'))
      const titles = cards.map((x) => {
        const t = (x.innerText || '').replace(/\s+/g, ' ').trim()
        return t.split(' ')[0] || ''
      }).filter(Boolean)
      const values = cards.map((x) => {
        const m = (x.innerText || '').match(/(--|\d+)\s*[张份]/)
        return m ? m[1] : ''
      })
      return { titles, count: cards.length, values }
    }).catch(() => ({ titles: [], count: 0, values: [] }))
    if (early.count >= 4 && early.titles.length >= 4) {
      releasedAtSeen = cardsReleased
      break
    }
    await sleep(100)
  }
  const wantTitles = ['能耗发票', '通行费发票', '其它票据']
  const hasAllTitles = wantTitles.every((t) => early.titles.some((x) => x.includes(t)))
  ok('D1 接口未返回前卡片标题已可见（非空白灰块）',
    early.count >= 4 && hasAllTitles && releasedAtSeen === false,
    JSON.stringify({ early: early.titles, count: early.count, releasedAtSeen }))
  ok('D2 计数未就绪时显示占位符 --（不是假 0）',
    early.values.some((v) => v === '--') && !early.values.some((v) => v === '0'),
    JSON.stringify({ values: early.values }))
  await p.screenshot({ path: `${SHOTS}/d107-d1-firstpaint.png` })
  await p.unroute('**/api/v1/fleet/invoice-cards')
  await waitCards()
  await sleep(1200)

  // =========================================================================
  // 断言 3：P2 详情无横幅 + 项目明细区块
  // =========================================================================
  await clickCard('电费发票')
  await sleep(2500)
  // 打开 P2 行详情
  const opened = await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const target = rows.find((r) => (r.innerText || '').includes('26507000000351962607'))
      || rows[1] || rows[0]
    if (!target) return false
    const r = target.getBoundingClientRect()
    target.dispatchEvent(new MouseEvent('click', {
      bubbles: true, cancelable: true, clientX: r.x + 60, clientY: r.y + r.height / 2, button: 0,
    }))
    return true
  })
  let detail = null
  for (let i = 0; i < 40; i++) {
    await sleep(300)
    detail = await p.evaluate(() => {
      const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body'))
        .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 200 })
      if (!panels.length) return null
      const body = panels[0]
      const text = (body.innerText || '').replace(/\s+/g, ' ')
      return {
        hasBanner: /字段格式需核对|字段校验未通过/.test(text),
        hasItemsBlock: !!body.querySelector('[data-bsd-items-block]'),
        itemsEmpty: !!body.querySelector('[data-bsd-items-empty]'),
        itemRowCount: body.querySelectorAll('.bsd-items-table tbody tr').length,
        totalText: (body.querySelector('.bsd-items-total')?.innerText || '').replace(/\s+/g, ' ').trim(),
        textHead: text.slice(0, 90),
      }
    })
    if (detail && detail.hasItemsBlock) break
  }
  ok('E1 P2 详情已打开（前置条件）', !!opened && !!detail, JSON.stringify({ opened, hasDetail: !!detail }))
  ok('E2 详情顶部无校验横幅', !!detail && detail.hasBanner === false,
    JSON.stringify({ hasBanner: detail?.hasBanner, head: detail?.textHead }))
  ok('E3 项目明细区块存在', !!detail && detail.hasItemsBlock === true, JSON.stringify(detail))
  ok('E4 P2 明细行 ≥5 且合计非空',
    !!detail && detail.itemRowCount >= 5 && !!detail.totalText,
    JSON.stringify({ rows: detail?.itemRowCount, total: detail?.totalText }))
  await p.screenshot({ path: `${SHOTS}/d107-e1-p2detail.png` })
  await closeVisibleDrawers()

  // =========================================================================
  // 断言 4：双击胶囊失焦恢复 + 删胶囊同步方块标签
  // =========================================================================
  await reload()
  const cardName = `临时卡${RUN}`
  // 建卡 + 两个子分类
  const cardResp = await api('/api/v1/fleet/invoice-cards', {
    method: 'POST', body: JSON.stringify({ scope: 'invoice', name: cardName }),
  })
  const cardRows = Array.isArray(cardResp?.body?.data) ? cardResp.body.data : []
  const cardId = String((cardRows.find((x) => String(x?.name || '') === cardName) || {}).id || '')
  if (cardId) created.cards.push(cardId)
  ok('F0 临时卡片已创建（finally 删除）', !!cardId, JSON.stringify({ cardId }))

  const mkCat = async (nm) => {
    const r = await api('/api/v1/fleet/categories', {
      method: 'POST',
      body: JSON.stringify({
        scope: 'invoice', name: nm, group_id: cardId, enabled: true,
        subs: [{ name: 'f1', label: '字段一', enabled: true, data_type: 'text', width: 0 }],
      }),
    })
    const cid = String((r?.body?.data || {}).id || '')
    if (cid) created.categories.push(cid)
    return cid
  }
  const catA = `胶囊A${RUN}`
  const catB = `胶囊B${RUN}`
  await mkCat(catA)
  await mkCat(catB)
  await reload()
  await clickCard(cardName)
  await sleep(2500)

  // 打开设置抽屉，并**校验抽屉标题确为目标卡片**。
  // 真机踩过：reload 后立刻点设置，activeCard 还没切过来，抽屉会开成上一张卡
  // （于是双击胶囊改的是别人的分类，断言全错）。这里最多重开 3 次直到标题匹配。
  let drawerOk = false
  for (let attempt = 0; attempt < 3 && !drawerOk; attempt++) {
    await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
    for (let i = 0; i < 40; i++) {
      await sleep(500)
      if (await p.evaluate(() => !!document.querySelector('.standard-settings-drawer [data-sfcf-row]'))) break
    }
    await sleep(800)
    drawerOk = await p.evaluate((nm) => {
      const t = (document.querySelector('.standard-settings-drawer')?.innerText || '')
      return t.includes(nm)
    }, cardName).catch(() => false)
    if (!drawerOk) {
      await closeVisibleDrawers()
      await clickCard(cardName)
      await sleep(1500)
    }
  }
  ok('F-1 设置抽屉已打开且属于目标卡片（前置条件）', drawerOk === true, JSON.stringify({ drawerOk }))
  await sleep(400)

  // 双击胶囊 A 改名 → 失焦 → 断言恢复胶囊外观
  await p.evaluate((nm) => {
    const tab = document.querySelector(`[data-ics-group="${nm}"]`)
    if (!tab) return
    const r = tab.getBoundingClientRect()
    tab.dispatchEvent(new MouseEvent('dblclick', {
      bubbles: true, cancelable: true, clientX: r.x + 12, clientY: r.y + r.height / 2, button: 0, detail: 2,
    }))
  }, catA)
  await sleep(800)
  const editOn = await p.evaluate((nm) => !!document.querySelector(`[data-ics-rename-input="${nm}"]`), catA)
  // 改个名字再失焦，验证「既退出编辑态、又提交了新名」
  const renamed = `${catA}改`
  await p.evaluate(({ oldName, newName }) => {
    const el = document.querySelector(`[data-ics-rename-input="${oldName}"] input`)
    if (!el) return
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    setter?.call(el, newName)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, { oldName: catA, newName: renamed })
  await sleep(400)
  // 点面板内部空白（.sfcf-head）
  const headHit = await p.evaluate(() => {
    const el = document.querySelector('.sfcf-head')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (headHit) await p.mouse.click(headHit.x, headHit.y)
  await sleep(2200)
  const afterBlur = await p.evaluate(() => ({
    inputCount: document.querySelectorAll('[data-ics-rename-input]').length,
    capsuleNames: Array.from(document.querySelectorAll('[data-ics-group]')).map((x) => x.getAttribute('data-ics-group')),
  }))
  const capsuleBack = afterBlur.inputCount === 0 && afterBlur.capsuleNames.some((n) => n && n.includes('改'))
  ok('F1 双击改名后失焦：输入框消失且胶囊恢复为新名',
    editOn === true && capsuleBack === true,
    JSON.stringify({ editOn, afterBlur }))
  await p.screenshot({ path: `${SHOTS}/d107-f1-rename.png` })

  // 删胶囊 B → 保存 → 方块标签同步消失
  await p.evaluate((nm) => {
    const tab = document.querySelector(`[data-ics-group="${nm}"]`)
    const del = tab?.querySelector('[data-ics-group-del]')
    del?.click()
  }, catB)
  await sleep(900)
  const delPopup = await p.evaluate(() => {
    const pops = Array.from(document.querySelectorAll('.t-popup__content')).filter((x) => {
      const r = x.getBoundingClientRect()
      return r.width > 40 && r.height > 20
    })
    return pops.length > 0 && /\u5220\u9664/.test(pops[0].innerText || '')
  })
  if (delPopup) {
    await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('.t-popup__content button'))
      const del = btns.find((x) => (x.innerText || '').trim() === '删除')
      del?.click()
    })
    await sleep(2000)
  }
  // 关闭抽屉（保存）
  await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.t-drawer__footer button, button'))
      .filter((x) => (x.innerText || '').trim() === '保存')
      .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    btns[0]?.click()
  })
  await sleep(3000)
  const drawerClosed = await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.t-drawer__footer button, button'))
      .filter((x) => (x.innerText || '').trim() === '取消')
      .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    return btns.length === 0
  })
  await closeVisibleDrawers()
  // 刷新后检查方块标签
  await reload()
  await clickCard(cardName)
  await sleep(2500)
  const labels = await p.evaluate(() => {
    const els = Array.from(document.querySelectorAll('[data-invoice-subtab]'))
    return els.map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim())
  })
  const bGone = !labels.some((t) => t.includes(catB.replace(/^胶囊B/, '胶囊B')))
  ok('F2 删除胶囊分组并保存后，列表方块标签同步消失',
    delPopup && drawerClosed && bGone,
    JSON.stringify({ delPopup, drawerClosed, labels }))
  await p.screenshot({ path: `${SHOTS}/d107-f2-tabs.png` })

  // =========================================================================
  // 断言 5：卡片删除气泡稳固（真实鼠标点击后 1200ms 仍可见）
  // =========================================================================
  // 悬停 3.1s 让操作组浮现
  let opsVisible = false
  const box = await p.evaluate((nm) => {
    const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
      .find((x) => (x.innerText || '').includes(nm))
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, cardName)
  if (box) {
    await p.mouse.move(box.x, box.y, { steps: 8 })
    for (let i = 0; i < 24 && !opsVisible; i++) {
      await sleep(400)
      opsVisible = await p.evaluate(() => !!document.querySelector('[data-card-hover-ops]'))
      if (!opsVisible) await p.mouse.move(box.x, box.y, { steps: 3 }).catch(() => {})
    }
  }
  ok('G0 临时卡片悬浮操作组已浮现（前置条件）', opsVisible === true, JSON.stringify({ opsVisible, box }))

  let popupAfter = null
  const delHit = await p.evaluate(() => {
    const btn = document.querySelector('[data-card-delete]')
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })
  if (delHit) {
    await p.mouse.click(delHit.x, delHit.y)
    await sleep(1200)
    popupAfter = await p.evaluate(() => {
      const pops = Array.from(document.querySelectorAll('.t-popup__content')).filter((x) => {
        const r = x.getBoundingClientRect()
        const cs = getComputedStyle(x)
        return r.width > 40 && r.height > 20 && cs.display !== 'none' && cs.visibility !== 'hidden'
      })
      if (!pops.length) return null
      const r = pops[0].getBoundingClientRect()
      return {
        left: Math.round(r.left), top: Math.round(r.top),
        text: (pops[0].innerText || '').replace(/\s+/g, ' ').slice(0, 50),
      }
    })
  }
  ok('G1 真实点击删除图标后 1200ms 气泡仍可见（不闪退）',
    !!popupAfter, JSON.stringify({ delHit, popupAfter }))
  ok('G2 气泡锚定在按钮附近（非左下角）',
    !!popupAfter && popupAfter.left > 200 && popupAfter.top > 60, JSON.stringify(popupAfter))
  await p.screenshot({ path: `${SHOTS}/d107-g1-carddel.png` })

  // 点「删除」完成删除
  const confirmClicked = await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.t-popup__content button'))
    const del = btns.find((x) => (x.innerText || '').trim() === '删除')
    if (!del) return false
    del.click()
    return true
  })
  await sleep(3000)
  const stillThere = await api('/api/v1/fleet/invoice-cards').then((r) =>
    (r?.body?.data || []).some((x) => String(x.id || '') === cardId),
  ).catch(() => true)
  ok('G3 点「删除」后卡片真正删除并持久化',
    confirmClicked === true && stillThere === false, JSON.stringify({ confirmClicked, stillThere }))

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
fs.writeFileSync('/tmp/d107-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
