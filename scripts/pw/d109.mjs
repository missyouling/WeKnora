// 第 109 轮真机验收（1920×1080）
//
// A 卡片删除：页面级 t-dialog 稳定停留 1500ms、删除生效、有数据卡 409 拦截
// B 新建卡片：点「+」后不点输入框直接点外部 → 立即收起；点输入框不输入再点外部 → 同样收起
// C 三层列对齐：箭头/名称/类型 三个轨道跨「普通行 / 项目明细 / 明细子字段 / 枚举选项」重合
// D 历史记录：文件名无格式徽章；历史设置无提取规则 / 高级模式开关
// E /invoices 提速：默认近一月 200 且 <5s
//
// 铁律：try/finally 只清理本轮自建（临时卡 + 临时枚举字段），不动用户卡片。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
const TEMP_CARD = `临时卡${RUN}`
const ENUM_FIELD = `enum_probe_${RUN}`
const created = { cards: [], enumCatId: '' }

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

const clickCard = async (label) => {
  await killGuide()
  for (let i = 0; i < 20; i++) {
    const hit = await p.evaluate((t) => {
      const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(t))
      if (!el) return false
      el.click()
      return true
    }, label)
    if (!hit) { await sleep(500); continue }
    await sleep(800)
    const act = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card.is-active')
      return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    if (act.includes(label)) return true
  }
  return false
}

/** 悬停到操作组浮现（组件要求停留 3000ms，这里持续派发 mouseenter）。 */
const revealCardOps = async (label) => {
  // 真实鼠标移动：操作组要「指针持续停留 3s」才浮现，合成事件不会驱动组件的
  // 计时器（d107 已验证的做法）。先把目标卡滚进视口，避免坐标落在视口外。
  await p.evaluate((t) => {
    const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
      .find((x) => (x.innerText || '').includes(t))
    el?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, label).catch(() => {})
  await sleep(400)
  for (let i = 0; i < 30; i++) {
    const box = await p.evaluate((t) => {
      const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(t))
      if (!el) return null
      const r = el.getBoundingClientRect()
      if (r.width === 0) return null
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), hasBtn: !!el.querySelector('[data-card-delete]') }
    }, label)
    if (!box) { await sleep(500); continue }
    await p.mouse.move(box.x, box.y, { steps: 6 })
    if (box.hasBtn) return true
    await sleep(350)
  }
  return false
}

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
    await sleep(700)
  }
  await p.evaluate(() => {
    document.querySelectorAll('.t-drawer__mask, .t-dialog__mask').forEach((el) => {
      el.style.pointerEvents = 'none'
      el.style.display = 'none'
    })
  }).catch(() => {})
  await sleep(300)
}

const openSettings = async () => {
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  for (let i = 0; i < 80; i++) {
    await sleep(400)
    const st = await p.evaluate(() => {
      const root = document.querySelector('.standard-settings-drawer')
      if (!root) return { rows: 0, add: false }
      return { rows: root.querySelectorAll('[data-sfcf-row]').length, add: !!root.querySelector('[data-ics-add-field]') }
    })
    if (st.add && st.rows > 0) break
  }
  await sleep(1200)
  return p.evaluate(() => !!document.querySelector('.standard-settings-drawer'))
}

let crashed = null
try {
  // =========================================================================
  // A 卡片删除：独立弹窗
  // =========================================================================
  await goto(`${APP}/platform/daily-affairs/invoices`)
  const made = await api('/api/v1/fleet/invoice-cards', { method: 'POST', body: JSON.stringify({ scope: 'invoice', name: TEMP_CARD }) })
  const mkRows = Array.isArray(made?.body?.data) ? made.body.data : []
  const mkCard = mkRows.find((x) => String(x.name || '') === TEMP_CARD)
  if (mkCard?.id) created.cards.push(String(mkCard.id))
  ok('A0 临时卡片创建成功（前置）', !!mkCard?.id, JSON.stringify({ status: made?.status, id: mkCard?.id }))

  await reload()
  const opsOk = await revealCardOps(TEMP_CARD)
  ok('A1 悬停 3s 后删除操作组浮现（前置）', opsOk === true, String(opsOk))

  // 真实鼠标点删除图标
  const delPos = await p.evaluate((t) => {
    const card = Array.from(document.querySelectorAll('.dash-kpi-card')).find((x) => (x.innerText || '').includes(t))
    const btn = card?.querySelector('[data-card-delete]')
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, TEMP_CARD)
  if (delPos) await p.mouse.click(delPos.x, delPos.y)
  await sleep(600)
  const dlg1 = await p.evaluate(() => {
    const el = document.querySelector('[data-card-delete-dialog]')
    if (!el) return null
    // `data-card-delete-dialog` 落在 TDesign 的 `.t-dialog__ctx` 包裹层上，
    // 关闭状态下它仍在 DOM（0×0）。必须量内部的 `.t-dialog` 盒子。
    const box = el.querySelector('.t-dialog') || el
    const r = box.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return {
      visible: r.width > 100 && r.height > 60 && cs.display !== 'none',
      text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
      hasDanger: !!el.querySelector('.t-button--theme-danger'),
    }
  })
  ok('A2 独立确认弹窗已弹出（含卡片名与连带清除说明）',
    !!dlg1 && dlg1.visible && /该卡片下的分组与字段配置将一并清除/.test(dlg1.text),
    JSON.stringify(dlg1))
  await sleep(1500)
  const dlg2 = await p.evaluate(() => {
    const el = document.querySelector('[data-card-delete-dialog]')
    if (!el) return null
    const box = el.querySelector('.t-dialog') || el
    const r = box.getBoundingClientRect()
    return { visible: r.width > 100 && r.height > 60 }
  })
  ok('A3 等待 1500ms 后弹窗仍稳定可见（不闪退）', !!dlg2 && dlg2.visible === true, JSON.stringify(dlg2))
  await p.screenshot({ path: `${SHOTS}/d109-a2-dialog.png` })

  const delClicked = await p.evaluate(() => {
    const btn = document.querySelector('[data-card-delete-confirm]')
    if (!btn) return false
    btn.click()
    return true
  })
  await sleep(3500)
  const stillThere = await api('/api/v1/fleet/invoice-cards').then((r) =>
    (r?.body?.data || []).some((x) => String(x.id || '') === String(mkCard?.id || '')),
  ).catch(() => true)
  ok('A4 点「删除」后卡片真正删除并持久化', delClicked === true && stillThere === false,
    JSON.stringify({ delClicked, stillThere }))

  // 有数据的卡片 → 409 拦截。
  // 注意：`电费发票` 是「能耗发票」卡下的**分类**，不是卡片；
  // 用卡名匹配会一个都找不到，导致这条断言变成「什么都没点」的假绿。
  await revealCardOps('能耗发票')
  const delPos2 = await p.evaluate((t) => {
    const card = Array.from(document.querySelectorAll('.dash-kpi-card')).find((x) => (x.innerText || '').includes(t))
    const btn = card?.querySelector('[data-card-delete]')
    if (!btn) return null
    const r = btn.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }, '能耗发票')
  if (delPos2) await p.mouse.click(delPos2.x, delPos2.y)
  await sleep(800)
  const guardDlg = await p.evaluate(() => {
    const el = document.querySelector('[data-card-delete-dialog]')
    const box = el?.querySelector('.t-dialog') || el
    const r = box?.getBoundingClientRect()
    return !!r && r.width > 100
  })
  await p.evaluate(() => document.querySelector('[data-card-delete-confirm]')?.click())
  await sleep(3200)
  const guard = await api('/api/v1/fleet/invoice-cards').then((r) =>
    (r?.body?.data || []).some((x) => String(x.name || '') === '能耗发票'),
  ).catch(() => false)
  ok('A5 有数据的卡片被 409 拦截且未被删除',
    !!delPos2 && guardDlg === true && guard === true,
    JSON.stringify({ delPos2: !!delPos2, guardDlg, guard }))

  // =========================================================================
  // B 新建卡片：点外部即收口
  // =========================================================================
  const addStart = await p.evaluate(() => {
    const slot = document.querySelector('[data-card-add-slot]')
    if (!slot) return null
    slot.click()
    return true
  })
  await sleep(900)
  const addOn = await p.evaluate(() => ({
    editing: !!document.querySelector('[data-card-add-input]'),
    expanded: document.querySelector('[data-card-add-slot]')?.getAttribute('data-card-add-expanded'),
  }))
  ok('B1 点「+」进入新建态且输入框已聚焦',
    addStart === true && addOn.editing === true && addOn.expanded === '1',
    JSON.stringify(addOn))

  // **不点输入框**，直接真实鼠标点表格区域
  const outside = await p.evaluate(() => {
    const t = document.querySelector('.doc-table') || document.querySelector('.invoice-list-view')
    if (!t) return null
    const r = t.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + 120) }
  })
  if (outside) await p.mouse.click(outside.x, outside.y)
  await sleep(900)
  const addOff1 = await p.evaluate(() => ({
    editing: !!document.querySelector('[data-card-add-input]'),
    expanded: document.querySelector('[data-card-add-slot]')?.getAttribute('data-card-add-expanded'),
  }))
  ok('B2 未点输入框直接点外部 → 立即收起恢复「+」触发条',
    addOff1.editing === false && addOff1.expanded === '0', JSON.stringify(addOff1))

  // 再展开 → 点输入框但不输入 → 点外部
  await p.evaluate(() => document.querySelector('[data-card-add-slot]')?.click())
  await sleep(800)
  await p.evaluate(() => document.querySelector('[data-card-add-input] input')?.click())
  await sleep(400)
  if (outside) await p.mouse.click(outside.x, outside.y)
  await sleep(900)
  const addOff2 = await p.evaluate(() => ({
    editing: !!document.querySelector('[data-card-add-input]'),
    expanded: document.querySelector('[data-card-add-slot]')?.getAttribute('data-card-add-expanded'),
  }))
  ok('B3 点输入框但不输入再点外部 → 同样收起',
    addOff2.editing === false && addOff2.expanded === '0', JSON.stringify(addOff2))

  // =========================================================================
  // C 三层列对齐（通行费发票：备注 / 项目明细 / 子字段 / 枚举）
  // =========================================================================
  // 先通过 API 放一个临时枚举字段（用完在 finally 删除），避免多跑一轮 UI 配置
  const cats1 = await api('/api/v1/fleet/categories?scope=invoice')
  const toll = (cats1?.body?.data || []).find((x) => String(x.name || '') === '通行费发票')
  if (toll?.id) {
    created.enumCatId = String(toll.id)
    const nextSubs = [...(toll.subs || []), {
      name: ENUM_FIELD, label: '学历', enabled: true, is_default: false,
      data_type: 'enum', width: 0, enum_multiple: false,
      enum_options: [{ label: '小学' }, { label: '大学' }],
    }]
    await api(`/api/v1/fleet/categories/${toll.id}`, { method: 'PUT', body: JSON.stringify({ ...toll, subs: nextSubs }) })
  }
  await reload()
  await clickCard('通行费发票')
  await sleep(2500)
  await openSettings()

  // 展开项目明细
  const expanded = await p.evaluate(() => {
    const btn = document.querySelector('[data-sfcf-expand="items"]')
    if (!btn) return false
    btn.click()
    return true
  })
  await sleep(1200)
  // 展开枚举临时字段
  await p.evaluate((n) => document.querySelector(`[data-sfcf-expand="${n}"]`)?.click(), ENUM_FIELD)
  await sleep(1000)
  // 枚举面板至少有一个选项行
  const hasEnumRow = await p.evaluate(() => !!document.querySelector('[data-ics-enum-row]'))

  const geo = await p.evaluate((enumName) => {
    const L = (el) => Math.round(el.getBoundingClientRect().left)
    const W = (el) => Math.round(el.getBoundingClientRect().width)
    const C = (el) => { const r = el.getBoundingClientRect(); return Math.round(r.left + r.width / 2) }
    const rowOf = (n) => document.querySelector(`[data-sfcf-field="${n}"]`)
    const remark = rowOf('remark')
    const items = rowOf('items')
    const enumRow = rowOf(enumName)
    const sub = document.querySelector('[data-ics-sub-row]')
    const enumOpt = document.querySelector('[data-ics-enum-row]')
    if (!remark || !items) return null
    const drag = remark.querySelector('.sfcf-drag')
    const arrow = items.querySelector('.sfcf-expand')
    const rName = remark.querySelector('.sfcf-name-cell input')
    const iName = items.querySelector('.sfcf-name-cell input')
    const sName = sub?.querySelector('.ics-sub-label input')
    const eName = enumOpt?.querySelector('.ics-enum-label input')
    const rType = remark.querySelector('.sfcf-type')
    const iType = items.querySelector('.sfcf-type')
    const sType = sub?.querySelector('.ics-sub-type')
    return {
      arrowGap: drag && arrow ? Math.abs(C(arrow) - C(drag)) : -1,
      nameL: [L(rName), L(iName), sName ? L(sName) : -1, eName ? L(eName) : -1],
      nameR: [rName.getBoundingClientRect().right, iName.getBoundingClientRect().right,
        sName ? sName.getBoundingClientRect().right : -1, eName ? eName.getBoundingClientRect().right : -1]
        .map((x) => Math.round(x)),
      typeL: [L(rType), L(iType), sType ? L(sType) : -1],
      typeW: [W(rType), W(iType), sType ? W(sType) : -1],
      hasEnumRow: !!eName,
      enumRowInDom: !!enumOpt,
    }
  }, ENUM_FIELD)

  const spread = (arr) => {
    const vals = arr.filter((x) => x >= 0)
    return vals.length ? Math.max(...vals) - Math.min(...vals) : -1
  }
  ok('C1 展开箭头与备注行拖拽手柄同中心线（≤3px）',
    !!geo && geo.arrowGap >= 0 && geo.arrowGap <= 3, JSON.stringify({ arrowGap: geo?.arrowGap }))
  ok('C2 备注 / 项目明细 / 子字段 / 枚举选项 名称框 left 与 right 同轨（≤2px）',
    !!geo && spread(geo.nameL) <= 2 && spread(geo.nameR) <= 2,
    JSON.stringify({ nameL: geo?.nameL, nameR: geo?.nameR }))
  ok('C3 备注 / 项目明细 / 子字段 类型下拉 left 与 width 同轨（≤2px）',
    !!geo && spread(geo.typeL) <= 2 && spread(geo.typeW) <= 2,
    JSON.stringify({ typeL: geo?.typeL, typeW: geo?.typeW }))
  ok('C4 枚举展开面板同样满足名称列对齐', isFinite(spread(geo?.nameL || [])) && hasEnumRow === true,
    JSON.stringify({ hasEnumRow, nameL: geo?.nameL }))
  await p.screenshot({ path: `${SHOTS}/d109-c1-align.png` })
  await closeVisibleDrawers()

  // =========================================================================
  // D 历史记录精简
  // =========================================================================
  await clickCard('历史记录')
  await sleep(3500)
  const hist = await p.evaluate(() => {
    const cells = Array.from(document.querySelectorAll('[data-hist-file]'))
    return {
      cellCount: cells.length,
      iconCount: document.querySelectorAll('[data-hist-file] .hist-file-icon').length,
      firstText: (cells[0]?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      formatCol: !!document.querySelector('[data-hist-format]'),
    }
  })
  ok('D1 文件名单元格无格式徽章（纯文件名，独立格式列保留）',
    hist.cellCount > 0 && hist.iconCount === 0 && hist.formatCol === true, JSON.stringify(hist))

  await openSettings()
  const histCfg = await p.evaluate(() => ({
    modebar: document.querySelectorAll('[data-ics-modebar]').length,
    fieldRowOrAdd: !!document.querySelector('.standard-settings-drawer [data-sfcf-row], .standard-settings-drawer [data-ics-add-field]'),
    extractToggle: document.querySelectorAll('[data-ics-extract-toggle]').length,
    advancedToggle: document.querySelectorAll('[data-ics-advanced-toggle]').length,
  }))
  ok('D2 历史设置不渲染提取规则 / 高级模式开关（字段定义仍在）',
    histCfg.modebar === 0 && histCfg.extractToggle === 0 && histCfg.advancedToggle === 0
      && histCfg.fieldRowOrAdd === true,
    JSON.stringify(histCfg))
  await closeVisibleDrawers()

  // =========================================================================
  // E /invoices 提速
  // =========================================================================
  const timings = []
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now()
    const r = await api('/api/v1/knowledge-bases/3919e8d5-190e-4e1f-adca-77af7f117cfc/invoices?page=1&page_size=20')
    timings.push({ status: r.status, ms: Date.now() - t0, total: r?.body?.total })
  }
  ok('E1 /invoices 默认近一月 200 且 <5s',
    timings.every((x) => x.status === 200 && x.ms < 5000), JSON.stringify(timings))

  ok('Z1 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('Z2 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  try {
    await closeVisibleDrawers()
    await p.keyboard.press('Escape').catch(() => {})
    // 清理临时枚举字段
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
    // 清理临时卡片
    for (const id of created.cards) {
      await api(`/api/v1/fleet/invoice-cards/${id}`, { method: 'DELETE' }).catch(() => {})
    }
    const left = await api('/api/v1/fleet/invoice-cards').then((r) =>
      (r?.body?.data || []).filter((x) => created.cards.includes(String(x.id || ''))).map((x) => x.name),
    ).catch(() => ['check-failed'])
    const subLeft = await api('/api/v1/fleet/categories?scope=invoice').then((r) =>
      (r?.body?.data || []).flatMap((c) => (c.subs || []).filter((s) => String(s?.name || '') === ENUM_FIELD)),
    ).catch(() => ['check-failed'])
    ok('CLEAN 本轮临时数据 0 残留', left.length === 0 && subLeft.length === 0,
      JSON.stringify({ left, subLeft }))
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d109-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
