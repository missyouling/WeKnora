// 第 110 轮真机验收
//
// A 窄屏「+」添加卡：1024×768 / 1280×800 悬停静止 1500ms，展开态不震荡（切换 ≤1 次）
// B 明细 / 枚举面板：与主行合并为一张卡（共边、同宽、无横向溢出）、子行网格无空白
// C 单选 / 多选分段控件：四边 100% 完整，0px 裁切
// D 面板交互零退化：新增 / 改名 / 切换单多选 / 删除全部正常
//
// 铁律：try/finally 只清理本轮自建临时数据（临时枚举字段 + 为制造溢出而建的临时卡）。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
const CARD = '通行费发票'
const ENUM_FIELD = `enum_110_${RUN}`
const TEMP_CARD = `溢出卡${RUN}`
const created = { cards: [], enumCatId: '' }

const checks = []
const ok = (n, pass, d = '') => checks.push({ n, pass, d })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const b = await chromium.launch({ args: ['--no-sandbox'] })
const c = await b.newContext({
  viewport: { width: 1024, height: 768 },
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
    const n = await p.evaluate(() => document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]').length)
    if (n > 0) break
  }
  await sleep(1400)
}

async function closeVisibleDrawers() {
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
  // A 窄屏「+」添加卡：展开态必须稳定（切换 ≤1 次）
  // =======================================================================
  const sampleAdd = async (w, h) => {
    await p.setViewportSize({ width: w, height: h })
    await sleep(1500)
    await reload()
    await waitCards()

    // 确保卡片栏横向溢出（否则「+」不会随滚动位移，测不到震荡）
    let overflow = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-group')
      return el ? el.scrollWidth - el.clientWidth : 0
    })
    if (overflow <= 40) {
      const mk = await api('/api/v1/fleet/invoice-cards', {
        method: 'POST', body: JSON.stringify({ scope: 'invoice', name: TEMP_CARD }),
      })
      const id = (mk?.body?.data || []).find((x) => String(x.name || '') === TEMP_CARD)?.id
      if (id) created.cards.push(String(id))
      await reload()
      await waitCards()
      overflow = await p.evaluate(() => {
        const el = document.querySelector('.dash-kpi-group')
        return el ? el.scrollWidth - el.clientWidth : 0
      })
    }

    // 滚到最右（真实用户先滚再悬停）
    await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-group')
      if (el) el.scrollLeft = el.scrollWidth
    })
    await sleep(600)

    const box = await p.evaluate(() => {
      const slot = document.querySelector('[data-card-add-slot]')
      const grp = document.querySelector('.dash-kpi-group')
      if (!slot || !grp) return null
      const r = slot.getBoundingClientRect(); const g = grp.getBoundingClientRect()
      return {
        x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
        width: Math.round(r.width), right: Math.round(r.right),
        grpRight: Math.round(g.right), grpLeft: Math.round(g.left),
        inViewport: r.x > 0 && r.right < window.innerWidth + 1,
      }
    })
    if (!box) return { ok: false, why: 'no-slot', w, h }

    await p.mouse.move(box.x, box.y, { steps: 10 })
    const seq = []
    const widths = []
    for (let i = 0; i < 16; i++) {
      const s = await p.evaluate(() => {
        const slot = document.querySelector('[data-card-add-slot]')
        return {
          flag: String(slot?.getAttribute('data-card-add-expanded') || '?'),
          w: Math.round(slot?.getBoundingClientRect().width || 0),
          right: Math.round(slot?.getBoundingClientRect().right || 0),
          grpRight: Math.round(document.querySelector('.dash-kpi-group')?.getBoundingClientRect().right || 0),
        }
      })
      seq.push(s.flag)
      widths.push(s.w)
      await sleep(100)
    }
    let transitions = 0
    for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) transitions++
    const last = await p.evaluate(() => {
      const slot = document.querySelector('[data-card-add-slot]')
      const r = slot.getBoundingClientRect()
      const g = document.querySelector('.dash-kpi-group').getBoundingClientRect()
      return {
        flag: String(slot.getAttribute('data-card-add-expanded') || '?'),
        w: Math.round(r.width), right: Math.round(r.right), grpRight: Math.round(g.right),
      }
    })
    await p.screenshot({ path: `${SHOTS}/d110-add-${w}.png` })

    // 移开鼠标 → 应平滑收起
    await p.mouse.move(40, 40, { steps: 8 })
    await sleep(900)
    const after = await p.evaluate(() => {
      const slot = document.querySelector('[data-card-add-slot]')
      return {
        flag: String(slot?.getAttribute('data-card-add-expanded') || '?'),
        w: Math.round(slot?.getBoundingClientRect().width || 0),
      }
    })
    return { ok: true, w, h, overflow: Math.round(overflow), box, seq, widths, transitions, last, after }
  }

  const small = await sampleAdd(1024, 768)
  ok('A1 1024×768 卡片栏横向溢出（前置：非溢出态测不到位移震荡）',
    small.ok === true && small.overflow > 40, JSON.stringify({ overflow: small.overflow }))
  ok('A2 1024×768 悬停 1500ms 展开态稳定（切换 ≤1 次，绝不 1→0→1）',
    small.ok === true && small.transitions <= 1 && small.last.flag === '1',
    JSON.stringify({ transitions: small.transitions, seq: small.seq, widths: small.widths }))
  ok('A3 1024×768 展开宽度完整且右缘不越过容器（≤2px）',
    small.ok === true && small.last.w >= 210 && small.last.right <= small.last.grpRight + 2,
    JSON.stringify({ last: small.last, box: small.box }))
  ok('A4 1024×768 移开鼠标后平滑收起（回到 36px 触发条）',
    small.ok === true && small.after.flag === '0' && small.after.w <= 40,
    JSON.stringify({ after: small.after }))

  const mid = await sampleAdd(1280, 800)
  ok('A5 1280×800 悬停 1500ms 展开态稳定（切换 ≤1 次）',
    mid.ok === true && mid.transitions <= 1 && mid.last.flag === '1',
    JSON.stringify({ transitions: mid.transitions, seq: mid.seq }))
  ok('A6 1280×800 展开宽度完整且右缘不越过容器（≤2px）',
    mid.ok === true && mid.last.w >= 210 && mid.last.right <= mid.last.grpRight + 2,
    JSON.stringify({ last: mid.last }))

  // =======================================================================
  // B/C/D 宽屏：一体化面板 + 分段控件 + 交互
  // =======================================================================
  await p.setViewportSize({ width: 1920, height: 1080 })
  await sleep(1200)

  // 临时枚举字段（用完删除）
  const cats = await api('/api/v1/fleet/categories?scope=invoice')
  const cat = (cats?.body?.data || []).find((x) => String(x.name || '') === CARD)
  if (cat?.id) {
    created.enumCatId = String(cat.id)
    await api(`/api/v1/fleet/categories/${cat.id}`, {
      method: 'PUT',
      body: JSON.stringify({
        ...cat,
        subs: [...(cat.subs || []), {
          name: ENUM_FIELD, label: '测枚举', enabled: true, is_default: false,
          data_type: 'enum', width: 0, enum_multiple: false,
          enum_options: [{ label: '甲' }, { label: '乙' }],
        }],
      }),
    })
  }
  await reload()
  await waitCards()
  await clickCard(CARD)
  await openSettings()

  // 展开「项目明细」
  const itemsName = await p.evaluate(() => {
    const row = Array.from(document.querySelectorAll('[data-sfcf-row]'))
      .find((x) => (x.querySelector('.sfcf-name-cell input')?.value || '').includes('项目明细'))
    return row?.getAttribute('data-sfcf-field') || ''
  })
  if (itemsName) {
    await p.locator(`[data-sfcf-field="${itemsName}"] [data-sfcf-expand]`).click().catch(() => {})
    await sleep(1100)
  }
  await p.evaluate((n) => document.querySelector(`[data-sfcf-expand="${n}"]`)?.click(), ENUM_FIELD)
  await sleep(1100)

  const geo = await p.evaluate((enumName) => {
    const R = (el) => el.getBoundingClientRect()
    const rowOf = (n) => document.querySelector(`[data-sfcf-field="${n}"]`)
    const items = rowOf('items')
    const enumer = rowOf(enumName)
    const subPanel = document.querySelector('[data-ics-sub-panel]')
    const enumPanel = document.querySelector('[data-ics-enum-panel]')
    const list = document.querySelector('.sfcf-list')
    const pick = (panel, row) => {
      if (!panel || !row) return null
      const pR = R(panel); const rR = R(row)
      const inner = Array.from(panel.querySelectorAll('[data-ics-sub-row], [data-ics-enum-row]'))
      const overflowX = inner.some((r) => R(r).right > pR.right + 1)
      const clipped = inner.some((r) => {
        const kids = Array.from(r.querySelectorAll('input, .t-select, .t-switch, button'))
        return kids.some((k) => R(k).right > pR.right + 1)
      })
      return {
        rowL: Math.round(rR.left), rowR: Math.round(rR.right), rowB: Math.round(rR.bottom),
        panelL: Math.round(pR.left), panelR: Math.round(pR.right), panelT: Math.round(pR.top),
        sameWidth: Math.abs(pR.width - rR.width) <= 1,
        sameLeft: Math.abs(pR.left - rR.left) <= 1,
        sameRight: Math.abs(pR.right - rR.right) <= 1,
        seam: Math.round(pR.top - rR.bottom),
        listL: Math.round(R(list).left), listR: Math.round(R(list).right),
        sw: panel.scrollWidth, cw: panel.clientWidth,
        overflowX, clipped,
        rowRadius: getComputedStyle(row).borderRadius,
        rowShadow: getComputedStyle(row).boxShadow,
      }
    }
    // 分段控件四边完整性
    const mode = document.querySelector('.ics-enum-mode')
    const grp = mode?.querySelector('.t-radio-group')
    let radio = null
    if (mode && grp) {
      const mR = R(mode); const gR = R(grp)
      radio = {
        container: { l: Math.round(mR.left), r: Math.round(mR.right), t: Math.round(mR.top), b: Math.round(mR.bottom) },
        group: { l: Math.round(gR.left), r: Math.round(gR.right), t: Math.round(gR.top), b: Math.round(gR.bottom), w: Math.round(gR.width), h: Math.round(gR.height) },
        scroll: { sw: grp.scrollWidth, cw: grp.clientWidth, sh: grp.scrollHeight, ch: grp.clientHeight },
        groupInContainer: gR.left >= mR.left - 0.5 && gR.right <= mR.right + 0.5
          && gR.top >= mR.top - 0.5 && gR.bottom <= mR.bottom + 0.5,
        buttons: Array.from(grp.querySelectorAll('.t-radio-button')).map((x) => {
          const r = R(x)
          return {
            t: (x.innerText || '').trim(),
            inGroup: r.left >= gR.left - 0.5 && r.right <= gR.right + 0.5
              && r.top >= gR.top - 0.5 && r.bottom <= gR.bottom + 0.5,
            h: Math.round(r.height), w: Math.round(r.width),
          }
        }),
      }
    }
    return {
      sub: pick(subPanel, items),
      enumer: pick(enumPanel, enumer),
      radio,
      enumRowCols: (() => {
        const r = document.querySelector('[data-ics-enum-row]')
        if (!r) return null
        return ['.ics-enum-drag', '.ics-enum-label', '.ics-enum-swcell', '.ics-enum-del']
          .map((s) => { const el = r.querySelector(s); return el ? Math.round(R(el).left) : -1 })
      })(),
      subRowCols: (() => {
        const r = document.querySelector('[data-ics-sub-row]')
        if (!r) return null
        return ['.ics-sub-drag', '.ics-sub-label', '.ics-sub-type', '.ics-sub-swcell', '.ics-sub-del']
          .map((s) => { const el = r.querySelector(s); return el ? Math.round(R(el).left) : -1 })
      })(),
    }
  }, ENUM_FIELD)

  const asc = (arr) => !!arr && arr.every((v, i) => (i === 0 || v > arr[i - 1]))

  ok('B1 明细面板与主行同宽共边（left/right ≤1px、接缝 0px、无横向溢出）',
    !!geo.sub && geo.sub.sameWidth && geo.sub.sameLeft && geo.sub.sameRight
      && Math.abs(geo.sub.seam) <= 1 && geo.sub.sw <= geo.sub.cw + 1 && geo.sub.overflowX === false,
    JSON.stringify({ sub: geo.sub }))
  ok('B2 明细面板未溢出字段列表容器（不靠负边距外扩）',
    !!geo.sub && geo.sub.panelL >= geo.sub.listL - 1 && geo.sub.panelR <= geo.sub.listR + 1,
    JSON.stringify({ panelL: geo.sub?.panelL, panelR: geo.sub?.panelR, listL: geo.sub?.listL, listR: geo.sub?.listR }))
  ok('B3 明细子行控件无横向截断（输入框/下拉/开关/删除均在面板内）',
    !!geo.sub && geo.sub.clipped === false && asc(geo.subRowCols) === true,
    JSON.stringify({ clipped: geo.sub?.clipped, cols: geo.subRowCols }))
  ok('B4 枚举面板与主行同宽共边且无横向溢出',
    !!geo.enumer && geo.enumer.sameWidth && geo.enumer.sameLeft && geo.enumer.sameRight
      && Math.abs(geo.enumer.seam) <= 1 && geo.enumer.sw <= geo.enumer.cw + 1,
    JSON.stringify({ enumer: geo.enumer }))
  ok('B5 枚举选项行 4 列自左向右递增（中间无空白黑洞）',
    asc(geo.enumRowCols) === true,
    JSON.stringify({ cols: geo.enumRowCols }))

  // 收起后应回到普通行外观（无描边环）
  await p.locator(`[data-sfcf-field="${itemsName}"] [data-sfcf-expand]`).click().catch(() => {})
  await sleep(800)
  const collapsed = await p.evaluate((n) => {
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    if (!row) return null
    const cs = getComputedStyle(row)
    return { radius: cs.borderRadius, shadow: cs.boxShadow, panelGone: !document.querySelector('[data-ics-sub-panel]') }
  }, itemsName)
  ok('B6 收起态恢复普通字段行外观（无上三边描边环、面板已卸载）',
    !!collapsed && collapsed.shadow === 'none' && collapsed.panelGone === true,
    JSON.stringify(collapsed))
  // 重新展开，供 C/D 使用
  await p.locator(`[data-sfcf-field="${itemsName}"] [data-sfcf-expand]`).click().catch(() => {})
  await sleep(800)

  // ---- C 分段控件 ----
  ok('C1 单选/多选分段控件四边 100% 完整（子元素全部在容器内、无滚动溢出）',
    !!geo.radio && geo.radio.groupInContainer === true
      && geo.radio.buttons.every((x) => x.inGroup === true)
      && geo.radio.scroll.sw <= geo.radio.scroll.cw && geo.radio.scroll.sh <= geo.radio.scroll.ch,
    JSON.stringify({ radio: geo.radio }))
  ok('C2 分段控件高度落 4px 栅格（28px）且按钮同高',
    !!geo.radio && geo.radio.group.h === 28 && geo.radio.buttons.every((x) => x.h === 28),
    JSON.stringify({ group: geo.radio?.group, buttons: geo.radio?.buttons }))
  await p.screenshot({ path: `${SHOTS}/d110-panel.png` })

  // ---- D 交互零退化 ----
  const before = await p.evaluate(() => document.querySelectorAll('[data-ics-enum-row]').length)
  await p.evaluate(() => document.querySelector('[data-ics-enum-add]')?.click())
  await sleep(600)
  const afterAdd = await p.evaluate(() => document.querySelectorAll('[data-ics-enum-row]').length)
  // 改名
  const renameOk = await (async () => {
    const inp = p.locator('[data-ics-enum-row] .ics-enum-label input').first()
    await inp.fill('甲改')
    await sleep(500)
    return p.evaluate(() => (document.querySelector('[data-ics-enum-row] .ics-enum-label input')?.value || ''))
  })()
  // 切单选
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.ics-enum-mode .t-radio-button'))
      .find((x) => (x.innerText || '').trim() === '单选')
    btn?.click()
  })
  await sleep(500)
  const singleOn = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.ics-enum-mode .t-radio-button'))
      .find((x) => (x.innerText || '').trim() === '单选')
    return !!btn && btn.className.includes('t-is-checked')
  })
  // 删除最后一行
  await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('[data-ics-enum-row]'))
    rows[rows.length - 1]?.querySelector('[data-ics-enum-del]')?.click()
  })
  await sleep(500)
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.t-popup__content button, .compact-confirm button'))
      .find((x) => /^(删除|确定)$/.test((x.innerText || '').trim()))
    btn?.click()
  })
  await sleep(700)
  const afterDel = await p.evaluate(() => document.querySelectorAll('[data-ics-enum-row]').length)

  ok('D1 枚举选项可新增（+1）', afterAdd === before + 1, JSON.stringify({ before, afterAdd }))
  ok('D2 选项可改名', renameOk === '甲改', JSON.stringify({ renameOk }))
  ok('D3 可切换为单选（单选态被选中）', singleOn === true, JSON.stringify({ singleOn }))
  ok('D4 选项可删除（回到新增前数量）', afterDel === before, JSON.stringify({ before, afterDel }))
  await closeVisibleDrawers()

  // ---- Z 零退化 ----
  ok('Z1 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('Z2 全流程 0 pageerror', !errs.some((x) => x.startsWith('PAGEERROR')), JSON.stringify(errs.slice(0, 3)))
  ok('Z3 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  try {
    await closeVisibleDrawers()
    await p.keyboard.press('Escape').catch(() => {})
    if (created.enumCatId) {
      const cats = await api('/api/v1/fleet/categories?scope=invoice')
      const cat = (cats?.body?.data || []).find((x) => String(x.id || '') === created.enumCatId)
      if (cat && (cat.subs || []).some((s) => String(s?.name || '') === ENUM_FIELD)) {
        await api(`/api/v1/fleet/categories/${cat.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            ...cat,
            subs: (cat.subs || []).filter((s) => String(s?.name || '') !== ENUM_FIELD),
          }),
        })
      }
    }
    for (const id of created.cards) {
      await api(`/api/v1/fleet/invoice-cards/${id}`, { method: 'DELETE' }).catch(() => {})
    }
    const leftCards = await api('/api/v1/fleet/invoice-cards').then((r) =>
      (r?.body?.data || []).filter((x) => created.cards.includes(String(x.id || ''))).map((x) => x.name),
    ).catch(() => ['check-failed'])
    const leftSubs = await api('/api/v1/fleet/categories?scope=invoice').then((r) =>
      (r?.body?.data || []).flatMap((cc) => (cc.subs || []).filter((s) => String(s?.name || '') === ENUM_FIELD)),
    ).catch(() => ['check-failed'])
    ok('CLEAN 本轮临时数据 0 残留（用户自建卡片/字段未动）',
      leftCards.length === 0 && leftSubs.length === 0,
      JSON.stringify({ leftCards, leftSubs }))
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d110-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
