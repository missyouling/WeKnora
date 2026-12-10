// 第 111 轮真机验收（1920×1080）
//
// A 全发票分组「项目明细」补齐：9 个业务分类逐个断言 items 存在且启用、子列 8 个；
//   「项目明细」关闭后编辑抽屉同步隐藏（临时开关并还原）
// B 打开抽屉即全折叠：设置抽屉（明细/枚举/高级模式手风琴）+ 详情抽屉源文件预览
// C 新增字段即时保存：不刷新页面新增枚举字段 → 详情抽屉填值保存 → 载荷含该字段 → 刷新回显
//
// 铁律：try/finally 只清理本轮自建临时数据（临时卡片 + 临时枚举字段 + 被临时关闭的 items 开关）。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
const TEMP_CARD = `六同步卡${RUN}`
const ENUM_FIELD = `enum_111_${RUN}`
const ENUM_LABEL = '学历'
const created = { cards: [], enumCatId: '', itemsRestore: null }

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
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 220)))
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 110)}`) })

let metaPayload = ''
let metaReqs = 0
p.on('request', (r) => {
  if (/invoice-metadata/.test(r.url())) { metaPayload = r.postData() || ''; metaReqs += 1 }
})

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

const api = (path, init = {}) => p.evaluate(async ({ path, init }) => {
  const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, ...(init.headers || {}) }
  if (init.body && !h['Content-Type']) h['Content-Type'] = 'application/json'
  const res = await fetch(path, { ...init, headers: h })
  let body = null
  try { body = await res.json() } catch { /* 非 JSON */ }
  return { status: res.status, body }
}, { path, init })

async function reload() {
  navigating = true
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {})
  await sleep(1200)
  navigating = false
}

async function waitCards(minCount = 3, timeoutMs = 120000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = await p.evaluate(() => {
      const cards = document.querySelectorAll('.dash-kpi-card')
      const texts = Array.from(cards).map((x) => (x.innerText || '').replace(/\s+/g, ' '))
      const allZero = texts.length > 0 && texts.every((t) => /\s0张$|\s0份$/.test(t))
      return { n: cards.length, allZero }
    }).catch(() => ({ n: 0, allZero: true }))
    if (st.n >= minCount && !st.allZero) { await sleep(600); await killGuide(); return true }
    await sleep(700)
    await killGuide()
  }
  return false
}

async function clickCard(label) {
  for (let i = 0; i < 30; i++) {
    const hit = await p.evaluate((nm) => {
      const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(nm))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    }, label)
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(2200); return true }
    await sleep(600)
    await killGuide()
  }
  return false
}

async function openSettings() {
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  for (let i = 0; i < 80; i++) {
    await sleep(400)
    if (await p.evaluate(() => document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]').length)) break
  }
  await sleep(1400)
}

async function closeDrawers() {
  for (let i = 0; i < 3; i++) {
    await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('.t-drawer__footer button, .t-dialog__footer button'))
        .filter((x) => /^(取消|关闭)$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
      btns[0]?.click()
    }).catch(() => {})
    await sleep(700)
  }
}

let crashed = ''
try {
  await p.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await waitCards()

  // =======================================================================
  // A 全分组 items 补齐（后端迁移 + 六同步）
  // =======================================================================
  // 能耗发票 / 通行费 / 其它票据是「卡片」（fleet_cert_groups），不是分类；
  // 业务分类就是下面 9 个。把卡片名混进分类断言会永远找不到。
  const EXPECT = ['电费发票', '水费发票', '气费发票', '油费发票', '通行费发票', '办公费', '快递费', '收据类', '其它发票']
  const cats = await api('/api/v1/fleet/categories?scope=invoice')
  const catRows = cats?.body?.data || []
  const missing = []
  const detail = []
  for (const nm of EXPECT) {
    const cat = catRows.find((x) => String(x.name || '') === nm)
    if (!cat) { missing.push(`${nm}(分类不存在)`); continue }
    const items = (cat.subs || []).find((s) => String(s?.name || '') === 'items')
    if (!items) { missing.push(`${nm}(无items)`); continue }
    if (items.enabled === false) { missing.push(`${nm}(items未启用)`); continue }
    detail.push(`${nm}:${(items.sub_fields || []).length}`)
    if ((items.sub_fields || []).length < 6) missing.push(`${nm}(子列不足)`)
  }
  ok('A1 9 个发票业务分组全部具备启用的「项目明细」字段（子列 ≥6）',
    missing.length === 0, JSON.stringify({ missing, detail }))

  // 提取 schema：任一分类的 {{fields_schema}} 必须含 items 定义
  const kbId = await p.evaluate(() => {
    const el = document.querySelector('.dash-kpi-card') || document.body
    let cur = el?.__vueParentComponent
    for (let i = 0; i < 12 && cur; i++) {
      const st = cur.setupState || {}
      if (typeof st.kbId === 'string' && st.kbId) return st.kbId
      cur = cur.parent
    }
    return ''
  }).catch(() => '')
  const schemaOf = async (certType) => {
    const r = await api(`/api/v1/knowledge-bases/${kbId}/extract-config?scope=invoice&cert_type=${encodeURIComponent(certType)}`)
    return String(r?.body?.data?.fields_schema || '')
  }
  const s1 = await schemaOf('办公费')
  const s2 = await schemaOf('水费发票')
  ok('A2 提取 Schema 中已包含「项目明细」定义（办公费 / 水费各验一次）',
    /items/.test(s1) && /items/.test(s2),
    JSON.stringify({ office: s1.slice(0, 160), water: s2.slice(0, 120), kbId: !!kbId }))

  // items 关闭 → 编辑抽屉隐藏（临时关闭并还原）
  const officeCat = catRows.find((x) => String(x.name || '') === '办公费')
  if (officeCat?.id) {
    created.itemsRestore = JSON.parse(JSON.stringify(officeCat))
    const subsOff = (officeCat.subs || []).map((s) => (String(s?.name || '') === 'items' ? { ...s, enabled: false } : s))
    await api(`/api/v1/fleet/categories/${officeCat.id}`, { method: 'PUT', body: JSON.stringify({ ...officeCat, subs: subsOff }) })
    await reload()
    await waitCards()
    await clickCard('其它票据')
    await sleep(2200)
    await p.evaluate(() => Array.from(document.querySelectorAll('[data-invoice-subtab]')).find((x) => /办公费/.test(x.innerText || ''))?.click())
    await sleep(2600)
    const hasRow = await p.evaluate(() => Array.from(document.querySelectorAll('.doc-table tbody tr'))
      .some((r) => !/暂无数据/.test(r.innerText || '')))
    let blockVisible = null
    if (hasRow) {
      const pos = await p.evaluate(() => {
        const row = Array.from(document.querySelectorAll('.doc-table tbody tr')).find((r) => !/暂无数据/.test(r.innerText || ''))
        const r = row.getBoundingClientRect()
        return { x: Math.round(r.x + Math.min(r.width * 0.5, 420)), y: Math.round(r.y + 20) }
      })
      await p.mouse.click(pos.x, pos.y)
      await sleep(4500)
      blockVisible = await p.evaluate(() => {
        const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 300 && r.height > 100 }
        const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
        const body = panels.sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
        return !!body?.querySelector('[data-bsd-items-block]')
      })
      await closeDrawers()
    }
    // 还原
    await api(`/api/v1/fleet/categories/${officeCat.id}`, { method: 'PUT', body: JSON.stringify(created.itemsRestore) })
    ok('A3 关闭「项目明细」后编辑抽屉同步隐藏该区块（六同步；已还原）',
      hasRow === true && blockVisible === false,
      JSON.stringify({ hasRow, blockVisible }))
  } else {
    ok('A3 关闭「项目明细」后编辑抽屉同步隐藏该区块（六同步；已还原）', false, '办公费分类缺失')
  }
  // 临时枚举字段：B 段要展开「枚举选项」面板，C 段要拿它做新增字段保存闭环。
  // 提前建好，避免中途插一次保存打乱折叠态断言。
  const toll0 = (await api('/api/v1/fleet/categories?scope=invoice')).body?.data?.find((x) => String(x.name || '') === '通行费发票')
  if (toll0?.id) {
    created.enumCatId = String(toll0.id)
    await api(`/api/v1/fleet/categories/${toll0.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...toll0,
        subs: [...(toll0.subs || []), {
          name: ENUM_FIELD, label: ENUM_LABEL, enabled: true, is_default: false,
          data_type: 'enum', width: 0, enum_multiple: false,
          enum_options: [{ label: '甲' }, { label: '乙' }],
        }],
      }),
    })
  }
  await reload()
  await waitCards()

  // =======================================================================
  // B 打开抽屉即全折叠
  // =======================================================================
  await clickCard('通行费发票')
  await openSettings()
  // 手动展开：项目明细 + 枚举面板
  const itemsField = await p.evaluate(() => {
    const row = Array.from(document.querySelectorAll('[data-sfcf-row]'))
      .find((x) => (x.querySelector('.sfcf-name-cell input')?.value || '').includes('项目明细'))
    return row?.getAttribute('data-sfcf-field') || 'items'
  })
  /**
   * 展开某个字段的下一级面板。
   *
   * 用 DOM click 而不是 locator.click：字段行在可滚动容器里，locator 的可见性
   * 判定会失败（真机踩过：点完面板仍是 0）。
   *
   * 必须**校验并重试**：抽屉打开后 `loadAll()` 会异步把 activeGroup 从空串设成
   * 当前分类，而 `watch(activeGroup)` 会清空 expandedItems（这是产品的正确行为：
   * 换分类不该串展开态）。若我们的点击早于这次 watch 落地，展开会被立刻抹掉。
   */
  const expandRow = async (name, panelSelector) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await p.evaluate((n) => document.querySelector(`[data-sfcf-field="${n}"] [data-sfcf-expand]`)?.click(), name)
      for (let i = 0; i < 12; i++) {
        await sleep(180)
        if (await p.evaluate((sel) => !!document.querySelector(sel), panelSelector)) return true
      }
    }
    return false
  }
  const itemsOpened = await expandRow(itemsField, '[data-ics-sub-panel]')
  const enumOpened = await expandRow(ENUM_FIELD, '[data-ics-enum-panel]')
  // 先给「字段列表里的两个子面板」取快照 —— 切到高级模式后 StandardFieldConfigList
  // 整体 v-if 卸载，再取就是 0，会把「本来就没展开」误记成「展开后消失了」。
  const panelsBefore = await p.evaluate(() => ({
    subPanel: document.querySelectorAll('[data-ics-sub-panel]').length,
    enumPanel: document.querySelectorAll('[data-ics-enum-panel]').length,
  }))
  // 打开高级模式 + 手风琴
  await p.locator('[data-ics-advanced-toggle]').click().catch(() => {})
  await sleep(1200)
  const accOpened = await p.evaluate(() => {
    const head = document.querySelector('[data-ics-acc-head]')
    head?.click()
    return !!head
  })
  await sleep(1000)
  const accBefore = await p.evaluate(() => document.querySelectorAll('[data-ics-acc-body]').length)
  const beforeClose = { ...panelsBefore, accBody: accBefore }
  await closeDrawers()
  await sleep(1200)
  await openSettings()
  const afterReopen = await p.evaluate(() => ({
    subPanel: document.querySelectorAll('[data-ics-sub-panel]').length,
    enumPanel: document.querySelectorAll('[data-ics-enum-panel]').length,
    accBody: document.querySelectorAll('[data-ics-acc-body]').length,
    advancedOn: (() => {
      const sw = document.querySelector('[data-ics-advanced-toggle]')
      return sw ? (sw.getAttribute('aria-checked') === 'true' || String(sw.className).includes('t-is-checked')) : null
    })(),
    extractOn: (() => {
      const sw = document.querySelector('[data-ics-extract-toggle]')
      return sw ? (sw.getAttribute('aria-checked') === 'true' || String(sw.className).includes('t-is-checked')) : null
    })(),
  }))
  ok('B1 设置抽屉：关闭再打开后明细/枚举面板与手风琴全部折叠',
    itemsOpened === true && enumOpened === true
      && beforeClose.subPanel > 0 && beforeClose.enumPanel > 0
      && afterReopen.subPanel === 0 && afterReopen.enumPanel === 0
      && afterReopen.accBody === 0,
    JSON.stringify({ itemsOpened, enumOpened, beforeClose, afterReopen, accOpened }))
  ok('B2 设置抽屉：高级模式 / 提取规则开关回到默认关闭',
    afterReopen.advancedOn === false && afterReopen.extractOn === false,
    JSON.stringify({ advancedOn: afterReopen.advancedOn, extractOn: afterReopen.extractOn }))
  await p.screenshot({ path: `${SHOTS}/d111-settings-collapsed.png` })
  await closeDrawers()

  // 详情抽屉：源文件预览
  await p.evaluate(() => Array.from(document.querySelectorAll('[data-invoice-subtab]')).find((x) => /通行费发票/.test(x.innerText || ''))?.click())
  await sleep(2600)
  const rowPos = await p.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.doc-table tbody tr')).find((r) => !/暂无数据/.test(r.innerText || ''))
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { x: Math.round(r.x + Math.min(r.width * 0.5, 420)), y: Math.round(r.y + 20) }
  })
  let previewClosed = false
  if (rowPos) {
    await p.mouse.click(rowPos.x, rowPos.y)
    await sleep(4500)
    const openedPreview = await p.evaluate(() => {
      const btn = document.querySelector('.bsd-preview-toggle')
      btn?.click()
      return !!btn
    })
    await sleep(1600)
    const previewOn = await p.evaluate(() => !!document.querySelector('.bsd-preview-pane'))
    await closeDrawers()
    await sleep(1200)
    await p.mouse.click(rowPos.x, rowPos.y)
    await sleep(4200)
    const previewAfter = await p.evaluate(() => ({
      pane: !!document.querySelector('.bsd-preview-pane'),
      iframe: document.querySelectorAll('.bsd-preview-pane iframe').length,
      toggleText: (document.querySelector('.bsd-preview-toggle')?.innerText || '').replace(/\s+/g, ' ').trim(),
    }))
    previewClosed = previewOn === true && previewAfter.pane === false && previewAfter.iframe === 0
    ok('B3 详情抽屉：展开源文件预览后关闭，再打开必须处于折叠态（不挂载 iframe）',
      previewClosed, JSON.stringify({ openedPreview, previewOn, previewAfter }))
    await closeDrawers()
  } else {
    ok('B3 详情抽屉：展开源文件预览后关闭，再打开必须处于折叠态（不挂载 iframe）', false, '无发票行可点')
  }

  // =======================================================================
  // C 新增字段即时保存（不刷新页面）
  // =======================================================================
  await reload()
  await waitCards()
  await clickCard('通行费发票')
  await sleep(2000)
  await p.evaluate(() => Array.from(document.querySelectorAll('[data-invoice-subtab]')).find((x) => /通行费发票/.test(x.innerText || ''))?.click())
  await sleep(2800)
  const pos2 = await p.evaluate(() => {
    const row = Array.from(document.querySelectorAll('.doc-table tbody tr')).find((r) => !/暂无数据/.test(r.innerText || ''))
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { x: Math.round(r.x + Math.min(r.width * 0.5, 420)), y: Math.round(r.y + 20) }
  })
  if (pos2) {
    await p.mouse.click(pos2.x, pos2.y)
    await sleep(4500)
    // 选值
    await p.evaluate((label) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 150 && r.x < innerWidth }
      const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
        .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
      const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
      let node = labelEl; let sel = null
      for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
      ;(sel?.querySelector('.t-input__wrap') || sel)?.click()
    }, ENUM_LABEL)
    await sleep(900)
    await p.evaluate(() => Array.from(document.querySelectorAll('.t-select-option')).find((x) => (x.innerText || '').trim() === '乙')?.click())
    await sleep(800)
    // 中性点击（不按 Esc）
    await p.evaluate(() => {
      const t = document.querySelector('.standard-detail-drawer .bsd-block-title')
      t?.click()
    })
    await sleep(400)
    const putBefore = metaReqs
    await p.evaluate(() => {
      const root = document.querySelector('.standard-detail-drawer')?.closest('.t-drawer')
      const btn = Array.from(root?.querySelectorAll('button') || []).find((x) => /^保存$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
      btn?.click()
    })
    await sleep(4500)
    const putDelta = metaReqs - putBefore
    const payloadHas = metaPayload.includes(`"${ENUM_FIELD}":"乙"`)
    ok('C1 保存请求载荷包含新增字段（PUT 实际发出且带值）',
      putDelta >= 1 && payloadHas,
      JSON.stringify({ putDelta, fieldInPayload: (metaPayload.match(new RegExp(`"${ENUM_FIELD}":"[^"]{0,12}"`)) || ['(none)'])[0] }))

    await reload()
    await waitCards()
    await clickCard('通行费发票')
    await sleep(2000)
    await p.evaluate(() => Array.from(document.querySelectorAll('[data-invoice-subtab]')).find((x) => /通行费发票/.test(x.innerText || ''))?.click())
    await sleep(2800)
    const pos3 = await p.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.doc-table tbody tr')).find((r) => !/暂无数据/.test(r.innerText || ''))
      if (!row) return null
      const r = row.getBoundingClientRect()
      return { x: Math.round(r.x + Math.min(r.width * 0.5, 420)), y: Math.round(r.y + 20) }
    })
    let shown = ''
    if (pos3) {
      await p.mouse.click(pos3.x, pos3.y)
      await sleep(4500)
      shown = await p.evaluate((label) => {
        const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 150 && r.x < innerWidth }
        const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
          .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
        const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
        let node = labelEl; let sel = null
        for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
        return sel ? ((sel.querySelector('input')?.value || '') + ' ' + (sel.innerText || '')).trim() : ''
      }, ENUM_LABEL)
      await closeDrawers()
    }
    ok('C2 刷新后详情抽屉回显该值（新增字段保存链路闭环）',
      shown.includes('乙'), JSON.stringify({ shown }))
  } else {
    ok('C1 保存请求载荷包含新增字段（PUT 实际发出且带值）', false, '无发票行可点')
    ok('C2 刷新后详情抽屉回显该值（新增字段保存链路闭环）', false, '无发票行可点')
  }

  ok('Z1 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('Z2 全流程 0 pageerror', !errs.some((x) => x.startsWith('PAGEERROR')), JSON.stringify(errs.slice(0, 3)))
  ok('Z3 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  try {
    await closeDrawers()
    await p.keyboard.press('Escape').catch(() => {})
    // 还原被临时关闭的 items
    if (created.itemsRestore?.id) {
      await api(`/api/v1/fleet/categories/${created.itemsRestore.id}`, {
        method: 'PUT', body: JSON.stringify(created.itemsRestore),
      })
    }
    // 删临时枚举字段
    if (created.enumCatId) {
      const cats = await api('/api/v1/fleet/categories?scope=invoice')
      const cat = (cats?.body?.data || []).find((x) => String(x.id || '') === created.enumCatId)
      if (cat && (cat.subs || []).some((s) => String(s?.name || '') === ENUM_FIELD)) {
        await api(`/api/v1/fleet/categories/${cat.id}`, {
          method: 'PUT',
          body: JSON.stringify({ ...cat, subs: (cat.subs || []).filter((s) => String(s?.name || '') !== ENUM_FIELD) }),
        })
      }
    }
    const leftSubs = await api('/api/v1/fleet/categories?scope=invoice').then((r) =>
      (r?.body?.data || []).flatMap((cc) => (cc.subs || []).filter((s) => String(s?.name || '') === ENUM_FIELD)),
    ).catch(() => ['check-failed'])
    const itemsStillOff = await api('/api/v1/fleet/categories?scope=invoice').then((r) => {
      const cat = (r?.body?.data || []).find((x) => String(x.name || '') === '办公费')
      const items = (cat?.subs || []).find((s) => String(s?.name || '') === 'items')
      return items ? items.enabled === false : 'missing'
    }).catch(() => 'check-failed')
    ok('CLEAN 本轮临时数据 0 残留（items 开关已还原）',
      leftSubs.length === 0 && itemsStillOff === false,
      JSON.stringify({ leftSubs, itemsStillOff }))
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d111-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
