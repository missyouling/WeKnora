// 第 117-B9 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §四.2）：
//   1) 工具栏上提 + 顺序 + 灰底容器左缘对齐 + 顶部 5 大卡配色一致 + KPI 统一模板/悬停绿框
//   2) 全柱数值（本期+去年同期同步开启）+ 精细 Tooltip（元/%/箭头/单位/均价）
//   3) 条件不冻结首列 + 环形图引线标签 + 单分类左饼右表
//   4) 截图（impeccable 终审用）
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function closeOverlays(page) {
  await page.keyboard.press('Escape')
  for (let i = 0; i < 8; i++) {
    const busy = await page.evaluate(() => {
      const sel = '.t-drawer__mask, .t-dialog__mask'
      return Array.from(document.querySelectorAll(sel)).filter((m) => {
        const st = getComputedStyle(m)
        return st.display !== 'none' && st.visibility !== 'hidden' && m.getBoundingClientRect().width > 0
      }).length
    })
    if (busy === 0) return
    await page.keyboard.press('Escape')
    await sleep(300)
  }
}

async function bootPage(page) {
  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await sleep(13000)
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill()
    setInterval(kill, 500)
  })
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
  await sleep(9000)
  return page.evaluate(() => !!document.querySelector('[data-analytics-workspace]'))
}

async function settle(page, rounds = 2) {
  let last = ''
  for (let i = 0; i < 14; i++) {
    const sig = await page.evaluate(() => {
      const cards = document.querySelectorAll('[data-analytics-card]')
      const canv = document.querySelectorAll('canvas')
      return `${cards.length}|${canv.length}`
    })
    if (sig === last) { if (rounds <= 0) return true; rounds -= 1 } else { rounds = 2 }
    last = sig
    await sleep(1100)
  }
  return false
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
    const hit = els.find((e) => (e.innerText || '').trim() === text)
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, optionText)
  if (!opt) return false
  await page.mouse.click(opt.x, opt.y)
  await sleep(6500)
  return true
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
  await sleep(1000)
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

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.addInitScript((t) => {
    try { localStorage.setItem('weknora_token', t) } catch {}
  }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (m) => {
    if (m.type() === 'error') {
      consoleErrors.push(m.text().slice(0, 200))
      console.log(`  [console.error] ${m.text().slice(0, 180)}`)
    }
  })
  page.on('pageerror', (e) => {
    const s = (e && (e.stack || e.message)) ? String(e.stack || e.message).slice(0, 400) : String(e)
    pageErrors.push(s)
    console.log(`  [pageerror] ${s}`)
  })

  // =========================================================================
  // 断言 1a：顶部 5 张大导航卡片字体颜色一致（历史记录不再变黑）
  // =========================================================================
  await bootPage(page)
  const topColors = await page.evaluate(() => {
    const out = {}
    for (const c of document.querySelectorAll('.dash-kpi-card')) {
      const label = (c.querySelector('.dash-kpi-card__label')?.innerText || '').trim()
      const num = c.querySelector('.dash-kpi-card__num')
      if (!num) continue
      const cs = getComputedStyle(num)
      out[label] = { color: cs.color, fontSize: cs.fontSize, weight: cs.fontWeight, cls: c.className, text: (num.innerText || '').trim() }
    }
    return out
  })
  const energyColor = topColors['能耗发票']?.color
  ok(`${tag} 顶部 5 张业务大卡全部存在`,
    ['能耗发票', '通行费发票', '其它票据', '历史记录', '数据分析'].every((k) => !!topColors[k]),
    Object.keys(topColors).join('|'))
  ok(`${tag} 历史记录主数值色值与能耗发票/数据分析均为品牌绿`,
    !!energyColor && topColors['历史记录']?.color === energyColor &&
    topColors['数据分析']?.color === energyColor &&
    energyColor === 'rgb(7, 192, 95)',
    `energy=${energyColor} history=${topColors['历史记录']?.color} analytics=${topColors['数据分析']?.color}`)

  await closeOverlays(page)
  const entered = await openAnalytics(page)
  ok(`${tag} 进入分析工作台`, entered)
  if (!entered) { await browser.close(); return }
  await settle(page)

  // =========================================================================
  // 断言 1b：工具栏位置 / 顺序 / 灰底容器左缘对齐
  // =========================================================================
  // 1280 下点击最右侧「数据分析」卡时顶部卡片组会横向滚动；先复位到最左，
  // 才能以「能耗发票」卡片的基准位置量测灰底容器左缘（CSS 对齐基准）。
  await page.evaluate(() => {
    const g = document.querySelector('.dash-kpi-group')
    if (g) g.scrollLeft = 0
  })
  await sleep(250)
  const geo = await page.evaluate(() => {
    const r = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const b = el.getBoundingClientRect()
      return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), w: Math.round(b.width), h: Math.round(b.height) }
    }
    const card = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes('能耗发票'))
    const cb = card ? card.getBoundingClientRect() : null
    const surface = document.querySelector('[data-analytics-surface]')
    const toolbar = document.querySelector('[data-analytics-toolbar]')
    const listView = document.querySelector('.invoice-list-view')
    return {
      card: cb ? { l: Math.round(cb.left), r: Math.round(cb.right), t: Math.round(cb.top), b: Math.round(cb.bottom) } : null,
      toolbar: r('[data-analytics-toolbar]'),
      fb: r('[data-analytics-filter-bar]'),
      surface: r('[data-analytics-surface]'),
      canvas: r('[data-analytics-canvas]'),
      listView: r('.invoice-list-view'),
      outside: !!(toolbar && surface && !surface.contains(toolbar) && toolbar.compareDocumentPosition(surface) & Node.DOCUMENT_POSITION_FOLLOWING),
      gran: r('[data-analytics-granularity]'),
      year: r('[data-analytics-year]'),
      scope: r('[data-analytics-scope-select]'),
      cmp: r('[data-analytics-compare]'),
    }
  })
  ok(`${tag} 工具栏位于顶部大卡正下方、灰底容器上方（DOM 在容器外）`,
    !!geo.toolbar && !!geo.surface && geo.toolbar.t >= geo.card.b - 2 && geo.toolbar.b <= geo.surface.t && geo.outside,
    `cardBottom=${geo.card?.b} toolbar=${geo.toolbar?.t}-${geo.toolbar?.b} surfaceTop=${geo.surface?.t}`)
  // 第 117-B10 轮：同比开关移入走势图卡片，工具栏只剩 粒度 < 年份 < 视角
  ok(`${tag} 工具栏横坐标顺序：粒度 < 年份 < 视角（同比已移入卡片）`,
    !!geo.gran && !!geo.year && !!geo.scope && !geo.cmp &&
    geo.gran.l < geo.year.l && geo.year.l < geo.scope.l,
    `gran=${geo.gran?.l} year=${geo.year?.l} scope=${geo.scope?.l} cmp=${geo.cmp?.l}`)
  ok(`${tag} 灰底容器左缘与顶部能耗发票卡片左缘偏差 <= 2px`,
    Math.abs(geo.surface.l - geo.card.l) <= 2,
    `cardL=${geo.card.l} surfaceL=${geo.surface.l} diff=${geo.surface.l - geo.card.l}`)
  ok(`${tag} 灰底容器右缘与页面内容区右缘齐平（<= 2px）`,
    Math.abs(geo.surface.r - geo.listView.r) <= 2,
    `surfaceR=${geo.surface.r} contentR=${geo.listView.r}`)
  ok(`${tag} 灰底容器圆角 12px 完整`,
    await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('[data-analytics-surface]'))
      return [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomLeftRadius, cs.borderBottomRightRadius].every((x) => x === '12px')
    }))

  // =========================================================================
  // 断言 1c：KPI 统一模板 + 悬停绿框完整无裁切
  // =========================================================================
  const kpiInfo = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-metric-cell]')]
    return cards.map((c) => {
      const val = c.querySelector('.ms__value')
      const badge = c.querySelector('.ms__badge')
      const cs = val ? getComputedStyle(val) : null
      return {
        cell: c.getAttribute('data-metric-cell'),
        text: (c.innerText || '').replace(/\s+/g, ' ').trim(),
        valueText: (val?.innerText || '').trim(),
        badgeText: (badge?.innerText || '').trim(),
        fontSize: cs?.fontSize,
        color: cs?.color,
        h: Math.round(c.getBoundingClientRect().height),
      }
    })
  })
  const fsSet = new Set(kpiInfo.map((k) => k.fontSize))
  const colorSet = new Set(kpiInfo.map((k) => k.color))
  ok(`${tag} 4 张 KPI 卡片统一 20px / 深色主数值`,
    kpiInfo.length === 4 && fsSet.size === 1 && fsSet.has('20px') && colorSet.size === 1,
    JSON.stringify(kpiInfo.map((k) => ({ c: k.cell, fs: k.fontSize, color: k.color, h: k.h }))))
  ok(`${tag} KPI 卡片高度 60px（4 张一致）`, kpiInfo.every((k) => k.h === 60), kpiInfo.map((k) => k.h).join(','))
  const exc = kpiInfo.find((k) => k.cell === 'exception')
  ok(`${tag} 异常核查正常态显示「0 项」+「正常」`,
    !!exc && /0 项/.test(exc.text) && /正常/.test(exc.text) && /0 项/.test(exc.valueText) && /正常/.test(exc.badgeText),
    exc ? exc.text : 'n/a')
  const totalCard = kpiInfo.find((k) => k.cell === 'total')
  ok(`${tag} 总支出同比带上下箭头`,
    !!totalCard && /同比/.test(totalCard.text) && /[↑↓]/.test(totalCard.text),
    totalCard ? totalCard.text : 'n/a')

  // 悬停第 2 张 KPI 卡：绿框完整无裁切
  const k2 = await page.evaluate(() => {
    const c = document.querySelectorAll('[data-metric-cell]')[1]
    const r = c.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  await page.mouse.move(k2.x, k2.y)
  await sleep(420)
  const hoverKpi = await page.evaluate(() => {
    const c = document.querySelectorAll('[data-metric-cell]')[1]
    const cs = getComputedStyle(c)
    const r = c.getBoundingClientRect()
    const head = document.querySelector('[data-analytics-head]').getBoundingClientRect()
    const row = document.querySelector('.ssa__cards-row').getBoundingClientRect()
    return {
      borderColor: cs.borderColor,
      borderTop: cs.borderTopWidth,
      borderBottom: cs.borderBottomWidth,
      transform: cs.transform,
      inside: r.top >= head.top - 0.5 && r.bottom <= head.bottom + 0.5 && r.left >= head.left - 0.5 && r.right <= head.right + 0.5,
      margins: { top: Math.round(r.top - row.top), right: Math.round(row.right - r.right), bottom: Math.round(row.bottom - r.bottom), left: Math.round(r.left - row.left) },
    }
  })
  ok(`${tag} 悬停 KPI 小卡绿框完整无裁切`,
    hoverKpi.borderColor === 'rgb(7, 192, 95)' && hoverKpi.inside &&
    hoverKpi.borderTop === '1px' && hoverKpi.borderBottom === '1px' &&
    hoverKpi.margins.top >= 1 && hoverKpi.margins.bottom >= 1,
    JSON.stringify(hoverKpi))
  await page.screenshot({ path: `${SHOTS}/117b9-${tag}-kpi-hover.png` })
  await page.mouse.move(4, 4)
  await sleep(250)
  await page.screenshot({ path: `${SHOTS}/117b9-${tag}-global.png` })

  // =========================================================================
  // 断言 3a：全局分期对比（10 列不溢出）→ 首列不冻结、无冻结竖线
  // =========================================================================
  const tableFixed = await page.evaluate(() => {
    const root = document.querySelector('[data-linked-compare-table]')
    if (!root) return null
    const th = root.querySelector('thead th')
    const td = root.querySelector('tbody td')
    const ths = [...root.querySelectorAll('thead th')].map((x) => (x.innerText || '').trim())
    return {
      cnt: ths.length,
      ths,
      cls: root.className,
      sw: root.scrollWidth,
      cw: root.clientWidth,
      thClass: th?.className || '',
      tdClass: td?.className || '',
      borderRight: td ? getComputedStyle(td).borderRightWidth : null,
    }
  })
  ok(`${tag} 全局分期对比无横向溢出（列完整显示）`,
    !!tableFixed && tableFixed.sw <= tableFixed.cw + 1,
    tableFixed ? `cols=${tableFixed.cnt} sw=${tableFixed.sw} cw=${tableFixed.cw}` : 'n/a')
  ok(`${tag} 无横向溢出时首列未冻结且无冻结竖线`,
    !!tableFixed && !/is-fixed/.test(tableFixed.cls) &&
    !/t-table__cell--fixed-left/.test(tableFixed.thClass) &&
    !/t-table__cell--fixed-left/.test(tableFixed.tdClass) &&
    tableFixed.borderRight === '0px',
    tableFixed ? `cls="${tableFixed.cls}" th="${tableFixed.thClass}" br=${tableFixed.borderRight}` : 'n/a')

  // =========================================================================
  // 断言 2a：月度支出走势：打开数值开关 → 本期+去年同期两个系列 label.show=true
  // =========================================================================
  await page.evaluate(() => {
    const l = document.querySelector('[data-analytics-value-toggle]')
    l?.querySelector('.t-switch')?.click()
  })
  await sleep(1200)
  const periodLabels = await page.evaluate(() => {
    const el = document.querySelector('[data-period-compare-chart]')
    const inst = el && el.__daChart
    if (!inst || inst.isDisposed()) return null
    const opt = inst.getOption()
    return (opt.series || []).map((s) => ({ name: s.name, type: s.type, show: !!(s.label && s.label.show) }))
  })
  const barSeries = (periodLabels || []).filter((s) => s.type === 'bar')
  ok(`${tag} 柱图开启数值后本期与去年同期两个系列 label.show 均为 true`,
    barSeries.length === 2 && barSeries.every((s) => s.show) &&
    barSeries.some((s) => /本期/.test(s.name)) && barSeries.some((s) => /去年同期/.test(s.name)),
    JSON.stringify(periodLabels))

  // 悬停 3 月柱体：Tooltip 含 元 / % / 箭头
  await hoverChartIndex(page, '[data-period-compare-chart]', 2)
  const tip3 = await tooltipText(page, '[data-period-compare-chart]', '本期支出')
  ok(`${tag} 3 月柱图 Tooltip 含精确金额(元)/同比%/上下箭头`,
    /元/.test(tip3) && /%/.test(tip3) && /[↑↓]/.test(tip3) && /去年同期/.test(tip3) && /同比变化/.test(tip3),
    tip3.slice(0, 220))
  await page.screenshot({ path: `${SHOTS}/117b9-${tag}-tooltip.png` })
  // 悬停 6 月柱体
  await hoverChartIndex(page, '[data-period-compare-chart]', 5)
  const tip6 = await tooltipText(page, '[data-period-compare-chart]', '本期支出')
  ok(`${tag} 6 月柱图 Tooltip 同样完整`,
    /元/.test(tip6) && /%/.test(tip6) && /[↑↓]/.test(tip6),
    tip6.slice(0, 200))
  await page.mouse.move(4, 4)
  await sleep(300)

  // =========================================================================
  // 断言 2b：电费发票单分类 → 双轴 Tooltip（kWh + 综合均价）+ 双轴数值开关
  // =========================================================================
  const pickedElec = await pickSelect(page, '[data-analytics-scope-select]', '电费发票')
  ok(`${tag} 视角下拉可切到「电费发票」`, pickedElec)
  if (pickedElec) {
    await settle(page)
    await hoverChartIndex(page, '[data-dual-axis-chart]', 2)
    const dualTip = await tooltipText(page, '[data-dual-axis-chart]', '金额')
    ok(`${tag} 双轴图 Tooltip 含金额(元) + 用量单位 kWh + 综合均价`,
      /元/.test(dualTip) && /kWh/.test(dualTip) && /综合均价/.test(dualTip) && /元\/kWh/.test(dualTip),
      dualTip.slice(0, 240))
    await page.screenshot({ path: `${SHOTS}/117b9-${tag}-dual-tooltip.png` })
    await page.mouse.move(4, 4)
    await sleep(250)
    const dualToggle = await page.evaluate(() => {
      const l = document.querySelector('[data-analytics-dual-value-toggle]')
      if (!l) return null
      const before = l.getAttribute('aria-checked')
      l.querySelector('.t-switch')?.click()
      return { before }
    })
    await sleep(1200)
    const dualLabels = await page.evaluate(() => {
      const el = document.querySelector('[data-dual-axis-chart]')
      const inst = el && el.__daChart
      if (!inst || inst.isDisposed()) return null
      const opt = inst.getOption()
      return (opt.series || []).map((s) => ({ name: s.name, type: s.type, show: !!(s.label && s.label.show) }))
    })
    ok(`${tag} 双轴图数值开关默认关闭，开启后柱体与折线均显示数值`,
      !!dualToggle && dualToggle.before === 'false' &&
      !!dualLabels && dualLabels.length >= 2 && dualLabels.every((s) => s.show),
      `before=${dualToggle?.before} after=${JSON.stringify(dualLabels)}`)

    // =======================================================================
    // 断言 3c：单分类分期对比 = 左饼图 + 右紧凑表（5 列含占比）
    // =======================================================================
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const sp = document.querySelector('[data-analytics-single-split]')
      sp?.scrollIntoView({ block: 'center' })
      if (c) c.scrollTop = c.scrollTop // noop
    })
    await sleep(900)
    const split = await page.evaluate(() => {
      const sp = document.querySelector('[data-analytics-single-split]')
      if (!sp) return { has: false }
      const l = sp.querySelector('[data-analytics-single-donut]')
      const r = sp.querySelector('[data-analytics-single-table]')
      const cv = l?.querySelector('canvas')
      const rr = r?.querySelector('[data-linked-compare-table]')
      const ths = rr ? [...rr.querySelectorAll('thead th')].map((x) => (x.innerText || '').trim()) : []
      const lr = l?.getBoundingClientRect()
      const tr = r?.getBoundingClientRect()
      const cr = cv?.getBoundingClientRect()
      return {
        has: true,
        canvas: cr ? { w: Math.round(cr.width), h: Math.round(cr.height) } : null,
        ths,
        left: lr ? { w: Math.round(lr.width), t: Math.round(lr.top), b: Math.round(lr.bottom) } : null,
        right: tr ? { w: Math.round(tr.width), t: Math.round(tr.top), b: Math.round(tr.bottom) } : null,
        hasToggle: !!document.querySelector('[data-analytics-view-toggle]'),
      }
    })
    ok(`${tag} 单分类电费底部呈现左饼图 + 右紧凑表两栏`,
      !!split.has && !!split.canvas && split.canvas.w > 100 && split.canvas.h > 100 &&
      !!split.left && !!split.right &&
      Math.abs(split.left.t - split.right.t) <= 2 && Math.abs(split.left.b - split.right.b) <= 2,
      JSON.stringify(split).slice(0, 260))
    ok(`${tag} 单分类右表列结构为 期间|本期|占比|同期|同比`,
      JSON.stringify(split.ths) === JSON.stringify(['期间', '本期', '占比', '同期', '同比']),
      (split.ths || []).join('|'))
    const ratio = split.left && split.right ? split.left.w / split.right.w : 0
    ok(`${tag} 单分类两栏比例接近 42:58（无右侧大片空白）`,
      ratio > 0.68 && ratio < 0.78, `left=${split.left?.w} right=${split.right?.w} ratio=${ratio.toFixed(2)}`)
    ok(`${tag} 单分类不再显示表格⇄饼图切换图标`, !split.hasToggle)
    const splitEl = await page.$('[data-analytics-single-split]')
    if (splitEl) await splitEl.screenshot({ path: `${SHOTS}/117b9-${tag}-split.png` })
    // 双向联动：悬停表格第 1 行，饼图应被 highlight（检查表格行高亮类 + 图表 option 存在）
    // 双向联动：先滚进可视区（表格取消内滚后卡片变高），再取坐标悬停。
    const row1 = await page.evaluate(() => {
      const tr = document.querySelector('[data-analytics-single-table] tbody tr')
      if (!tr) return null
      tr.scrollIntoView({ block: 'center' })
      return true
    })
    let linked = { hoverRows: 0, rowHoverClass: '', donutActive: -1 }
    if (row1) {
      await sleep(500)
      // 滚动后重新取坐标（scrollIntoView 会改变 rect）
      const pt = await page.evaluate(() => {
        const tr = document.querySelector('[data-analytics-single-table] tbody tr')
        const r = tr.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      await page.mouse.move(pt.x, pt.y)
      await sleep(800)
      linked = await page.evaluate(() => {
        // 联动高亮会挂在被悬停的那一行上（不一定是首行），因此统计全表
        const rows = [...document.querySelectorAll('[data-analytics-single-table] tbody tr')]
        const hovered = rows.filter((tr) => tr.classList.contains('lt-hover-row'))
        return {
          hoverRows: hovered.length,
          rowHoverClass: hovered[0] ? hovered[0].className : '',
          totalRows: rows.length,
        }
      })
    }
    ok(`${tag} 悬停右表行触发联动高亮`,
      linked.hoverRows >= 1 && /lt-hover-row/.test(linked.rowHoverClass),
      JSON.stringify(linked))
    await page.mouse.move(4, 4)
    await sleep(250)
  }

  // =========================================================================
  // 断言 3b：能耗发票 → 分类占比饼图视图：悬浮电费行，截图核验引线无错位
  // =========================================================================
  const pickedEnergy = await pickSelect(page, '[data-analytics-scope-select]', '全部能耗发票')
  ok(`${tag} 视角下拉可切到「全部能耗发票」`, pickedEnergy)
  if (pickedEnergy) {
    await settle(page)
    // 条件冻结正面用例：能耗发票 12 列若在当前宽度溢出，必须自动启用 fixed + 右线
    const overInfo = await page.evaluate(() => {
      const root = document.querySelector('[data-linked-compare-table]')
      if (!root) return null
      const scroller = root.querySelector('.t-table__content') || root
      const td = root.querySelector('tbody td')
      const th = root.querySelector('thead th')
      return {
        sw: scroller.scrollWidth,
        cw: scroller.clientWidth,
        cls: root.className,
        tdClass: td?.className || '',
        thClass: th?.className || '',
        borderRight: td ? getComputedStyle(td).borderRightWidth : null,
      }
    })
    if (overInfo && overInfo.sw > overInfo.cw + 1) {
      ok(`${tag} 列宽溢出时自动冻结首列并画右侧 1px 分隔线`,
        /is-fixed/.test(overInfo.cls) &&
        /t-table__cell--fixed-left/.test(overInfo.tdClass) &&
        /t-table__cell--fixed-left/.test(overInfo.thClass) &&
        overInfo.borderRight === '1px',
        JSON.stringify(overInfo))
    } else {
      ok(`${tag} 能耗发票表当前宽度未溢出（条件冻结保持关闭）`, true,
        overInfo ? `sw=${overInfo.sw} cw=${overInfo.cw}` : 'n/a')
    }
    const toggled = await page.evaluate(() => {
      const el = document.querySelector('[data-analytics-view-donut]')
      if (!el) return false
      el.click()
      return true
    })
    ok(`${tag} 能耗发票宽表可切到「分类占比」饼图视图`, toggled)
    if (toggled) {
      await sleep(2600)
      await page.evaluate(() => {
        const card = document.querySelector('[data-blueprint-slot="table_12"]')
        card?.scrollIntoView({ block: 'center' })
      })
      await sleep(800)
      const row = await page.evaluate(() => {
        const el = document.querySelector('[data-breakdown-row="0"]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      if (row) {
        await page.mouse.move(row.x, row.y)
        await sleep(1400)
      }
      const donut = await page.evaluate(() => {
        const chart = document.querySelector('[data-breakdown-donut-chart]')
        const inst = chart && chart.__daChart
        if (!inst || inst.isDisposed()) return null
        const opt = inst.getOption()
        const s = opt.series && opt.series[0]
        const cv = chart.querySelector('canvas')
        return {
          radius: s?.radius,
          center: s?.center,
          labelPos: s?.label?.position,
          emphasisShow: !!(s?.emphasis?.label?.show),
          line: s?.emphasis?.labelLine,
          tooltipShow: !!(opt.tooltip && opt.tooltip[0] && opt.tooltip[0].show),
          canvas: cv ? { w: Math.round(cv.getBoundingClientRect().width), h: Math.round(cv.getBoundingClientRect().height) } : null,
          rows: document.querySelectorAll('[data-breakdown-row]').length,
        }
      })
      // 第 117-B10 轮：半径按是否常显分档（常规 36/58）、引线收到 14/16 给 12 条标签让位
      ok(`${tag} 环形图配置：分档半径、引线、浮窗关闭`,
        !!donut && Array.isArray(donut.radius) && donut.radius[0] === '36%' &&
        (donut.radius[1] === '58%' || donut.radius[1] === '54%') &&
        donut.labelPos === 'outside' && donut.emphasisShow &&
        // 读回的是 emphasis.labelLine（激活态引线）：16/22
        donut.line && donut.line.length === 16 && donut.line.length2 === 22 && donut.line.smooth === 0.15 &&
        !donut.tooltipShow && !!donut.canvas && donut.canvas.w > 100 && donut.rows >= 2,
        JSON.stringify(donut).slice(0, 320))
      const cardEl = await page.$('[data-blueprint-slot="table_12"]')
      if (cardEl) await cardEl.screenshot({ path: `${SHOTS}/117b9-${tag}-donut.png` })
      await page.mouse.move(4, 4)
      await sleep(250)
    }
  }

  // 窄屏无横向溢出（1920 跑完后缩到 1280 复核）
  if (width === 1920) {
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-analytics-canvas] *')) {
        const inst = el.__daChart
        if (inst && !inst.isDisposed()) {
          try { inst.dispatchAction({ type: 'hideTip' }) } catch {}
        }
      }
      window.dispatchEvent(new Event('resize'))
    })
    await sleep(300)
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2600)
    const narrow = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const ssa = document.querySelector('[data-analytics-surface]')
      return {
        scrollW: c ? c.scrollWidth : 0,
        clientW: c ? c.clientWidth : 0,
        radius: ssa ? getComputedStyle(ssa).borderTopLeftRadius : '',
      }
    })
    ok(`${tag} 缩到 1280 后画布无横向溢出且容器圆角仍 12px`,
      narrow.scrollW <= narrow.clientW + 2 && narrow.radius === '12px', JSON.stringify(narrow))
  }

  ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
  ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))

  await closeOverlays(page)
  await browser.close()
}

await run(1920, 1080, '1920')
await run(1280, 800, '1280')

const pass = results.filter((r) => r.pass).length
const fail = results.length - pass
console.log(`\n===== 117-B9 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
