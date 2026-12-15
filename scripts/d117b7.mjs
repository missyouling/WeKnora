// 第 117-B7 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §三.2）：
//   1) 顶部瘦身 + 三线对齐 + 全圆角 + 指标卡 hover
//   2) 宽表 12 列全宽 + 零首列重叠 + 饼/表双图标切换
//   3) 柱状图无十字横线与 Y 轴坐标块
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

/** 打开视角下拉并选中某个文本的选项（真实鼠标点击，TDesign 需要）。 */
async function pickScope(page, optionText) {
  const box = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-scope-select]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(700)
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

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  await page.addInitScript((t) => {
    try { localStorage.setItem('weknora_token', t) } catch {}
  }, TOKEN)
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console.error] ${m.text().slice(0, 180)}`) })
  page.on('pageerror', (e) => console.log(`  [pageerror] ${(e && (e.stack || e.message)) ? String(e.stack || e.message).slice(0, 400) : String(e)}`))

  const entered = await openAnalytics(page)
  ok(`${tag} 进入分析工作台`, entered)
  if (!entered) { await browser.close(); return }
  await settle(page)

  // =========================================================================
  // 断言 1：顶部瘦身 + 三线对齐 + 全圆角 + 指标卡 hover
  // =========================================================================

  const slim = await page.evaluate(() => {
    const allBtnTexts = [...document.querySelectorAll('[data-analytics-workspace] button')]
      .map((b) => (b.innerText || '').trim())
    const rightBtns = [...document.querySelectorAll('[data-analytics-filter-bar] .fb__right button')]
      .map((b) => (b.innerText || '').trim())
    return {
      hasAiBar: !!document.querySelector('[data-ai-input], [data-ask-card], [data-analytics-ai-bar]'),
      hasAiPlan: allBtnTexts.some((t) => t.includes('AI 规划')),
      hasExport: allBtnTexts.some((t) => t === '导出'),
      hasScopeRow: !!document.querySelector('.ssa__scope-row, [data-analytics-scope-list], [data-analytics-scope-bar]'),
      hasScopeSelect: !!document.querySelector('[data-analytics-filter-bar] [data-analytics-scope-select]'),
      rightBtns,
    }
  })
  ok(`${tag} 无 AI 问数条`, !slim.hasAiBar, `hasAiBar=${slim.hasAiBar}`)
  ok(`${tag} 无「AI 规划」「导出」按钮`, !slim.hasAiPlan && !slim.hasExport,
    `aiPlan=${slim.hasAiPlan} export=${slim.hasExport}`)
  ok(`${tag} 无顶部视角胶囊整行`, !slim.hasScopeRow, `hasScopeRow=${slim.hasScopeRow}`)
  ok(`${tag} 工具栏左侧存在视角分组下拉`, slim.hasScopeSelect)
  ok(`${tag} 工具栏右侧仅「打印 / 生成报告」`,
    slim.rightBtns.length === 2 && slim.rightBtns[0] === '打印' && slim.rightBtns[1] === '生成报告',
    JSON.stringify(slim.rightBtns))

  // 工具栏内顺序：视角下拉在最左（在粒度之前）
  const order = await page.evaluate(() => {
    const el = (s) => document.querySelector(s)
    const l = (s) => { const e = el(s); return e ? Math.round(e.getBoundingClientRect().left) : -1 }
    return { scope: l('[data-analytics-scope-select]'), gran: l('[data-analytics-granularity]') }
  })
  ok(`${tag} 视角下拉在工具栏最左侧（粒度之前）`,
    order.scope > 0 && order.scope < order.gran, JSON.stringify(order))

  // 全圆角 + 对齐
  const geo = await page.evaluate(() => {
    const ssa = document.querySelector('.ssa')
    const cards = [...document.querySelectorAll('[data-analytics-metric-strip] .ms__card')]
    const fb = document.querySelector('[data-analytics-filter-bar]')
    const canvasCards = [...document.querySelectorAll('[data-analytics-canvas] [data-analytics-card]')]
    const rect = (el) => { const r = el.getBoundingClientRect(); return { l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height) } }
    const first = cards[0], last = cards[cards.length - 1]
    return {
      radiusTL: getComputedStyle(ssa).borderTopLeftRadius,
      radiusTR: getComputedStyle(ssa).borderTopRightRadius,
      radiusBL: getComputedStyle(ssa).borderBottomLeftRadius,
      radiusBR: getComputedStyle(ssa).borderBottomRightRadius,
      cardCount: cards.length,
      cardH: first ? Math.round(first.getBoundingClientRect().height) : null,
      cardFirst: first ? rect(first) : null,
      cardLast: last ? rect(last) : null,
      fb: fb ? rect(fb) : null,
      canvasFirst: canvasCards[0] ? rect(canvasCards[0]) : null,
      canvasLast: canvasCards[canvasCards.length - 1] ? rect(canvasCards[canvasCards.length - 1]) : null,
    }
  })
  const radiusOk = ['radiusTL', 'radiusTR', 'radiusBL', 'radiusBR'].every((k) => parseFloat(geo[k]) >= 10)
  ok(`${tag} 外层灰底容器四角圆角 > 0`, radiusOk,
    `${geo.radiusTL}/${geo.radiusTR}/${geo.radiusBL}/${geo.radiusBR}`)
  ok(`${tag} 4 张指标小卡 56px`, geo.cardCount === 4 && geo.cardH === 56,
    `count=${geo.cardCount} h=${geo.cardH}`)

  const alignOk = (() => {
    if (!geo.cardFirst || !geo.fb || !geo.canvasFirst) return false
    const lefts = [geo.cardFirst.l, geo.fb.l, geo.canvasFirst.l]
    const rights = [geo.cardLast.r, geo.fb.r, geo.canvasLast.r]
    return Math.max(...lefts) - Math.min(...lefts) <= 4 && Math.max(...rights) - Math.min(...rights) <= 4
  })()
  ok(`${tag} 指标卡 / 工具栏 / 卡片三线左右边界对齐（<=4px）`, alignOk,
    `L=${geo.cardFirst?.l}/${geo.fb?.l}/${geo.canvasFirst?.l} R=${geo.cardLast?.r}/${geo.fb?.r}/${geo.canvasLast?.r}`)

  // 悬停「异常核查」卡片 → 边框转品牌绿
  const hoverBox = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-metric-strip] [data-metric-cell="exception"]')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (hoverBox) {
    await page.mouse.move(hoverBox.x, hoverBox.y)
    await sleep(450)
    const hov = await page.evaluate(() => {
      const el = document.querySelector('[data-analytics-metric-strip] [data-metric-cell="exception"]')
      const probe = document.createElement('div')
      probe.style.color = 'var(--td-brand-color)'
      document.body.appendChild(probe)
      const brand = getComputedStyle(probe).color
      probe.remove()
      return {
        border: getComputedStyle(el).borderTopColor,
        brand,
        transform: getComputedStyle(el).transform,
        disabled: el.disabled === true,
      }
    })
    const pass = hov.disabled ? hov.border !== hov.brand : hov.border === hov.brand
    ok(`${tag} 悬停异常核查卡片：边框转品牌绿`, pass,
      JSON.stringify(hov))
    await page.mouse.move(4, 4)
    await page.mouse.move(6, 6)
    await sleep(320)
  } else {
    ok(`${tag} 悬停异常核查卡片（找不到卡片）`, false)
  }

  await page.screenshot({ path: `${SHOTS}/117b7-${tag}-full.png` })

  // =========================================================================
  // 断言 2：宽表 12 列全宽 + 零首列重叠 + 饼/表双图标切换
  // =========================================================================

  const wideInfo = await page.evaluate(() => {
    const wide = document.querySelector('[data-blueprint-slot="table_12"]')
    const grid = document.querySelector('[data-blueprint-grid]')
    const cells = [...document.querySelectorAll('[data-blueprint-grid] .bp__cell')]
    const lt = document.querySelector('.lt')
    const table = document.querySelector('[data-linked-compare-table] table')
    const ths = [...document.querySelectorAll('[data-linked-compare-table] thead th')]
    const inners = [...document.querySelectorAll('[data-linked-compare-table] thead th .t-table__th-cell-inner')]
    const firstTh = ths[0]
    const firstTd = document.querySelector('[data-linked-compare-table] tbody td')
    const cs = (el) => el ? getComputedStyle(el) : null
    return {
      wideW: wide ? Math.round(wide.getBoundingClientRect().width) : 0,
      gridW: grid ? Math.round(grid.getBoundingClientRect().width) : 0,
      cellSumW: cells.length >= 2
        ? Math.round(cells[0].getBoundingClientRect().width + cells[1].getBoundingClientRect().width + 12)
        : 0,
      thCount: ths.length,
      headTexts: ths.map((th) => (th.innerText || '').trim()),
      // 表头是否被截断（scrollWidth > clientWidth 即为省略号）
      truncated: inners.filter((e) => e.scrollWidth > e.clientWidth + 1).length,
      ltScrollW: lt ? lt.scrollWidth : 0,
      ltClientW: lt ? lt.clientWidth : 0,
      tableW: table ? Math.round(table.getBoundingClientRect().width) : 0,
      thBg: firstTh ? cs(firstTh).backgroundColor : null,
      thZ: firstTh ? cs(firstTh).zIndex : null,
      tdBg: firstTd ? cs(firstTd).backgroundColor : null,
      tdZ: firstTd ? cs(firstTd).zIndex : null,
      tdBorderR: firstTd ? cs(firstTd).borderRightWidth : null,
    }
  })
  const widthOk = Math.abs(wideInfo.wideW - wideInfo.gridW) <= 4 &&
    Math.abs(wideInfo.wideW - wideInfo.cellSumW) <= 4
  ok(`${tag} 宽表独占整行（12 列全宽）`, widthOk,
    `wide=${wideInfo.wideW} grid=${wideInfo.gridW} 6+6+gap=${wideInfo.cellSumW}`)
  ok(`${tag} 宽表列完整无截断（表头无省略号）`,
    wideInfo.truncated === 0 && wideInfo.thCount >= 8,
    `cols=${wideInfo.thCount} truncated=${wideInfo.truncated} heads=${wideInfo.headTexts.join('|').slice(0, 120)}`)
  const opaque = (c) => !!c && !/rgba\(\s*0,\s*0,\s*0,\s*0\s*\)|transparent/.test(c)
  ok(`${tag} 吸左首列实体底色 + z-index>=3 + 右侧细线（无穿透）`,
    opaque(wideInfo.thBg) && opaque(wideInfo.tdBg) &&
    Number(wideInfo.thZ) >= 3 && Number(wideInfo.tdZ) >= 3 && parseFloat(wideInfo.tdBorderR) >= 1,
    `bg=${wideInfo.tdBg} z=${wideInfo.tdZ} border=${wideInfo.tdBorderR}`)
  ok(`${tag} 宽表无需横向滚动即可看全`, wideInfo.ltScrollW <= wideInfo.ltClientW + 2,
    `sw=${wideInfo.ltScrollW} cw=${wideInfo.ltClientW}`)

  // 切到「能耗发票」再验一次（4 个子分类 → 列更多）
  const picked = await pickScope(page, '全部能耗发票')
  ok(`${tag} 视角分组下拉可切换到「能耗发票」`, picked)
  if (picked) {
    await settle(page)
    const info2 = await page.evaluate(() => {
      const wide = document.querySelector('[data-blueprint-slot="table_12"]')
      const grid = document.querySelector('[data-blueprint-grid]')
      const ths = [...document.querySelectorAll('[data-linked-compare-table] thead th')]
      const inners = [...document.querySelectorAll('[data-linked-compare-table] thead th .t-table__th-cell-inner')]
      const lt = document.querySelector('.lt')
      return {
        wideW: wide ? Math.round(wide.getBoundingClientRect().width) : 0,
        gridW: grid ? Math.round(grid.getBoundingClientRect().width) : 0,
        thCount: ths.length,
        truncated: inners.filter((e) => e.scrollWidth > e.clientWidth + 1).length,
        texts: ths.map((th) => (th.innerText || '').trim()),
        sw: lt ? lt.scrollWidth : 0, cw: lt ? lt.clientWidth : 0,
      }
    })
    ok(`${tag} 能耗发票视角宽表仍整行全宽`,
      Math.abs(info2.wideW - info2.gridW) <= 4,
      `wide=${info2.wideW} grid=${info2.gridW}`)
    ok(`${tag} 能耗发票视角列完整（无省略号）`,
      info2.truncated === 0 && info2.thCount >= 10,
      `cols=${info2.thCount} truncated=${info2.truncated} heads=${info2.texts.join('|').slice(0, 140)}`)
  }

  // 切回全局
  await pickScope(page, '全局总览')
  await settle(page)

  // 饼/表双图标切换
  const toggleInfo = await page.evaluate(() => {
    const box = document.querySelector('[data-analytics-view-toggle]')
    const t = document.querySelector('[data-analytics-view-table]')
    const d = document.querySelector('[data-analytics-view-donut]')
    return {
      has: !!box,
      hasTable: !!t, hasDonut: !!d,
      tableTitle: t ? t.getAttribute('title') : null,
      donutTitle: d ? d.getAttribute('title') : null,
      // 默认表格视图：表格在、饼图不在
      defaultTable: !!document.querySelector('[data-linked-compare-table]'),
      defaultDonut: !!document.querySelector('[data-breakdown-donut-chart]'),
      donutActive: d ? d.className.includes('is-on') : null,
      tableActive: t ? t.className.includes('is-on') : null,
    }
  })
  ok(`${tag} 宽表卡右上角有「饼图 / 表格」双图标切换`,
    toggleInfo.has && toggleInfo.hasTable && toggleInfo.hasDonut &&
    toggleInfo.tableTitle === '表格视图' && toggleInfo.donutTitle === '饼图视图',
    JSON.stringify(toggleInfo))
  ok(`${tag} 默认展示表格视图`, toggleInfo.defaultTable && !toggleInfo.defaultDonut && toggleInfo.tableActive === true)

  // 点饼图图标
  const donutBtn = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-view-donut]')
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  await page.mouse.click(donutBtn.x, donutBtn.y)
  await sleep(1800)

  const donutView = await page.evaluate(() => {
    const chart = document.querySelector('[data-breakdown-donut-chart]')
    const canvas = chart ? chart.querySelector('canvas') : null
    const head = document.querySelector('[data-breakdown-head]')
    const rows = [...document.querySelectorAll('[data-breakdown-row]')]
    return {
      hasDonut: !!chart,
      canvasW: canvas ? Math.round(canvas.getBoundingClientRect().width) : 0,
      canvasH: canvas ? Math.round(canvas.getBoundingClientRect().height) : 0,
      chartW: chart ? Math.round(chart.getBoundingClientRect().width) : 0,
      headText: head ? (head.innerText || '').replace(/\s+/g, ' ').trim() : '',
      rowCount: rows.length,
      tableGone: !document.querySelector('[data-linked-compare-table]'),
    }
  })
  ok(`${tag} 点饼图图标切换为环形图视图节点`, donutView.hasDonut && donutView.tableGone,
    JSON.stringify(donutView).slice(0, 200))
  ok(`${tag} 饼图 canvas 尺寸饱满`,
    donutView.canvasW >= 240 && donutView.canvasH >= 180,
    `canvas=${donutView.canvasW}x${donutView.canvasH} chartW=${donutView.chartW}`)
  ok(`${tag} 右侧列表有「分类 / 金额 / 占比」表头`,
    /分类/.test(donutView.headText) && /金额/.test(donutView.headText) && /占比/.test(donutView.headText),
    donutView.headText)

  // 悬停某分类行 → 不应出现 ECharts 浮动 Tooltip
  const rowBox = await page.evaluate(() => {
    const rows = document.querySelectorAll('[data-breakdown-row]')
    if (!rows.length) return null
    const target = rows[Math.min(1, rows.length - 1)]
    const r = target.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (rowBox) {
    await page.mouse.move(rowBox.x, rowBox.y)
    await sleep(900)
    const tip = await page.evaluate(() => {
      // ECharts 的 tooltip 是挂在图表容器内的绝对定位 div（内含 <br>）
      const hits = [...document.querySelectorAll('div')].filter((d) => {
        const st = getComputedStyle(d)
        return (st.position === 'absolute' || st.position === 'fixed') &&
          st.display !== 'none' && st.visibility !== 'hidden' &&
          d.style.zIndex && d.querySelector('br') && (d.innerText || '').trim().length > 0
      })
      return { count: hits.length, sample: hits[0] ? (hits[0].innerText || '').slice(0, 60) : '' }
    })
    ok(`${tag} 悬浮分类行不出现浮动 Tooltip`, tip.count === 0, JSON.stringify(tip))
    await page.mouse.move(4, 4)
    await page.mouse.move(6, 6)
    await sleep(320)
  } else {
    ok(`${tag} 悬浮分类行（无分类行可悬停）`, false)
  }

  await page.screenshot({ path: `${SHOTS}/117b7-${tag}-donut.png` })

  // 点表格图标切回
  const tableBtn = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-view-table]')
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  await page.mouse.click(tableBtn.x, tableBtn.y)
  await sleep(1600)
  const backToTable = await page.evaluate(() => ({
    table: !!document.querySelector('[data-linked-compare-table]'),
    donut: !!document.querySelector('[data-breakdown-donut-chart]'),
  }))
  ok(`${tag} 点表格图标顺畅切回宽表`, backToTable.table && !backToTable.donut, JSON.stringify(backToTable))

  // =========================================================================
  // 断言 3：柱状图无十字横线与 Y 轴坐标块
  // =========================================================================

  const chartChecks = [
    ['月度支出走势', '[data-period-compare-chart]', 'shadow'],
    ['用量与金额', '[data-blueprint-slot="aux_right_6"] [data-dual-axis-chart], [data-blueprint-grid] .bp__cell:nth-child(2) canvas', 'shadow'],
  ]
  for (const [name, sel, wantType] of chartChecks) {
    const box = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return null
      // 若是 canvas 选择器，取其父容器用来读 option
      const host = el.tagName === 'CANVAS' ? el.parentElement : el
      const r = host.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), hasInst: !!host.__daChart }
    }, sel)
    if (!box) { ok(`${tag} ${name} 图表定位`, false, sel); continue }
    await page.mouse.move(box.x, box.y)
    await sleep(1000)
    const info = await page.evaluate((s) => {
      const el = document.querySelector(s)
      const host = el.tagName === 'CANVAS' ? el.parentElement : el
      const inst = host.__daChart
      let option = null
      try { option = inst ? inst.getOption() : null } catch { option = null }
      const tip = host.querySelector('div[style*="position: absolute"]')
      const tipText = tip ? (tip.innerText || '').trim() : ''
      const yAxes = option ? (Array.isArray(option.yAxis) ? option.yAxis : [option.yAxis]) : []
      const tls = option ? (Array.isArray(option.tooltip) ? option.tooltip : [option.tooltip]) : []
      return {
        hasOption: !!option,
        pointerType: tls[0]?.axisPointer?.type || null,
        yPointer: yAxes.map((y) => (y && y.axisPointer ? y.axisPointer.show : 'unset')),
        tipText: tipText.slice(0, 120),
      }
    }, sel)
    const pointerOk = info.hasOption && info.pointerType === wantType
    const yOff = info.yPointer.length > 0 && info.yPointer.every((v) => v === false)
    ok(`${tag} ${name} axisPointer 非十字（${wantType}）`, pointerOk,
      `type=${info.pointerType}`)
    ok(`${tag} ${name} 关闭 Y 轴坐标值块`, yOff, JSON.stringify(info.yPointer))
    ok(`${tag} ${name} 悬浮 Tooltip 正常显示`,
      /[\d,]+/.test(info.tipText), info.tipText)
    await page.mouse.move(4, 4)
    await page.mouse.move(6, 6)
    await sleep(280)
  }

  // =========================================================================
  // 1280 窄屏补充
  // =========================================================================
  if (width === 1920) {
    // 切到 1280 前先把所有图表的悬浮提示收起：ECharts 的 tooltip 是绝对定位的 div，
    // 若还开着，视口缩小后它会伸到容器外 → 被误判成「页面横向溢出」。
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-analytics-canvas] *')) {
        const inst = el.__daChart
        if (inst && !inst.isDisposed()) {
          try { inst.dispatchAction({ type: 'hideTip' }) } catch { /* 忽略 */ }
        }
      }
      window.dispatchEvent(new Event('resize'))
    })
    await sleep(300)
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2600)
    await settle(page, 1)
    await page.screenshot({ path: `${SHOTS}/117b7-narrow.png` })
    const narrow = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const ssa = document.querySelector('.ssa')
      const cr = c.getBoundingClientRect()
      const over = [...c.querySelectorAll('*')]
        .map((el) => {
          const r = el.getBoundingClientRect()
          return {
            cls: (el.className || '').toString().slice(0, 40), tag: el.tagName,
            w: Math.round(r.width), right: Math.round(r.right),
            inPeriod: !!el.closest('[data-period-compare-chart]'),
            inDual: !!el.closest('[data-dual-axis-chart]'),
            disp: getComputedStyle(el).display,
          }
        })
        .filter((x) => x.right > cr.right + 2)
        .sort((a, b) => b.right - a.right)
        .slice(0, 4)
      return {
        scrollW: c ? c.scrollWidth : 0,
        clientW: c ? c.clientWidth : 0,
        radius: getComputedStyle(ssa).borderTopLeftRadius,
        over,
      }
    })
    ok(`${tag} 1280 无横向溢出`, narrow.scrollW <= narrow.clientW + 2, JSON.stringify(narrow).slice(0, 400))
    ok(`${tag} 1280 容器仍圆角`, parseFloat(narrow.radius) >= 10, narrow.radius)
  }

  await closeOverlays(page)
  await browser.close()
}

await run(1920, 1080, '1920')
await run(1280, 800, '1280')

const pass = results.filter((r) => r.pass).length
const fail = results.length - pass
console.log(`\n===== 117-B7 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
