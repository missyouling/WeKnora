// 第 117-B12.6 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖：
//   1) 发票管理 → 数据分析 → 2026 年 → 电费发票：双轴「电量与金额」数据来自
//      发票金额 + 同租户市电账单本期电量（2026-03: 682,040.06 / 929,130 kWh / 0.7341；
//      2026-11: 404,511.28 / 577,558 kWh / 0.7004）；
//   2) 全年所有有账单月份满足 |均价 - 金额/用量| < 0.0002 且电量与市电账单一致；
//   3) UI Tooltip 实测 3 月 / 11 月金额、用量、综合均价，且无 NaN/Infinity；
//   4) 0 console.error / 0 pageerror / 0 5xx；
//   5) 截图 1920/1280 电费双轴 3 月 Tooltip 实景。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

// 实库同口径期望（psql 取证：2026 电费发票所属期金额 + 市电账单 bill_period/本期电量）
const EXPECT = {
  '2026-01': { amt: 544400.42, kwh: 727456 },
  '2026-02': { amt: 318679.23, kwh: 367510 },
  '2026-03': { amt: 682040.06, kwh: 929130 },
  '2026-04': { amt: 535739.41, kwh: 737241 },
  '2026-05': { amt: 496365.66, kwh: 666074 },
  '2026-06': { amt: 464662.87, kwh: 645874 },
  '2026-07': { amt: 471420.85, kwh: 655058 },
  '2026-08': { amt: 393459.72, kwh: 555617 },
  '2026-09': { amt: 433433.07, kwh: 596168 },
  '2026-10': { amt: 481647.91, kwh: 623932 },
  '2026-11': { amt: 404511.28, kwh: 577558 },
}

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function apiQuery(granularity, year = 2026) {
  const res = await fetch(`${API_BASE}/api/v1/knowledge-bases/${KB}/invoices/analytics/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      scope_key: 'cat:电费发票', granularity, year, basis: 'total', compare_prev_year: false,
    }),
  })
  const text = await res.text()
  let body = {}
  try { body = JSON.parse(text) } catch {}
  return { status: res.status, body }
}

async function waitFor(page, fn, timeoutMs, step = 1000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await page.evaluate(fn)) return true
    await sleep(step)
  }
  return false
}

async function bootPage(page) {
  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill()
    setInterval(kill, 500)
  })
  return waitFor(page, () => {
    const card = [...document.querySelectorAll('.dash-kpi-card')]
      .find((c) => (c.innerText || '').includes('数据分析'))
    return !!card
  }, 90000)
}

async function openAnalytics(page) {
  const box = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes('数据分析'))
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  const ready = await waitFor(page, () => !!document.querySelector('[data-analytics-workspace]'), 60000)
  await sleep(1500)
  return ready
}

async function pickSelect(page, selectSelector, optionText) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, selectSelector)
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(800)
  const opt = await page.evaluate((text) => {
    const els = [...document.querySelectorAll('.t-select-option')]
    const hit = els.find((e) => (e.innerText || '').trim() === text) ||
      els.find((e) => (e.innerText || '').includes(text))
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, optionText)
  if (!opt) return false
  await page.mouse.click(opt.x, opt.y)
  await sleep(1500)
  return true
}

/** 读 TDesign select 的当前展示值（innerText 常为空，真实值在 input.value）。 */
async function selectText(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return ''
    const inp = el.matches('input') ? el : el.querySelector('input')
    return [el.innerText || '', inp?.value || '', el.getAttribute('title') || ''].join(' ').trim()
  }, sel)
}

async function ensureElectricScope(page) {
  const cur = await selectText(page, '[data-analytics-scope-select]')
  if (!cur.includes('电费发票')) {
    const picked = await pickSelect(page, '[data-analytics-scope-select]', '电费发票')
    if (!picked) return false
  }
  // 能耗卡片视图本身也有双轴图（旧口径明细量）；必须等到电费视角新数据
  // （2026-03 折线 = 929,130 kWh）真正到达，不能只看图表节点存在。
  await sleep(1200)
  return waitFor(page, () => {
    const el = document.querySelector('[data-dual-axis-chart]')
    const inst = el && el.__daChart
    if (!inst || inst.isDisposed()) return false
    const opt = inst.getOption()
    const raw = (opt.series && opt.series[1] && opt.series[1].data) || []
    const v = Number(raw[2] && typeof raw[2] === 'object' ? raw[2].value : raw[2]) || 0
    return Math.abs(v - 929130) < 1
  }, 60000)
}

async function ensureYear2026(page) {
  const cur = await selectText(page, '[data-analytics-year]')
  if (cur.includes('2026')) return true
  await pickSelect(page, '[data-analytics-year]', '2026')
  await sleep(1200)
  return (await selectText(page, '[data-analytics-year]')).includes('2026')
}

async function hoverChartIndex(page, chartSelector, idx) {
  const pt = await page.evaluate(({ sel, idx }) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const inst = el.__daChart
    const r = el.getBoundingClientRect()
    let x = r.left + r.width * (idx + 0.5) / 12
    let y = r.top + r.height * 0.55
    if (inst && !inst.isDisposed()) {
      const opt = inst.getOption()
      const raw = (opt.series && opt.series[0] && opt.series[0].data) || []
      const val = Number(raw[idx] && typeof raw[idx] === 'object' ? raw[idx].value : raw[idx]) || 1
      const p = inst.convertToPixel({ seriesIndex: 0 }, [idx, val])
      if (Array.isArray(p) && Number.isFinite(p[0])) {
        x = r.left + p[0]
        y = r.top + Math.max(12, Math.min(r.height - 12, p[1]))
      }
    }
    return { x: Math.round(x), y: Math.round(y) }
  }, { sel: chartSelector, idx })
  if (!pt) return false
  await page.mouse.move(pt.x, pt.y)
  await sleep(1100)
  return true
}

async function tooltipText(page, chartSelector, needle) {
  return page.evaluate(({ sel, needle }) => {
    const host = document.querySelector(sel)
    if (!host) return ''
    const tips = [...host.querySelectorAll('div')].filter((d) => {
      const st = getComputedStyle(d)
      return st.position === 'absolute' && st.display !== 'none' && (d.innerText || '').includes(needle)
    })
    return tips[0] ? (tips[0].innerText || '').replace(/\s+/g, ' ') : ''
  }, { sel: chartSelector, needle })
}

async function readDualChartOption(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-dual-axis-chart]')
    const inst = el && el.__daChart
    if (!inst || inst.isDisposed()) return null
    const opt = inst.getOption()
    const num = (arr) => (arr || []).map((v) => Number(v && typeof v === 'object' ? v.value : v) || 0)
    return {
      labels: (opt.xAxis && opt.xAxis[0] && opt.xAxis[0].data) || [],
      amount: num(opt.series && opt.series[0] && opt.series[0].data),
      qty: num(opt.series && opt.series[1] && opt.series[1].data),
    }
  })
}

async function runViewport(browser, tag, width, height) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  const consoleErrors = []
  const pageErrors = []
  const http5xx = []
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)))
  page.on('response', (r) => { if (r.status() >= 500) http5xx.push(`${r.status()} ${r.url().slice(0, 120)}`) })

  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const booted = await bootPage(page)
  ok(`${tag} 首屏加载完成`, booted)
  if (!booted) { await context.close(); return }

  // 1) 接口层：月度电量/金额/均价全量校验
  const api = await apiQuery('month')
  const dual = ((api.body?.data?.widgets_data) || []).find((w) => w.type === 'dual_axis_metric')
  ok(`${tag} API 电费双轴返回 200 且含 dual_axis_metric`, api.status === 200 && !!dual,
    `status=${api.status}`)
  if (dual) {
    const labels = dual.labels || []
    let allMatch = true
    const detail = []
    for (const [ym, exp] of Object.entries(EXPECT)) {
      const m = Number(ym.slice(5, 7))
      const label = `${m}月`
      const i = labels.indexOf(label)
      const amt = Number(dual.current?.[i])
      const qty = Number(dual.quantity?.[i])
      const price = Number(dual.avg_unit_price?.[i])
      const ratio = exp.amt / exp.kwh
      const good = i >= 0 &&
        Math.abs(amt - exp.amt) < 0.01 &&
        qty === exp.kwh &&
        Math.abs(price - ratio) < 0.0002 &&
        Math.abs(price - Number(ratio.toFixed(4))) < 1e-9
      if (!good) allMatch = false
      if (['2026-03', '2026-11', '2026-10'].includes(ym) || !good) {
        detail.push(`${ym}: amt=${amt} qty=${qty} price=${price} ratio=${ratio.toFixed(6)}`)
      }
    }
    ok(`${tag} API 全年 11 个月：金额=发票、电量=市电账单、|均价-金额/用量|<0.0002`, allMatch, detail.join(' ; '))
    const i3 = labels.indexOf('3月')
    const i11 = labels.indexOf('11月')
    ok(`${tag} API 2026-03 金额 682,040.06 / 电量 929,130 / 均价 0.7341`,
      Math.abs(dual.current?.[i3] - 682040.06) < 0.01 && dual.quantity?.[i3] === 929130 &&
      Math.abs(dual.avg_unit_price?.[i3] - 0.7341) < 0.00005,
      `amt=${dual.current?.[i3]} qty=${dual.quantity?.[i3]} price=${dual.avg_unit_price?.[i3]}`)
    ok(`${tag} API 2026-11 金额 404,511.28 / 电量 577,558 / 均价 0.7004`,
      Math.abs(dual.current?.[i11] - 404511.28) < 0.01 && dual.quantity?.[i11] === 577558 &&
      Math.abs(dual.avg_unit_price?.[i11] - 0.7004) < 0.00005,
      `amt=${dual.current?.[i11]} qty=${dual.quantity?.[i11]} price=${dual.avg_unit_price?.[i11]}`)
    // 2026-12 无市电账单：电量 0、均价 0、无 NaN
    const i12 = labels.indexOf('12月')
    ok(`${tag} API 2026-12 无账单安全返回 电量 0 / 均价 0`,
      dual.quantity?.[i12] === 0 && dual.avg_unit_price?.[i12] === 0 && !Number.isNaN(dual.avg_unit_price?.[i12]),
      `qty=${dual.quantity?.[i12]} price=${dual.avg_unit_price?.[i12]}`)
  }

  // 季度/年度加权均价接口校验
  const apiQ = await apiQuery('quarter')
  const dualQ = ((apiQ.body?.data?.widgets_data) || []).find((w) => w.type === 'dual_axis_metric')
  const qAmt = apiQ.body?.data ? dualQ?.current?.[0] : NaN
  const qQty = dualQ?.quantity?.[0]
  const qPrice = dualQ?.avg_unit_price?.[0]
  const qExpAmt = EXPECT['2026-01'].amt + EXPECT['2026-02'].amt + EXPECT['2026-03'].amt
  const qExpQty = EXPECT['2026-01'].kwh + EXPECT['2026-02'].kwh + EXPECT['2026-03'].kwh
  ok(`${tag} API 按季加权均价：Q1 金额=3 月发票之和、电量=3 月市电之和、均价=总额/总电量`,
    apiQ.status === 200 && Math.abs(qAmt - qExpAmt) < 0.02 && qQty === qExpQty &&
    Math.abs(qPrice - Number((qExpAmt / qExpQty).toFixed(4))) < 1e-9,
    `amt=${qAmt} qty=${qQty} price=${qPrice} expect=${(qExpAmt / qExpQty).toFixed(4)}`)

  const apiY = await apiQuery('year')
  const dualY = ((apiY.body?.data?.widgets_data) || []).find((w) => w.type === 'dual_axis_metric')
  const yLabels = dualY?.labels || []
  const yi = yLabels.indexOf('2026')
  const yAmt = dualY?.current?.[yi]
  const yQty = dualY?.quantity?.[yi]
  const yPrice = dualY?.avg_unit_price?.[yi]
  const expYAmt = Object.values(EXPECT).reduce((s, v) => s + v.amt, 0)
  const expYQty = Object.values(EXPECT).reduce((s, v) => s + v.kwh, 0)
  ok(`${tag} API 按年综合均价 = 年总金额 / 年总电量`,
    apiY.status === 200 && yi >= 0 && Math.abs(yAmt - expYAmt) < 0.05 && yQty === expYQty &&
    Math.abs(yPrice - Number((expYAmt / expYQty).toFixed(4))) < 1e-9,
    `amt=${yAmt} qty=${yQty} price=${yPrice} expect=${(expYAmt / expYQty).toFixed(4)}`)

  // 2) UI：进入数据分析并切电费视角
  const entered = await openAnalytics(page)
  ok(`${tag} 可进入数据分析工作台`, entered)
  if (!entered) { await context.close(); return }

  const yearOk = await ensureYear2026(page)
  ok(`${tag} 年份为 2026`, yearOk)
  const scoped = await ensureElectricScope(page)
  ok(`${tag} 可切到「电费发票」视角并显示电量与金额双轴`, scoped)
  if (!scoped) { await context.close(); return }

  // 3) UI 图表数据与 API 一致（不是旧明细 qty）
  const opt = await readDualChartOption(page)
  ok(`${tag} 图表柱数据=电费发票月度金额`, !!opt &&
    Math.abs((opt.amount || [])[2] - 682040.06) < 1 && Math.abs((opt.amount || [])[10] - 404511.28) < 1,
    `amount3=${opt?.amount?.[2]} amount11=${opt?.amount?.[10]}`)
  ok(`${tag} 图表折线=市电账单本期电量（929,130 / 577,558，非旧明细 557 万）`, !!opt &&
    (opt.qty || [])[2] === 929130 && (opt.qty || [])[10] === 577558,
    `qty3=${opt?.qty?.[2]} qty11=${opt?.qty?.[10]}`)

  // 4) Tooltip：3 月
  await hoverChartIndex(page, '[data-dual-axis-chart]', 2)
  const tip3 = await tooltipText(page, '[data-dual-axis-chart]', '金额')
  ok(`${tag} 3 月 Tooltip：金额 682,040.06 / 用量 929,130 kWh / 综合均价 0.7341 元/kWh`,
    /682,040\.06/.test(tip3) && /929,130 kWh/.test(tip3) && /综合均价：¥0\.7341 元\/kWh/.test(tip3),
    tip3.slice(0, 220))
  ok(`${tag} 3 月 Tooltip 无 NaN/Infinity`, !/NaN|Infinity/.test(tip3), tip3.slice(0, 120))
  await page.screenshot({ path: `${SHOTS}/117b126-${tag}-dual-march.png` })

  // 5) Tooltip：11 月
  await hoverChartIndex(page, '[data-dual-axis-chart]', 10)
  const tip11 = await tooltipText(page, '[data-dual-axis-chart]', '金额')
  ok(`${tag} 11 月 Tooltip：金额 404,511.28 / 用量 577,558 kWh / 综合均价 0.7004 元/kWh`,
    /404,511\.28/.test(tip11) && /577,558 kWh/.test(tip11) && /综合均价：¥0\.7004 元\/kWh/.test(tip11),
    tip11.slice(0, 220))
  ok(`${tag} 11 月 Tooltip 无 NaN/Infinity`, !/NaN|Infinity/.test(tip11), tip11.slice(0, 120))

  // 6) 12 月无账单：Tooltip 优雅显示 —，不得出现 Infinity/NaN
  await hoverChartIndex(page, '[data-dual-axis-chart]', 11)
  const tip12 = await tooltipText(page, '[data-dual-axis-chart]', '金额')
  ok(`${tag} 12 月无市电账单 Tooltip 优雅显示 —（无 Infinity/NaN）`,
    tip12.length > 0 && /用量：— kWh/.test(tip12) && /综合均价：— 元\/kWh/.test(tip12) && !/NaN|Infinity/.test(tip12),
    tip12.slice(0, 220))
  await page.mouse.move(4, 4)
  await sleep(300)

  ok(`${tag} 0 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
  ok(`${tag} 0 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  ok(`${tag} 0 5xx`, http5xx.length === 0, http5xx.slice(0, 3).join(' | '))

  await context.close()
}

const browser = await chromium.launch({ args: ['--no-sandbox'] })
try {
  await runViewport(browser, '1920', 1920, 1080)
  await runViewport(browser, '1280', 1280, 800)
} finally {
  await browser.close()
}

const passed = results.filter((r) => r.pass).length
const failed = results.filter((r) => !r.pass)
console.log(`===== SUMMARY ${passed}/${results.length} passed =====`)
if (failed.length) {
  for (const f of failed) console.log(`FAILED: ${f.name} :: ${f.detail}`)
  process.exit(1)
}
