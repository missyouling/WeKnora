// 第 117-B12.7 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖：
//   1) 电费/水费/气费/油费 四个视角：页面完全不存在「用量与金额」「电量与金额」，
//      右 6 列正确渲染「年度累计支出对比」；
//   2) 水费 2026：1–11 月累计值严格等于分期表 1–11 月本期金额之和；
//      12 月（本期为 0）cum_current 为 null 正确截断；Tooltip 含精确累计与同比变化；
//      开启「数值」开关无报错；
//   3) 通行费仍保留车牌排行；其它票据/多供应商分类仍保留供应商排行；
//   4) 生成报告弹窗：新图可入选/预览/移除/恢复；
//   5) 全程 0 console.error / 0 pageerror / 0 5xx；截图（水费/电费 + Tooltip）。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const FIRST_CUM = {
  电费发票: 544400.42,
  水费发票: 3178.98,
  气费发票: 1341.90,
  油费发票: 23509.13,
}

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function apiQuery(scopeKey, granularity = 'month', year = 2026) {
  const res = await fetch(`${API_BASE}/api/v1/knowledge-bases/${KB}/invoices/analytics/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ scope_key: scopeKey, granularity, year, basis: 'total', compare_prev_year: false }),
  })
  let body = {}
  try { body = await res.json() } catch {}
  return { status: res.status, body }
}

async function waitFor(page, fn, timeoutMs, arg) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await page.evaluate(fn, arg)) return true
    await sleep(700)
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
  return waitFor(page, () => [...document.querySelectorAll('.dash-kpi-card')].some((c) => (c.innerText || '').includes('数据分析')), 90000)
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
  await sleep(1200)
  return ready
}

async function selectText(page, sel) {
  return page.evaluate((s) => {
    const el = document.querySelector(s)
    if (!el) return ''
    const inp = el.matches('input') ? el : el.querySelector('input')
    return [el.innerText || '', inp?.value || '', el.getAttribute('title') || ''].join(' ').trim()
  }, sel)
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
  await sleep(1200)
  return true
}

async function ensureYear2026(page) {
  const cur = await selectText(page, '[data-analytics-year]')
  if (cur.includes('2026')) return true
  await pickSelect(page, '[data-analytics-year]', '2026')
  await sleep(1000)
  return (await selectText(page, '[data-analytics-year]')).includes('2026')
}

/** 切换视角并等到右 6 列年度累计图首期数据到达（避免读到上一视角的旧数据）。 */
async function switchScope(page, cat, expectFirst) {
  await pickSelect(page, '[data-analytics-scope-select]', cat)
  await sleep(800)
  const cur = await selectText(page, '[data-analytics-scope-select]')
  if (!cur.includes(cat)) return false
  if (expectFirst === null) {
    // 通行费：不需要累计图，等待车牌多序列出现
    return waitFor(page, () => !!document.querySelector('[data-multi-series-chart]'), 30000)
  }
  if (expectFirst === undefined) {
    return waitFor(page, () => !!document.querySelector('[data-cumulative-compare-chart]'), 30000)
  }
  return waitFor(page, (exp) => {
    const el = document.querySelector('[data-cumulative-compare-chart]')
    const inst = el && el.__daChart
    if (!inst || inst.isDisposed()) return false
    const opt = inst.getOption()
    const raw = (opt.series && opt.series[0] && opt.series[0].data) || []
    const v = Number(raw[0] && typeof raw[0] === 'object' ? raw[0].value : raw[0])
    return Number.isFinite(v) && Math.abs(v - exp) < 0.02
  }, 45000, expectFirst)
}

async function hoverCumIndex(page, idx) {
  const pt = await page.evaluate((i) => {
    const el = document.querySelector('[data-cumulative-compare-chart]')
    if (!el) return null
    const inst = el.__daChart
    const r = el.getBoundingClientRect()
    let x = r.left + r.width * (i + 0.5) / 12
    let y = r.top + r.height * 0.55
    if (inst && !inst.isDisposed()) {
      const opt = inst.getOption()
      const raw = (opt.series && opt.series[0] && opt.series[0].data) || []
      const rawVal = raw[i] && typeof raw[i] === 'object' ? raw[i].value : raw[i]
      const val = Number(rawVal)
      if (Number.isFinite(val)) {
        const p = inst.convertToPixel({ seriesIndex: 0 }, [i, val])
        if (Array.isArray(p) && Number.isFinite(p[0])) {
          x = r.left + p[0]
          y = r.top + Math.max(12, Math.min(r.height - 12, p[1]))
        }
      }
    }
    return { x: Math.round(x), y: Math.round(y) }
  }, idx)
  if (!pt) return false
  await page.mouse.move(pt.x, pt.y)
  await sleep(1000)
  return true
}

async function cumTooltip(page) {
  return page.evaluate(() => {
    const host = document.querySelector('[data-cumulative-compare-chart]')
    if (!host) return ''
    const tips = [...host.querySelectorAll('div')].filter((d) => {
      const st = getComputedStyle(d)
      return st.position === 'absolute' && st.display !== 'none' && (d.innerText || '').includes('累计')
    })
    return tips[0] ? (tips[0].innerText || '').replace(/\s+/g, ' ') : ''
  })
}

async function readCumChart(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-cumulative-compare-chart]')
    const inst = el && el.__daChart
    if (!inst || inst.isDisposed()) return null
    const opt = inst.getOption()
    const series = opt.series || []
    const map = (arr) => (arr || []).map((v) => {
      const x = v && typeof v === 'object' ? v.value : v
      return x === null || x === undefined || x === '-' ? null : Number(x)
    })
    return {
      names: series.map((s) => s.name),
      data0: map(series[0] && series[0].data),
      data1: map(series[1] && series[1].data),
      labels: (opt.xAxis && opt.xAxis[0] && opt.xAxis[0].data) || [],
      labelShow: series.map((s) => !!(s.label && s.label.show)),
      tooltipAxisPointer: opt.tooltip && opt.tooltip[0] && opt.tooltip[0].axisPointer && opt.tooltip[0].axisPointer.type,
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

  // =========================================================================
  // 1) API：水费累计 vs 分期表本期金额
  // =========================================================================
  const apiWater = await apiQuery('cat:水费发票')
  const ws = apiWater.body?.data?.widgets_data || []
  const cum = ws.find((w) => w.type === 'cumulative_compare')
  const table = ws.find((w) => w.type === 'linked_compare_table')
  ok(`${tag} API 水费返回 200 且含 cumulative_compare / linked_compare_table`,
    apiWater.status === 200 && !!cum && !!table,
    `status=${apiWater.status} widgets=${ws.map((w) => w.type).join(',')}`)
  if (cum && table) {
    const rows = table.table_rows || []
    let running = 0
    let allMatch = true
    const detail = []
    for (let i = 0; i < 11; i++) {
      running += Number(rows[i]?.current) || 0
      const got = Number(cum.cum_current?.[i])
      if (!Number.isFinite(got) || Math.abs(got - running) > 0.011) {
        allMatch = false
        detail.push(`i=${i + 1} cum=${cum.cum_current?.[i]} sum=${running.toFixed(2)}`)
      }
    }
    ok(`${tag} API 水费 1–11 月累计值严格等于分期表 1–11 月本期金额之和`,
      rows.length >= 12 && allMatch, detail.join(';') || `nov=${cum.cum_current?.[10]}`)
    ok(`${tag} API 水费 12 月本期=0 → 本年累计为 null（未来空期截断）`,
      (Number(rows[11]?.current) || 0) === 0 && cum.cum_current?.[11] === null && cum.cum_delta?.[11] === null && cum.cum_yoy_pct?.[11] === null,
      `cur12=${cum.cum_current?.[11]} row12=${rows[11]?.current}`)
    ok(`${tag} API 水费去年同期累计完整保留到 12 月（86098.82）`,
      Math.abs(Number(cum.cum_previous?.[11]) - 86098.82) < 0.01,
      `prev12=${cum.cum_previous?.[11]}`)
  }

  // =========================================================================
  // 2) 进入数据分析，固定 2026
  // =========================================================================
  const entered = await openAnalytics(page)
  ok(`${tag} 可进入数据分析工作台`, entered)
  if (!entered) { await context.close(); return }
  const yearOk = await ensureYear2026(page)
  ok(`${tag} 年份为 2026`, yearOk)

  // =========================================================================
  // 3) 电费/水费/气费/油费：无用量与金额、右 6 列年度累计支出对比
  // =========================================================================
  for (const cat of ['电费发票', '水费发票', '气费发票', '油费发票']) {
    const sw = await switchScope(page, cat, FIRST_CUM[cat])
    const rightInfo = await page.evaluate(() => {
      const card = document.querySelector('[data-blueprint-slot="aux_right_6"]')
      const txt = (card?.innerText || '').replace(/\s+/g, ' ')
      return {
        text: txt.slice(0, 120),
        hasCumChart: !!card?.querySelector('[data-cumulative-compare-chart]'),
        hasDualChart: !!card?.querySelector('[data-dual-axis-chart]'),
      }
    })
    ok(`${tag} ${cat}（2026）切换成功`, sw)
    ok(`${tag} ${cat} 右 6 列为「年度累计支出对比」`,
      rightInfo.hasCumChart && rightInfo.text.includes('年度累计支出对比') &&
      rightInfo.text.includes('实线本年累计') && rightInfo.text.includes('按所属期'),
      rightInfo.text)
    ok(`${tag} ${cat} 不存在电量/用量与金额双轴图`, !rightInfo.hasDualChart)
    const pageText = await page.evaluate(() => (document.querySelector('[data-analytics-workspace]')?.innerText || ''))
    ok(`${tag} ${cat} 页面无「用量与金额 / 电量与金额 / kWh / 吨」图表文案`,
      !/用量与金额|电量与金额|kWh|吨/.test(pageText),
      (pageText.match(/用量与金额|电量与金额|kWh|吨/) || [''])[0])
  }

  // =========================================================================
  // 4) 水费专项：UI 图表 / 未来空期 null / Tooltip / 数值开关 / 截图
  // =========================================================================
  // 上一循环最后是油费，切回水费
  const swWater = await switchScope(page, '水费发票', FIRST_CUM['水费发票'])
  ok(`${tag} 切回水费视角`, swWater)
  const chart = await readCumChart(page)
  ok(`${tag} 水费 UI 图表：系列名 本年累计 + 去年同期累计`,
    !!chart && chart.names.join(',') === '本年累计,去年同期累计',
    JSON.stringify(chart?.names))
  ok(`${tag} 水费 UI 图表 11 月累计=49,929.30，12 月断开为 null`,
    !!chart && Math.abs(chart.data0[10] - 49929.30) < 0.02 && chart.data0[11] === null && Math.abs(chart.data1[11] - 86098.82) < 0.02,
    `nov=${chart?.data0?.[10]} dec=${chart?.data0?.[11]} prevDec=${chart?.data1?.[11]}`)
  ok(`${tag} 年度累计 Tooltip 使用 line 指针（非 cross）`, chart?.tooltipAxisPointer === 'line', chart?.tooltipAxisPointer)

  // 11 月 Tooltip（本月累计 49,929.30 / 去年同期 82,356.08 / 节省 32,426.78 / -39.4%）
  await hoverCumIndex(page, 10)
  const tip11 = await cumTooltip(page)
  ok(`${tag} 水费 11 月 Tooltip 含精确本年累计 + 去年同期累计 + 节省箭头与百分比`,
    /2026年11月/.test(tip11) &&
    /截至该期本年累计：¥49,929\.30 元（5\.0万）/.test(tip11) &&
    /去年同期累计：¥82,356\.08 元（8.2万）/.test(tip11) &&
    /累计变化：↓ 节省 ¥32,426\.78（-39\.4%）/.test(tip11),
    tip11.slice(0, 240))
  await page.screenshot({ path: `${SHOTS}/117b127-${tag}-water-cum-tooltip.png` })

  // 12 月未来空期 Tooltip 优雅降级
  await hoverCumIndex(page, 11)
  const tip12 = await cumTooltip(page)
  ok(`${tag} 水费 12 月 Tooltip：本年累计 --（不出现 NaN/Infinity），去年同期累计保留`,
    /2026年12月/.test(tip12) && /截至该期本年累计：--/.test(tip12) &&
    /去年同期累计：¥86,098\.82 元/.test(tip12) && !/NaN|Infinity/.test(tip12),
    tip12.slice(0, 220))

  // 数值开关：默认关闭，开启后折线节点显示标签且无报错
  const toggleInfo = await page.evaluate(() => {
    const card = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    const l = card?.querySelector('[data-analytics-cumulative-value-toggle]')
    if (!l) return null
    const before = l.getAttribute('aria-checked')
    l.querySelector('.t-switch')?.click()
    return { before }
  })
  await sleep(1000)
  const chartOn = await readCumChart(page)
  const toggleAfter = await page.evaluate(() => {
    const card = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    return card?.querySelector('[data-analytics-cumulative-value-toggle]')?.getAttribute('aria-checked')
  })
  ok(`${tag} 年度累计「数值」开关默认关闭，开启后两条折线显示数值标签`,
    !!toggleInfo && toggleInfo.before === 'false' && toggleAfter === 'true' &&
    !!chartOn && chartOn.labelShow.length >= 1 && chartOn.labelShow.every((v) => v),
    JSON.stringify({ before: toggleInfo?.before, after: toggleAfter, labels: chartOn?.labelShow }))
  // 关回默认
  await page.evaluate(() => {
    const card = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    card?.querySelector('[data-analytics-cumulative-value-toggle] .t-switch')?.click()
  })
  await page.mouse.move(4, 4)
  await sleep(300)

  // =========================================================================
  // 5) 电费专项：Tooltip + 截图
  // =========================================================================
  const swElec = await switchScope(page, '电费发票', FIRST_CUM['电费发票'])
  ok(`${tag} 切到电费视角`, swElec)
  await hoverCumIndex(page, 2) // 3 月累计 1,545,119.71
  const tipElec = await cumTooltip(page)
  ok(`${tag} 电费 3 月 Tooltip 含精确累计（1,545,119.71）与去年同期累计（1,641,882.99）`,
    /2026年3月/.test(tipElec) &&
    /截至该期本年累计：¥1,545,119\.71 元（154\.5万）/.test(tipElec) &&
    /去年同期累计：¥1,641,882\.99 元（164\.2万）/.test(tipElec) &&
    /累计变化：↓ 节省 ¥96,763\.28（-5\.9%）/.test(tipElec),
    tipElec.slice(0, 260))
  await page.screenshot({ path: `${SHOTS}/117b127-${tag}-elec-cum-tooltip.png` })
  await page.mouse.move(4, 4)
  await sleep(300)

  // =========================================================================
  // 6) 通行费：保留车牌排行；其它票据/供应商：保留供应商排行
  // =========================================================================
  const swToll = await switchScope(page, '通行费发票', null)
  ok(`${tag} 切到通行费视角`, swToll)
  const tollInfo = await page.evaluate(() => {
    const right = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    return {
      rightText: (right?.innerText || '').replace(/\s+/g, ' ').slice(0, 100),
      hasPlate: !!right?.querySelector('[data-multi-series-chart]'),
      hasCum: !!document.querySelector('[data-cumulative-compare-chart]'),
    }
  })
  ok(`${tag} 通行费仍保留车牌排行（右 6 列多序列，无累计图）`,
    tollInfo.hasPlate && /车牌|各车牌|车牌通行费/.test(tollInfo.rightText) && !tollInfo.hasCum,
    JSON.stringify(tollInfo))

  // 其它票据卡片：左 6 列仍为排行（分类/供应商）
  const swMisc = await switchScope(page, '其它票据', undefined)
  ok(`${tag} 切到其它票据卡片`, swMisc)
  const miscInfo = await page.evaluate(() => {
    const left = document.querySelector('[data-blueprint-slot="aux_left_6"]')
    const right = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    return {
      leftText: (left?.innerText || '').replace(/\s+/g, ' ').slice(0, 80),
      hasRank: !!left?.querySelector('[data-dimension-rank]'),
      rightHasCum: !!right?.querySelector('[data-cumulative-compare-chart]'),
    }
  })
  ok(`${tag} 其它票据保留排行（左 6 列），右 6 列替换为年度累计`, miscInfo.hasRank && miscInfo.rightHasCum, JSON.stringify(miscInfo))

  // 多供应商分类（其它票据 → 办公用品）：供应商排行保持不变
  const swOffice = await switchScope(page, '办公用品', undefined)
  ok(`${tag} 切到多供应商分类「办公用品」`, swOffice)
  const sellerInfo = await page.evaluate(() => {
    const left = document.querySelector('[data-blueprint-slot="aux_left_6"]')
    const right = document.querySelector('[data-blueprint-slot="aux_right_6"]')
    return {
      text: (left?.innerText || '').replace(/\s+/g, ' ').slice(0, 100),
      hasRank: !!left?.querySelector('[data-dimension-rank]'),
      rightHasCum: !!right?.querySelector('[data-cumulative-compare-chart]'),
    }
  })
  ok(`${tag} 多供应商分类保留供应商排行（左 6 列）且右列累计图`,
    sellerInfo.hasRank && /供应商/.test(sellerInfo.text) && sellerInfo.rightHasCum, JSON.stringify(sellerInfo))

  // =========================================================================
  // 7) 生成报告：新图可入选/预览/移除/恢复
  // =========================================================================
  await switchScope(page, '水费发票', FIRST_CUM['水费发票'])
  await sleep(800)
  const reportOpened = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-report]')
    if (!el) return false
    el.click()
    return true
  })
  ok(`${tag} 可点击生成报告`, reportOpened)
  if (reportOpened) {
    const ready = await waitFor(page, () => !!document.querySelector('[data-analytics-report-dialog]'), 20000)
    ok(`${tag} 报告弹窗已打开`, ready)
    await sleep(3500)
    const rp = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      if (!dlg) return null
      const picks = [...dlg.querySelectorAll('[data-report-pick]')].map((b) => ({
        id: b.getAttribute('data-report-pick'),
        label: (b.innerText || '').trim(),
        off: b.classList.contains('is-off'),
      }))
      const figs = [...dlg.querySelectorAll('[data-report-figure]')].map((f) => ({
        id: f.getAttribute('data-report-figure'),
        imgLen: (f.querySelector('img')?.getAttribute('src') || '').length,
        w: Math.round(f.getBoundingClientRect().width),
      }))
      return { picks, figs }
    })
    const cumPick = rp?.picks.find((p) => /cumulative/.test(p.id) || p.label.includes('年度累计支出对比'))
    const cumFig = rp?.figs.find((f) => /cumulative/.test(f.id))
    ok(`${tag} 报告可选图中出现「年度累计支出对比」`,
      !!cumPick && cumPick.label.includes('年度累计支出对比') && !cumPick.off,
      JSON.stringify(rp?.picks))
    ok(`${tag} 报告预览包含年度累计图表快照（PNG）`,
      !!cumFig && cumFig.imgLen > 1000 && cumFig.w > 100,
      JSON.stringify(cumFig))
    // 移除再恢复
    const pickId = cumPick?.id || ''
    await page.evaluate((id) => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      const btn = dlg?.querySelector(`[data-report-remove="${id}"]`)
      if (btn) btn.click()
    }, pickId)
    await sleep(700)
    const afterRemove = await page.evaluate((id) => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      return {
        fig: !!dlg?.querySelector(`[data-report-figure="${id}"]`),
        off: !!dlg?.querySelector(`[data-report-pick="${id}"].is-off`),
      }
    }, pickId)
    ok(`${tag} 报告移除年度累计图后预览消失`, !afterRemove.fig && afterRemove.off, JSON.stringify(afterRemove))
    await page.evaluate((id) => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      dlg?.querySelector(`[data-report-pick="${id}"]`)?.click()
    }, pickId)
    await sleep(700)
    const afterRestore = await page.evaluate((id) => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      return {
        fig: !!dlg?.querySelector(`[data-report-figure="${id}"]`),
        off: !!dlg?.querySelector(`[data-report-pick="${id}"].is-off`),
      }
    }, pickId)
    ok(`${tag} 报告点胶囊恢复年度累计图`, afterRestore.fig && !afterRestore.off, JSON.stringify(afterRestore))
    await page.screenshot({ path: `${SHOTS}/117b127-${tag}-report.png` })
    await page.keyboard.press('Escape')
    await sleep(500)
  }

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
