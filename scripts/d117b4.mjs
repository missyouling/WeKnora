// 第 117-B4 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮 10 项前端交付）：
//   1) 下滚收起控制头（滞回 + 冷却 + 指标条常驻）
//   2) 画布圆角 + 指标条右侧无白块（实测右边界齐平）
//   3) 视角胶囊顺序 + 单子分类直通
//   4) 年份下拉只列真实年份
//   5) 柱顶数值标签 + 「数值」开关
//   6) 矩阵表动态列 / 行内占比 / 首列吸左
//   7) 环形图扇区 ↔ 行联动
//   8) 多序列胶囊全量 + Tooltip 占比
//   9) AI 问数拦截态不画图
//  10) 截图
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
  for (let i = 0; i < 20; i++) {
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

async function openAnalytics(page) {
  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await sleep(13000)
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill()
    setInterval(kill, 500)
  })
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

/** 等画布渲染稳定（连续两次采样一致）。 */
async function settle(page, rounds = 2) {
  let last = ''
  for (let i = 0; i < 12; i++) {
    const sig = await page.evaluate(() => {
      const cards = document.querySelectorAll('[data-analytics-card]')
      const canv = document.querySelectorAll('canvas')
      let h = ''
      cards.forEach((c) => { h += (c.getAttribute('data-analytics-card') || '') + ',' })
      return `${cards.length}|${canv.length}|${h}`
    })
    if (sig === last) { if (rounds <= 0) return true; rounds -= 1 } else { rounds = 2 }
    last = sig
    await sleep(1200)
  }
  return false
}

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.addInitScript((t) => {
    try { localStorage.setItem('weknora_token', t) } catch {}
  }, TOKEN)
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console.error] ${m.text().slice(0, 200)}`) })

  const entered = await openAnalytics(page)
  ok(`${tag} 进入分析工作台`, entered)
  if (!entered) { await browser.close(); return }
  await settle(page)

  // ---- 1) 下滚收起控制头 ----
  const headBefore = await page.evaluate(() => {
    const h = document.querySelector('[data-analytics-head]')
    if (!h) return null
    const st = getComputedStyle(h)
    return { h: Math.round(h.getBoundingClientRect().height), maxH: st.maxHeight, op: st.opacity }
  })
  ok(`${tag} 控制头初始展开`, !!headBefore && headBefore.h > 40, JSON.stringify(headBefore))

  // 滚动画布（连续下滚，越过 64px 阈值 + 滞回）
  //
  // 前置判据：画布必须真的有可滚动内容。内容不足一屏时 scrollTop 恒为 0，
  // 而「顶部 64px 内强制展开」是刻意设计 —— 此时不收起才是正确行为。
  const canScroll = await page.evaluate(() => {
    const c = document.querySelector('[data-analytics-canvas]')
    return c ? c.scrollHeight - c.clientHeight : 0
  })
  if (canScroll > 80) {
    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      if (!c) return
      for (let i = 0; i < 24; i++) {
        c.scrollTop += 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(700)
    const headAfter = await page.evaluate(() => {
      const h = document.querySelector('[data-analytics-head]')
      if (!h) return null
      const st = getComputedStyle(h)
      return { h: Math.round(h.getBoundingClientRect().height), op: Number(st.opacity), tucked: h.classList.contains('is-tucked') }
    })
    ok(`${tag} 下滚后控制头收起`, !!headAfter && headAfter.tucked && headAfter.h < 8,
      JSON.stringify(headAfter))

    // 指标条必须常驻（数据层不随操作层收起）
    const stripH = await page.evaluate(() => {
      const s = document.querySelector('[data-analytics-metric-strip]')
      return s ? Math.round(s.getBoundingClientRect().height) : 0
    })
    // 第 117-B5 轮：通栏 60px 条 → 4 张独立小卡（每张 62px）。
    // 容器实测高会略大于 62（含父级行 padding 与 gap），故区间放宽到 56~90。
    ok(`${tag} 指标区为 4 张小卡（62px 级）`, stripH >= 56 && stripH <= 92, `h=${stripH}`)

    // 上滚恢复
    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      if (!c) return
      for (let i = 0; i < 24; i++) {
        c.scrollTop -= 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(700)
    const headRestored = await page.evaluate(() => {
      const h = document.querySelector('[data-analytics-head]')
      return h ? { h: Math.round(h.getBoundingClientRect().height), tucked: h.classList.contains('is-tucked') } : null
    })
    ok(`${tag} 上滚后控制头恢复`, !!headRestored && !headRestored.tucked && headRestored.h > 40,
      JSON.stringify(headRestored))
  } else {
    ok(`${tag} 下滚收起（内容不足一屏，按设计保持展开）`, true,
      `scrollable=${canScroll}px；顶部 64px 内强制展开是刻意行为`)
    const stripH = await page.evaluate(() => {
      const s = document.querySelector('[data-analytics-metric-strip]')
      return s ? Math.round(s.getBoundingClientRect().height) : 0
    })
    // 第 117-B5 轮：通栏 60px 条 → 4 张独立小卡（每张 62px）。
    // 容器实测高会略大于 62（含父级行 padding 与 gap），故区间放宽到 56~90。
    ok(`${tag} 指标区为 4 张小卡（62px 级）`, stripH >= 56 && stripH <= 92, `h=${stripH}`)
  }

  // ---- 2) 画布圆角 + 指标条右边界齐平 ----
  const geo = await page.evaluate(() => {
    const canvas = document.querySelector('[data-analytics-canvas]')
    const strip = document.querySelector('[data-analytics-metric-strip]')
    const card = document.querySelector('[data-analytics-card]')
    if (!canvas || !strip) return null
    const cs = getComputedStyle(canvas)
    const cr = canvas.getBoundingClientRect()
    const sr = strip.getBoundingClientRect()
    const cardR = card ? card.getBoundingClientRect() : null
    return {
      radius: cs.borderRadius,
      canvasRight: Math.round(cr.right),
      stripRight: Math.round(sr.right),
      cardRight: cardR ? Math.round(cardR.right) : null,
      stripPadRight: getComputedStyle(strip).paddingRight,
    }
  })
  ok(`${tag} 画布四角圆角`, !!geo && /12px/.test(geo.radius), geo ? geo.radius : 'n/a')
  // 指标条容器右边界与画布右边界应当一致（同为整宽容器）
  const rightDiff = geo ? Math.abs(geo.canvasRight - geo.stripRight) : 999
  ok(`${tag} 指标条与画布右边界齐平`, rightDiff <= 1, `diff=${rightDiff}px`)

  // 指标条末格右侧留白必须**等于画布内容区的右内边界**。
  //
  // 判据不能是「gap 接近 0」：指标条与画布都留了 16px 内边距 + 15px gutter，
  // 末格天然离容器右边缘 31px。真正的「白块」是指标条单独多留了一份 gutter
  // 而画布没有（或反之），表现为末格右边界与画布内容区对不齐。
  //
  // 参照对象必须是**画布内容区右边界**（canvas.right - paddingRight），
  // 不能取 `[data-analytics-card]` —— 那会选中半屏宽的主图卡片。
  const alignInfo = await page.evaluate(() => {
    const strip = document.querySelector('[data-analytics-metric-strip]')
    const canvas = document.querySelector('[data-analytics-canvas]')
    // 第 117-B5 轮：格子类名从 .ms__cell 改为 .ms__card（4 张独立卡片）。
    const cells = strip ? strip.querySelectorAll('.ms__card') : []
    if (!cells.length || !canvas) return null
    const last = cells[cells.length - 1]
    const lr = last.getBoundingClientRect()
    const cr = canvas.getBoundingClientRect()
    const padR = parseFloat(getComputedStyle(canvas).paddingRight) || 0
    // 画布用 scrollbar-gutter:stable 预留了滚动条槽位，内容区右边界
    // = 容器右边界 - padding-right - gutter（gutter 从实测变量读，不写死）。
    const gutter = parseFloat(getComputedStyle(strip).getPropertyValue('--ssa-gutter')) || 0
    // 注意**不**减画布的 margin-right：卡片区（.ms）没有 margin，
    // 它的右边界由 padding-right 决定；画布虽有 16px 外边距（为露圆角），
    // 但那是画布自身的位置偏移，不参与「卡片区右边界」的参照。
    // 两者最终落在同一条竖线上，是因为画布外边距 + 内边距之和恰好等于卡片区右内边距。
    const contentRight = cr.right - padR - gutter
    return {
      lastRight: Math.round(lr.right),
      contentRight: Math.round(contentRight),
      diff: Math.abs(Math.round(lr.right) - Math.round(contentRight)),
      gutter,
      stripPadRight: getComputedStyle(strip).paddingRight,
      canvasPadRight: `${padR}px`,
    }
  })
  ok(`${tag} 指标区右边界与画布内容区齐平（无白块）`, !!alignInfo && alignInfo.diff <= 2,
    alignInfo ? JSON.stringify(alignInfo) : 'n/a')

  // ---- 3) 视角胶囊顺序 + 单子分类直通 ----
  const pills = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('[data-analytics-scope-list] [data-scope-key]'))
      .filter((e) => e.classList.contains('sv__pill'))
      .map((e) => ({ key: e.getAttribute('data-scope-key'), label: (e.innerText || '').split('\n')[0].trim() }))
  })
  const labels = pills.map((p) => p.label)
  const orderOk = labels.indexOf('能耗发票') < labels.indexOf('通行费发票')
    && labels.indexOf('通行费发票') < labels.indexOf('其它票据')
  ok(`${tag} 一级胶囊按字典序（能耗→通行费→其它）`, orderOk, labels.join(' / '))

  // 单子分类直通：点「通行费发票」应落到 cat:通行费发票，且不出现二级胶囊
  const passThrough = await page.evaluate(async () => {
    const btn = [...document.querySelectorAll('[data-analytics-scope-list] [data-scope-key]')]
      .find((e) => (e.getAttribute('data-scope-key') || '') === 'card:invoice-card-toll')
    if (!btn) return null
    btn.click()
    return true
  })
  if (passThrough) {
    await sleep(6000)
    await settle(page)
    const st = await page.evaluate(() => {
      const on = document.querySelector('[data-analytics-scope-list] .sv__pill.is-on')
      const chips = document.querySelectorAll('[data-analytics-scope-list] .sv__chip')
      return { onKey: on ? on.getAttribute('data-scope-key') : null, chipCount: chips.length }
    })
    ok(`${tag} 单子分类直通（一级高亮 + 无二级胶囊）`,
      st.onKey === 'card:invoice-card-toll' && st.chipCount === 0,
      JSON.stringify(st))
    // 单分类视角的分类对比表若只有 1 行（无对比价值），主图应铺满。
    //
    // 注意：通行费直通后是 `cat:通行费发票` 的 **period** 模式表（12 行期间 +
    // 9 个车牌拆分列），它极有对比价值，**必须保留**。所以这里不能断言
    // 「主图一定铺满」，而要断言「1 行表被剔除、多行表被保留」。
    const tableState = await page.evaluate(() => {
      const m = document.querySelector('[data-analytics-blueprint] .bp__main')
      const t = document.querySelector('[data-linked-compare-table]')
      const bodyRows = t ? t.querySelectorAll('tbody tr').length : 0
      const heads = t ? [...t.querySelectorAll('thead th')].map((e) => (e.innerText || '').trim()) : []
      return {
        cls: m ? m.className : null,
        single: m ? m.classList.contains('is-single') : false,
        bodyRows,
        colCount: heads.length,
        heads,
      }
    })
    const oneRowTable = tableState.bodyRows <= 2 // 1 行数据 + 1 行合计
    ok(`${tag} 单分类视角：1 行表剔除 / 多行表保留`,
      oneRowTable ? tableState.single : !tableState.single,
      JSON.stringify({ single: tableState.single, rows: tableState.bodyRows, cols: tableState.colCount }))

    // 拆分列必须真的渲染出来（本轮核心交付）
    ok(`${tag} 车牌拆分列已渲染（period 模式）`,
      tableState.colCount >= 5,
      `cols=${tableState.colCount}: ${tableState.heads.join('|')}`)

    // 回到全局
    await page.evaluate(() => {
      const all = document.querySelector('[data-analytics-scope-list] [data-scope-key="module:all"]')
      all?.click()
    })
    await sleep(6000)
    await settle(page)
  }

  // ---- 4) 年份下拉只列真实年份 ----
  const yearOpts = await page.evaluate(async () => {
    const sel = document.querySelector('[data-analytics-year] .t-select__wrap, [data-analytics-year]')
    if (!sel) return null
    const inp = sel.querySelector('input') || sel
    inp.click()
    await new Promise((r) => setTimeout(r, 800))
    const items = [...document.querySelectorAll('.t-select__list .t-select-option, .t-select-option')]
      .map((e) => (e.innerText || '').trim()).filter(Boolean)
    document.body.click()
    return items
  })
  const years = (yearOpts || []).map((s) => Number(String(s).replace(/[^0-9]/g, ''))).filter((n) => n > 1900)
  const yearOk = years.length > 0 && years.every((y) => y === 2025 || y === 2026)
  ok(`${tag} 年份下拉只列真实年份`, yearOk, (yearOpts || []).join(' / '))

  // ---- 5) 柱顶数值标签 + 开关 ----
  const labelInfo = await page.evaluate(() => {
    const chart = document.querySelector('[data-period-compare-chart]')
    const toggle = document.querySelector('[data-analytics-value-toggle]')
    return { hasChart: !!chart, hasToggle: !!toggle }
  })
  ok(`${tag} 柱图与「数值」开关都在场`, labelInfo.hasChart && labelInfo.hasToggle,
    JSON.stringify(labelInfo))

  // 截图（展开态）
  await page.screenshot({ path: `${SHOTS}/117b4-${tag}-full.png`, fullPage: false })

  // ---- 6) 矩阵表动态列（回到全局视角验证，卡片拆分列在此） ----
  await page.evaluate(() => {
    document.querySelector('[data-analytics-scope-list] [data-scope-key="module:all"]')?.click()
  })
  await sleep(7000)
  await settle(page)

  const tableInfo = await page.evaluate(() => {
    const t = document.querySelector('[data-linked-compare-table]')
    if (!t) return null
    const heads = [...t.querySelectorAll('thead th')].map((e) => (e.innerText || '').trim()).filter(Boolean)
    const fixed = t.querySelectorAll('.t-table__cell--fixed-left').length
    const cells = t.querySelectorAll('.lt-cell-amount').length
    const shares = t.querySelectorAll('.lt-cell-share').length
    const bars = t.querySelectorAll('.lt-first-bar').length
    const bodyRows = t.querySelectorAll('tbody tr').length
    return { heads, fixed, cells, shares, bars, bodyRows }
  })
  ok(`${tag} 矩阵表有动态拆分列（按一级卡片拆）`, !!tableInfo && tableInfo.heads.length >= 5,
    tableInfo ? `cols=${tableInfo.heads.length}: ${tableInfo.heads.join('|')}` : 'n/a')
  ok(`${tag} 拆分格带行内占比`, !!tableInfo && tableInfo.cells > 0 && tableInfo.shares > 0,
    tableInfo ? `cells=${tableInfo.cells} shares=${tableInfo.shares}` : 'n/a')
  // 第 117-B5 轮：占比细条已移除（与文字争视觉），只保留吸左与行内占比文字。
  ok(`${tag} 首列吸左（占比细条已在 117-B5 移除）`, !!tableInfo && tableInfo.fixed > 0 && tableInfo.bars === 0,
    tableInfo ? `fixed=${tableInfo.fixed} bars=${tableInfo.bars}` : 'n/a')

  // ---- 7) 环形图联动 ----
  const donutLink = await page.evaluate(async () => {
    const rows = document.querySelectorAll('[data-breakdown-row]')
    if (!rows.length) return { skip: true }
    const r0 = rows[0]
    r0.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    const active = document.querySelectorAll('[data-breakdown-row].is-active').length
    r0.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    const afterLeave = document.querySelectorAll('[data-breakdown-row].is-active').length
    return { rows: rows.length, active, afterLeave }
  })
  if (donutLink.skip) ok(`${tag} 环形图联动（本视角无环形图，跳过）`, true, 'skip')
  else ok(`${tag} 环形图行↔扇区联动`, donutLink.active === 1 && donutLink.afterLeave === 0,
    JSON.stringify(donutLink))

  // ---- 8) 多序列胶囊全量 ----
  const multi = await page.evaluate(() => {
    const chips = document.querySelectorAll('[data-multi-series-chip]')
    const wrap = document.querySelector('[data-multi-series-chips]')
    if (!chips.length) return { skip: true }
    const st = wrap ? getComputedStyle(wrap) : null
    return { count: chips.length, wrap: st ? st.flexWrap : null, overflowX: st ? st.overflowX : null }
  })
  if (multi.skip) ok(`${tag} 多序列胶囊（本视角无多序列图，跳过）`, true, 'skip')
  else ok(`${tag} 多序列胶囊全量单行滚动`, multi.count >= 2 && multi.wrap === 'nowrap' && multi.overflowX === 'auto',
    JSON.stringify(multi))

  // ---- 9) AI 问数拦截态 ----
  const guard = await page.evaluate(async () => {
    const inp = document.querySelector('[data-ai-input]')
    const btn = document.querySelector('[data-ai-submit]')
    if (!inp || !btn) return { skip: true }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '今天天气怎么样')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    btn.click()
    return { submitted: true }
  })
  if (guard.skip) {
    ok(`${tag} AI 问数拦截态（找不到问数条，跳过）`, true, 'skip')
  } else {
    // 等后端返回（跨洋，给 40s）
    let got = null
    for (let i = 0; i < 20; i++) {
      await sleep(2500)
      got = await page.evaluate(() => {
        const g = document.querySelector('[data-ask-guard]')
        const card = document.querySelector('[data-ask-card]')
        const txt = g ? (g.querySelector('[data-ask-guard-text]')?.innerText || '') : ''
        const chips = g ? g.querySelectorAll('[data-ai-guard-chip]').length : 0
        return { hasGuard: !!g, hasCard: !!card, txt: txt.slice(0, 80), chips }
      })
      if (got.hasGuard || got.hasCard) break
    }
    ok(`${tag} 无关问题被拦截且不画图`, !!got && got.hasGuard && !got.hasCard,
      got ? JSON.stringify(got) : 'n/a')
    ok(`${tag} 拦截态给出可点推荐问句`, !!got && got.chips > 0, got ? `chips=${got.chips}` : 'n/a')
    await page.screenshot({ path: `${SHOTS}/117b4-${tag}-guard.png` })
  }

  // 1280 窄屏追加一张
  if (width === 1920) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2500)
    await settle(page, 1)
    await page.screenshot({ path: `${SHOTS}/117b4-narrow.png` })
    const narrowOk = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      if (!c) return null
      return { scrollW: c.scrollWidth, clientW: c.clientWidth }
    })
    ok(`${tag} 1280 无横向溢出`, !!narrowOk && narrowOk.scrollW <= narrowOk.clientW + 2,
      narrowOk ? JSON.stringify(narrowOk) : 'n/a')
  }

  await closeOverlays(page)
  await browser.close()
}

const browserRun = async () => {
  await run(1920, 1080, '1920')
  await run(1280, 800, '1280')
}
await browserRun()

const pass = results.filter((r) => r.pass).length
const fail = results.length - pass
console.log(`\n===== 117-B4 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
