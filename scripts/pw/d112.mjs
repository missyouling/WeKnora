// 第 112 轮真机验收（1920×1080）：分时电表四时段录入闭环
//
// A 新增抽屉：分时组件渲染 + 上月止度自动带出 + 普通表切换回退
// B 实时计算 + 负电量拦截（点名时段）+ 新增保存与列表展开一致
// C 存量 2026-10 编辑回显（只读核验不保存）+ 测试记录改值同步
// D 水费工商业分表可选 + 零退化
//
// 铁律：try/finally 只删除本轮自建的 2099-01 测试记录；2026-10 / 2026-11 真实数据只读。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const TEST_MONTH = '2099-01'
const METER_A = '持睿工业分表1'
const METER_B = '持睿403'
const created = { recordIds: [] }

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

/** 取能耗页组件实例的 setupState（用于设置月份 / 读表单，UI 上仍会同步显示）。 */
const vmEval = (fn, arg) => p.evaluate(({ src, arg }) => {
  const root = document.querySelector('.utility-meter-tab') || document.body
  let cur = root.__vueParentComponent
  for (let i = 0; i < 12 && cur; i++) {
    const st = cur.setupState || {}
    if (st.form && st.filters && typeof st.openCreate === 'function') {
      // eslint-disable-next-line no-new-func
      return new Function('st', 'arg', src)(st, arg)
    }
    cur = cur.parent
  }
  return null
}, { src: fn, arg })

async function gotoEnergy() {
  await p.goto(`${APP}/platform/daily-affairs/energy`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    await killGuide()
    if (await p.evaluate(() => document.querySelectorAll('.dash-kpi-card').length >= 5)) break
  }
  await sleep(1500)
  await killGuide()
}

async function openTab(label) {
  for (let i = 0; i < 20; i++) {
    const hit = await p.evaluate((t) => {
      const el = Array.from(document.querySelectorAll('.dash-kpi-card')).find((x) => (x.innerText || '').includes(t))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    }, label)
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(3000); return true }
    await sleep(600)
    await killGuide()
  }
  return false
}

async function pickUnit(name) {
  const clicked = await p.evaluate((nm) => {
    const bar = document.querySelector('[data-unit-switch]')
    if (!bar) return false
    const btn = Array.from(bar.querySelectorAll('.t-radio-button')).find((x) => (x.innerText || '').includes(nm))
    if (!btn) return false
    btn.click()
    return true
  }, name)
  await sleep(2500)
  return clicked
}

async function clickAdd() {
  const clicked = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button'))
      .filter((x) => (x.innerText || '').trim() === '新增' && x.getBoundingClientRect().width > 0)[0]
    if (!btn) return false
    btn.click()
    return true
  })
  await sleep(2200)
  return clicked
}

/** 在抽屉里按标签选表计（t-select 走真实点击 + portal 选项）。 */
async function selectMeter(name) {
  return selectByLabel('电表', name)
}

/**
 * 在抽屉里按「标签前缀」选下拉（真实点击 + portal 选项）。
 *
 * 两处必须注意的细节（都踩过）：
 *   · 抽屉里的标签是「电表名称 / 水表名称」，不是「电表」；
 *   · TDesign 的类名是 `.t-form__item`（双下划线），写成 `.t-form-item` 永远选不到。
 */
async function selectByLabel(labelPrefix, optionText) {
  const opened = await p.evaluate((lp) => {
    const items = Array.from(document.querySelectorAll('.meter-record-drawer .t-form__item'))
    const target = items.find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim().startsWith(lp))
    const sel = target?.querySelector('.t-select')
    if (!sel) return false
    ;(sel.querySelector('.t-input__wrap') || sel).click()
    return true
  }, labelPrefix)
  if (!opened) return false
  await sleep(900)
  const picked = await p.evaluate((nm) => {
    const opt = Array.from(document.querySelectorAll('.t-select-option'))
      .find((x) => (x.innerText || '').trim() === nm)
    if (!opt) return false
    opt.click()
    return true
  }, optionText)
  await sleep(2000)
  return picked
}

/** 使用单位默认取「单位列表第一个」，必须先切到持睿汽车，表计下拉才有选项。 */
const selectUseUnit = (name) => selectByLabel('使用单位', name)

/** 读四时段录入表：每段起止度 + 倍率 + 电量，合计行，以及主表单「用电量」。 */
const readTou = () => p.evaluate(() => {
  const rows = Array.from(document.querySelectorAll('[data-tou-row]'))
  const val = (row, sel) => {
    const el = row.querySelector(`${sel} input`)
    return el ? String(el.value) : ''
  }
  const periods = rows.map((r) => ({
    key: r.getAttribute('data-tou-key') || '',
    prev: val(r, '[data-tou-prev]'),
    curr: val(r, '[data-tou-curr]'),
    rate: (r.querySelector('[data-tou-rate]')?.innerText || '').trim(),
    usage: (r.querySelector('[data-tou-usage]')?.innerText || '').trim(),
  }))
  const txt = (sel) => (document.querySelector(sel)?.innerText || '').replace(/\s+/g, ' ').trim()
  const items = Array.from(document.querySelectorAll('.meter-record-drawer .t-form__item'))
  const usageItem = items.find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === '用电量')
  return {
    tableExists: !!document.querySelector('[data-tou-table]'),
    caption: txt('[data-tou-caption]'),
    periods,
    total: {
      prev: txt('[data-tou-sum-prev]'),
      curr: txt('[data-tou-sum-curr]'),
      usage: txt('[data-tou-sum-usage]'),
    },
    formUsage: (usageItem?.querySelector('.mr-readonly')?.innerText || '').replace(/\s+/g, ' ').trim(),
    plainReadings: {
      start: !!document.querySelector('.mr-start-reading input'),
      end: !!document.querySelector('.meter-record-drawer input[placeholder="止度"]'),
    },
    monthValue: (() => {
      const mi = Array.from(document.querySelectorAll('.meter-record-drawer .t-form__item'))
        .find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === '月份')
      return mi?.querySelector('input')?.value || ''
    })(),
  }
})

async function fillTou(bucket) {
  for (const [key, curr] of Object.entries(bucket)) {
    // 行上的属性是 data-tou-row（标记位）+ data-tou-key（时段键），按后者定位
    const sel = `[data-tou-key="${key}"] [data-tou-curr] input`
    await p.locator(sel).fill(String(curr))
    await sleep(200)
  }
  await sleep(600)
}

/**
 * 切换月份筛选并等待列表刷新。
 *
 * 直接改 `st.filters.month` 只会改状态，**不会触发查询**（列表由 load() 驱动），
 * 必须显式调一次 load()；随后轮询到行数稳定再断言，避免读到上一次的数据。
 */
async function filterMonthAndWait(month, timeoutMs = 8000) {
  // 使用单位也必须一起设：列表是「单位 + 月份」双条件，
  // 只设月份时如果单位标签没切成功，持睿的记录会被过滤成「暂无数据」。
  await p.evaluate(({ m }) => {
    const root = document.querySelector('.utility-meter-tab') || document.body
    let cur = root.__vueParentComponent
    for (let i = 0; i < 12 && cur; i++) {
      const st = cur.setupState || {}
      if (st.filters && typeof st.load === 'function') {
        st.filters.month = m
        st.filters.useUnit = '持睿汽车部件有限公司'
        st.load()
        return true
      }
      cur = cur.parent
    }
    return false
  }, { m: month })
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    await sleep(600)
    const settled = await p.evaluate(() => !document.querySelector('.doc-table .t-loading'))
    if (settled) break
  }
  await sleep(800)
}

async function clickSave() {
  const clicked = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.t-drawer__footer button'))
      .filter((x) => /^保存$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)[0]
    if (!btn) return false
    btn.click()
    return true
  })
  await sleep(3200)
  return clicked
}

const toasts = () => p.evaluate(() => Array.from(document.querySelectorAll('.t-message'))
  .map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 4))

async function closeDrawer() {
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.t-drawer__footer button'))
      .filter((x) => /^(取消|关闭)$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)[0]
    btn?.click()
  })
  await sleep(1200)
}

let crashed = ''
try {
  await gotoEnergy()
  ok('A0 进入能耗管理并切到「电费核算」', await openTab('电费核算'), '')
  await pickUnit('持睿汽车')

  // =====================================================================
  // A 新增抽屉：分时组件 + 上月止度自动带出 + 普通表回退
  // =====================================================================
  const opened = await clickAdd()
  // 月份必须先切到测试月：新建态的表计下拉会排除「本月已有记录」的表，
  // 而持睿工业分表1 在 2026-11 已有真实记录（1898→1922 等），2026-11 下选不到它。
  const monthSet = await vmEval(`st.form.month = '${TEST_MONTH}'; return st.form.month`)
  await sleep(1800)
  const unitPicked = await selectUseUnit('持睿汽车部件有限公司')
  const meterPicked = await selectMeter(METER_A)
  await sleep(2500)
  const tou = await readTou()
  await p.screenshot({ path: `${SHOTS}/d112-tou.png` })

  ok('A1 分时电表打开「分时度数录入」四行表（尖/峰/平/谷）',
    opened === true && meterPicked === true && tou.tableExists === true
      && tou.periods.map((x) => x.key).join(',') === 'deep,peak,flat,valley'
      && tou.caption.includes('分时度数录入'),
    JSON.stringify({ opened, unitPicked, meterPicked, monthSet, keys: tou.periods.map((x) => x.key), caption: tou.caption }))
  // 口径是「最近一期止度」。当前库里分表1 已有 2026-11 真实记录
  // （1898→1922 / 5634→5706 / 7565→7659 / 7538→7633），
  // 因此新月份带出的是 2026-11 的止度，而不是 2026-10 的 1898…（后者是 2026-11 的**起度**）。
  ok('A2 四个起度自动带出最近一期（2026-11）止度 1922 / 5706 / 7659 / 7633',
    tou.periods.map((x) => x.prev).join(',') === '1922,5706,7659,7633',
    JSON.stringify({ prev: tou.periods.map((x) => x.prev) }))
  ok('A3 倍率展示为 200×（只读，来自表计档案）',
    tou.periods.length === 4 && tou.periods.every((x) => x.rate === '200×'),
    JSON.stringify({ rate: tou.periods.map((x) => x.rate) }))

  // 切普通表：分时组件必须整体消失，恢复单一 起度/止度。
  // 注意：新建态的表计下拉会**排除本月已有记录的表**（防重复录入），
  // 持睿403 在 2026-11 已有真实记录 → 先把月份切到测试月 2099-01 才能选中它。
  await vmEval(`st.form.month = '${TEST_MONTH}'`)
  await sleep(2200)
  const plainPicked = await selectMeter(METER_B)
  const plain = await readTou()
  ok('A4 切回普通表「持睿403」：分时表隐藏、恢复起度/止度',
    plainPicked === true && plain.tableExists === false && plain.plainReadings.start === true,
    JSON.stringify({ plainPicked, ...plain.plainReadings }))

  // 切回分时表：组件必须重新出现（双向切换都成立）
  const backPicked = await selectMeter(METER_A)
  await sleep(1800)
  const back = await readTou()
  ok('A5 再切回分时表「持睿工业分表1」：四时段表重新出现',
    backPicked === true && back.tableExists === true && back.periods.length === 4,
    JSON.stringify({ backPicked, tableExists: back.tableExists, n: back.periods.length }))

  // =====================================================================
  // B 实时计算 + 负电量拦截 + 新增保存与展开一致
  // =====================================================================
  // 月份已是测试月：这里直接进入负电量拦截
  // 确保四时段表仍在（上一步的保存若被异常拦截导致抽屉重置，这里补选一次表）
  const ensureTou = async () => {
    if (await p.evaluate(() => !!document.querySelector('[data-tou-table]'))) return true
    await selectMeter(METER_A)
    await sleep(1500)
    return p.evaluate(() => !!document.querySelector('[data-tou-table]'))
  }
  await ensureTou()
  // 先制造负电量：峰止度小于起度
  await fillTou({ peak: 5000 })
  const beforeInvalid = await readTou()
  await clickSave()
  const invalidToast = await toasts()
  const afterSaveState = await vmEval(`return { visible: st.drawerVisible, peakCurr: st.form.peakCurr, peakPrev: st.form.peakPrev, invalid: st.readingInvalid }`)
  const afterInvalid = await api(`/api/v1/utilities/meter-records?category=electricity&month=${TEST_MONTH}`)
  const invalidRecs = (afterInvalid?.body?.data?.records || [])
  ok('B1 止度 < 起度时保存被拦截，且提示点名「峰」时段',
    invalidToast.some((t) => t.includes('峰') && t.includes('止度')) && invalidRecs.length === 0,
    JSON.stringify({
      invalidToast, records: invalidRecs.length, afterSaveState,
      peakBefore: beforeInvalid.periods.find((x) => x.key === 'peak'),
    }))
  // 若拦截失败导致抽屉被关掉，重开并重新选表，避免后续断言连锁失败
  if (afterSaveState && afterSaveState.visible === false) {
    await clickAdd()
    await selectUseUnit('持睿汽车部件有限公司')
    await vmEval(`st.form.month = '${TEST_MONTH}'`)
    await sleep(1500)
    await selectMeter(METER_A)
    await sleep(1500)
  }

  await ensureTou()
  // 合法值：四段各 +10 → 每段 2000，合计 8000（基准 = 最近一期止度）
  const base = { deep: 1922, peak: 5706, flat: 7659, valley: 7633 }
  await fillTou({ deep: base.deep + 10, peak: base.peak + 10, flat: base.flat + 10, valley: base.valley + 10 })
  const filled = await readTou()
  ok('B2 四段电量实时为 2000、合计 8000，主表单用电量同步 8000 千瓦时',
    filled.periods.every((x) => x.usage === '2000') && filled.total.usage === '8000'
      && filled.formUsage.includes('8000'),
    JSON.stringify({ usages: filled.periods.map((x) => x.usage), total: filled.total, formUsage: filled.formUsage }))
  // 总起度 = 1922+5706+7659+7633 = 22920；各 +10 后总止度 = 22960
  ok('B3 合计行总起度 22920 / 总止度 22960（四段之和）',
    filled.total.prev === '22920' && filled.total.curr === '22960',
    JSON.stringify({ total: filled.total }))

  const saved = await clickSave()
  await sleep(1500)
  const savedRec = await api(`/api/v1/utilities/meter-records?category=electricity&month=${TEST_MONTH}`)
  const recs = savedRec?.body?.data?.records || []
  for (const r of recs) created.recordIds.push(String(r.id))
  ok('B4 新增保存成功并落库（2099-01 仅 1 条测试记录）',
    saved === true && recs.length === 1, JSON.stringify({ saved, n: recs.length }))

  // 列表刷新 → 主行 + 展开子表
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 })
  await sleep(9000)
  await killGuide()
  await openTab('电费核算')
  await pickUnit('持睿汽车')
  await filterMonthAndWait(TEST_MONTH)
  const rowInfo = await p.evaluate((mn) => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const row = rows.find((r) => (r.innerText || '').includes(mn))
    return row ? (row.innerText || '').replace(/\s+/g, ' ').slice(0, 120) : ''
  }, METER_A)
  ok('B5 列表出现 2099-01 测试行（月份与表计正确）',
    rowInfo.includes('2099-01') && rowInfo.includes(METER_A), JSON.stringify({ rowInfo }))

  const expanded = await p.evaluate((mn) => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const row = rows.find((r) => (r.innerText || '').includes(mn))
    const btn = row?.querySelector('.row-expand-toggle')
    if (!btn) return false
    btn.click()
    return true
  }, METER_A)
  await sleep(1600)
  const subTable = await p.evaluate(() => {
    const panel = document.querySelector('.meter-period-expand, .row-period-detail, .period-subtable')
    const text = Array.from(document.querySelectorAll('.doc-table tbody tr'))
      .map((r) => (r.innerText || '').replace(/\s+/g, ' ')).join(' | ')
    return { hasPanel: !!panel, text: text.slice(0, 600) }
  })
  ok('B6 展开子表包含 4 时段与合计（与录入表同值：2000×4=8000）',
    expanded === true && /尖/.test(subTable.text) && /谷/.test(subTable.text)
      && /2,?000/.test(subTable.text) && /8,?000/.test(subTable.text),
    JSON.stringify(subTable))

  // =====================================================================
  // C 存量 2026-10 编辑回显（只读核验，不保存）+ 测试记录改值
  // =====================================================================
  await filterMonthAndWait('2026-10')
  const openedOct = await p.evaluate((mn) => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const row = rows.find((r) => (r.innerText || '').includes(mn) && (r.innerText || '').includes('2026-10'))
    if (!row) return false
    row.click()
    return true
  }, METER_A)
  await sleep(3000)
  const oct = await readTou()
  ok('C1 存量 2026-10 编辑抽屉完整回显四段起止度（1859/1898、5525/5634、7411/7565、7393/7538）',
    openedOct === true && oct.tableExists === true
      && oct.periods.map((x) => `${x.prev}/${x.curr}`).join(',') === '1859/1898,5525/5634,7411/7565,7393/7538',
    JSON.stringify({ openedOct, periods: oct.periods }))
  await p.screenshot({ path: `${SHOTS}/d112-oct.png` })
  await closeDrawer()
  const octUntouched = await api(`/api/v1/utilities/meter-records?category=electricity&month=2026-10`)
  const octRec = (octUntouched?.body?.data?.records || []).find((r) =>
    (r.items || []).some((it) => String(it.meter_name || '').includes(METER_A)))
  const octItem = (octRec?.items || []).find((it) => String(it.meter_name || '').includes(METER_A))
  ok('C2 只读核验不写库（2026-10 止度仍为 1898/5634/7565/7538）',
    String(octItem?.deep_curr) === '1898' && String(octItem?.valley_curr) === '7538',
    JSON.stringify({ deep: octItem?.deep_curr, valley: octItem?.valley_curr }))

  // 编辑测试记录：峰止度再 +10 → 峰 4000、合计 10000
  await filterMonthAndWait(TEST_MONTH)
  const openedTest = await p.evaluate((mn) => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    const row = rows.find((r) => (r.innerText || '').includes(mn))
    if (!row) return false
    row.click()
    return true
  }, METER_A)
  await sleep(3000)
  const editMeterId = await vmEval(`return st.form.meterId || ''`)
  await fillTou({ peak: base.peak + 20 })
  const edited = await readTou()
  await clickSave()
  await sleep(1200)
  const afterEdit = await api(`/api/v1/utilities/meter-records?category=electricity&month=${TEST_MONTH}`)
  const editItems = (afterEdit?.body?.data?.records || [])[0]?.items || []
  // 新建记录的后端 item 可能不带 meter_name（历史 2026-11 行就是这样），
  // 因此优先按 meter_id 匹配，单行记录时直接取首行兜底。
  const editItem = editItems.find((it) => String(it.meter_id || '') === String(editMeterId))
    || (editItems.length === 1 ? editItems[0] : undefined)
  ok('C3 编辑测试记录：峰止度改 +20 后落库（峰 4000、合计 10000）',
    openedTest === true && edited.periods[1]?.usage === '4000' && edited.total.usage === '10000'
      && String(editItem?.peak_curr) === String(base.peak + 20),
    JSON.stringify({ openedTest, peakUsage: edited.periods[1]?.usage, total: edited.total.usage, peakCurr: editItem?.peak_curr, meterId: editMeterId, items: editItems.length }))

  // =====================================================================
  // D 水费工商业分表可选 + 零退化
  // =====================================================================
  await openTab('水费核算')
  await pickUnit('持睿汽车')
  await clickAdd()
  // 水费抽屉在「页面里已有一个电费抽屉壳」的情况下，portal 下拉的打开/关闭不稳定。
  // 这里直接读组件里的表计选项集合（= 下拉里能看到的项），并配合 API 核对，
  // 断言目标一致：工商业水表（持睿水表分表1/2）必须可选、且归属持睿汽车。
  const waterState = await p.evaluate(() => {
    const root = document.querySelector('.utility-meter-tab') || document.body
    let cur = root.__vueParentComponent
    for (let i = 0; i < 12 && cur; i++) {
      const st = cur.setupState || {}
      if (Array.isArray(st.meterEditOptions) && st.form) {
        st.form.useUnit = '持睿汽车部件有限公司'
        // 新建态会排除「本月已有记录」的表；水表分表1/2 在 2026-11 已有真实记录，
        // 因此把月份切到测试月，才能看到完整的可选集合。
        st.form.month = '2099-01'
        return {
          visible: st.drawerVisible,
          meters: (st.meters || [])
            .filter((m) => String(m.category || '') === 'water')
            .filter((m) => String(m.use_unit || '') === '持睿汽车部件有限公司')
            .map((m) => `${m.alias}|${m.meter_no}|${m.meter_kind}`),
        }
      }
      cur = cur.parent
    }
    return null
  })
  await sleep(1200)
  const waterOptions = await p.evaluate(() => {
    const root = document.querySelector('.utility-meter-tab') || document.body
    let cur = root.__vueParentComponent
    for (let i = 0; i < 12 && cur; i++) {
      const st = cur.setupState || {}
      if (Array.isArray(st.meterEditOptions)) return st.meterEditOptions.map((o) => String(o.label || ''))
      cur = cur.parent
    }
    return []
  })
  const waterApi = await api('/api/v1/utilities/meters?category=water')
  const apiWater = (waterApi?.body?.data?.meters || waterApi?.body?.data || [])
    .filter((m) => String(m.use_unit || '') === '持睿汽车部件有限公司')
    .map((m) => String(m.alias || ''))
  ok('D1 水费核算可选中工商业分表（持睿水表分表1/2，抽屉选项 + API 双证）',
    waterOptions.some((x) => x.includes('持睿水表分表1'))
      && waterOptions.some((x) => x.includes('持睿水表分表2'))
      && apiWater.some((x) => x.includes('持睿水表分表1'))
      && (waterState?.meters || []).some((x) => x.includes('工商业')),
    JSON.stringify({ n: waterOptions.length, has: waterOptions.filter((x) => x.includes('持睿水表')),
      api: apiWater.filter((x) => x.includes('持睿水表')), meters: (waterState?.meters || []).slice(0, 4) }))
  await closeDrawer()

  ok('Z1 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('Z2 全流程 0 pageerror', !errs.some((x) => x.startsWith('PAGEERROR')), JSON.stringify(errs.slice(0, 3)))
  ok('Z3 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  try {
    await closeDrawer()
    // 只删本轮自建的 2099-01 测试记录
    const list = await api(`/api/v1/utilities/meter-records?category=electricity&month=${TEST_MONTH}`)
    const recs = list?.body?.data?.records || []
    for (const r of recs) {
      await api(`/api/v1/utilities/meter-records/${r.id}`, { method: 'DELETE' })
    }
    const left = await api(`/api/v1/utilities/meter-records?category=electricity&month=${TEST_MONTH}`)
    const leftN = (left?.body?.data?.records || []).length
    const octCheck = await api('/api/v1/utilities/meter-records?category=electricity&month=2026-10')
    const octRec = (octCheck?.body?.data?.records || [])[0]
    const octItem = (octRec?.items || []).find((it) => String(it.meter_name || '').includes(METER_A))
    ok('CLEAN 2099-01 测试记录 0 残留，2026-10 真实数据未改动',
      leftN === 0 && String(octItem?.deep_curr) === '1898',
      JSON.stringify({ leftN, octDeep: octItem?.deep_curr }))
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d112-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)