// 第 117-B10 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §四.2）：
//   1) 顶部大卡单位统一 + 连体方框粒度 + 工具栏瘦身 + 同比位置
//   2) 宽表无内滚完整显示 + 分类占比饼图无截断/列对齐/无内滚
//   3) 单分类左饼图全部非零月份引出标签 + 双轴数值不重叠
//   4) 报告票据数非 0 + 按钮文案 + 截图（impeccable 终审用）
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

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 })
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => pageErrors.push(String(e && (e.message || e)).slice(0, 200)))

  await bootPage(page)

  // 「数据分析」卡的主数值由一次轻量分析请求填充，首屏可能还是 `--`。
  // 单位 span 只在数值就绪后才有内容，因此先等它出现（最多 20s）。
  for (let i = 0; i < 20; i++) {
    const ready = await page.evaluate(() => {
      const c = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes('数据分析'))
      const num = c ? c.querySelector('.dash-kpi-card__num') : null
      const unit = num ? num.querySelector('span') : null
      return !!(unit && (unit.innerText || '').trim())
    })
    if (ready) break
    await sleep(1000)
  }

  // =========================================================================
  // 断言 1a：顶部 5 张大卡单位样式一致（历史记录 vs 能耗/数据分析）
  // =========================================================================
  const cardUnits = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.dash-kpi-card')]
    const pick = (kw) => {
      const c = cards.find((x) => (x.innerText || '').includes(kw))
      if (!c) return null
      const num = c.querySelector('.dash-kpi-card__num')
      const unit = num ? num.querySelector('span') : null
      const st = unit ? getComputedStyle(unit) : null
      return {
        text: (num?.innerText || '').trim(),
        unitText: (unit?.innerText || '').trim(),
        unitFontSize: st ? st.fontSize : null,
        unitColor: st ? st.color : null,
        numColor: num ? getComputedStyle(num).color : null,
      }
    }
    return { history: pick('历史记录'), energy: pick('能耗发票'), analytics: pick('数据分析') }
  })
  const h = cardUnits.history
  const a = cardUnits.analytics
  ok(`${tag} 数据分析卡单位字号/颜色与历史记录一致`,
    !!h && !!a && h.unitFontSize === a.unitFontSize && h.unitColor === a.unitColor,
    JSON.stringify({ h: h && { fs: h.unitFontSize, c: h.unitColor, u: h.unitText }, a: a && { fs: a.unitFontSize, c: a.unitColor, u: a.unitText } }))
  ok(`${tag} 数据分析卡数字仍是品牌绿（单位不抢主数值）`,
    !!a && a.numColor === 'rgb(7, 192, 95)' && !!a.unitText,
    a ? `num=${a.numColor} unit=${a.unitText} text=${a.text}` : 'n/a')

  await page.screenshot({ path: `${SHOTS}/117b10-${tag}-cards.png` })

  const opened = await openAnalytics(page)
  ok(`${tag} 进入数据分析工作台`, opened)
  if (!opened) {
    await closeOverlays(page); await browser.close(); return
  }
  await settle(page)

  // =========================================================================
  // 断言 1b：工具栏 —— 连体方框粒度 / 无同比 / 无打印 / 只有生成报告
  // =========================================================================
  const toolbar = await page.evaluate(() => {
    const bar = document.querySelector('[data-analytics-filter-bar]')
    if (!bar) return null
    const gran = bar.querySelector('[data-analytics-granularity]')
    const radios = gran ? [...gran.querySelectorAll('.t-radio-button')] : []
    const active = radios.find((r) => r.classList.contains('t-is-checked'))
    const idle = radios.find((r) => !r.classList.contains('t-is-checked'))
    const cs = (el) => (el ? getComputedStyle(el) : null)
    const idleSt = cs(idle)
    const activeSt = cs(active)
    return {
      hasGran: !!gran,
      radioCount: radios.length,
      idleBg: idleSt ? idleSt.backgroundColor : null,
      idleBorder: idleSt ? idleSt.borderColor : null,
      activeBg: activeSt ? activeSt.backgroundColor : null,
      activeColor: activeSt ? activeSt.color : null,
      hasCompare: !!bar.querySelector('[data-analytics-compare]'),
      hasPrint: !!bar.querySelector('[data-analytics-print]'),
      buttons: [...bar.querySelectorAll('.t-button')].map((b) => (b.innerText || '').trim()).filter(Boolean),
    }
  })
  ok(`${tag} 工具栏粒度 4 项且为连体方框`, !!toolbar && toolbar.radioCount === 4, JSON.stringify(toolbar && toolbar.radioCount))
  /*
    未选中项必须是「白底 + 细描边」。

    TDesign 的 radio-button outline 变体自身背景是 transparent（透出容器白底），
    因此 `rgb(255,255,255)` 与 `rgba(0, 0, 0, 0)` 都算正确；
    真正要排除的是旧版 `default-filled` 的浅灰底（rgb(243,243,243) 一类）。
  */
  const idleIsWhite = !!toolbar && (toolbar.idleBg === 'rgb(255, 255, 255)' || toolbar.idleBg === 'rgba(0, 0, 0, 0)')
  ok(`${tag} 粒度未选中项白底（非浅灰胶囊）`, idleIsWhite, toolbar && toolbar.idleBg)
  ok(`${tag} 粒度未选中项有 1px 细描边`,
    !!toolbar && /rgb\(231, 231, 231\)|rgb\(220, 220, 220\)/.test(String(toolbar.idleBorder)),
    toolbar && toolbar.idleBorder)
  ok(`${tag} 粒度选中项实心品牌绿`,
    !!toolbar && toolbar.activeBg === 'rgb(7, 192, 95)', toolbar && toolbar.activeBg)
  ok(`${tag} 工具栏无同比开关`, !!toolbar && !toolbar.hasCompare)
  ok(`${tag} 工具栏无打印按钮`, !!toolbar && !toolbar.hasPrint)
  ok(`${tag} 工具栏右侧只有「生成报告」`,
    !!toolbar && toolbar.buttons.length === 1 && toolbar.buttons[0] === '生成报告',
    toolbar ? JSON.stringify(toolbar.buttons) : 'n/a')

  // 指令 §2：粒度组高度必须与右侧年份 / 视角下拉齐平
  const ctrlH = await page.evaluate(() => {
    const h = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      return Math.round(el.getBoundingClientRect().height)
    }
    const gran = document.querySelector('[data-analytics-granularity]')
    const radio = gran ? gran.querySelector('.t-radio-button') : null
    return {
      radio: radio ? Math.round(radio.getBoundingClientRect().height) : null,
      year: h('[data-analytics-year]'),
      scope: h('[data-analytics-scope-select]'),
    }
  })
  ok(`${tag} 粒度按钮高度与年份/视角下拉齐平（±1px）`,
    !!ctrlH && ctrlH.radio !== null && ctrlH.year !== null && ctrlH.scope !== null &&
    Math.abs(ctrlH.radio - ctrlH.year) <= 1 && Math.abs(ctrlH.radio - ctrlH.scope) <= 1,
    JSON.stringify(ctrlH))

  // 同比开关在走势图卡片头
  const cmpToggle = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-compare-toggle]')
    if (!el) return null
    const card = el.closest('[data-analytics-card]')
    const title = card ? (card.querySelector('.ac__title')?.innerText || '').trim() : ''
    return { has: true, title, aria: el.getAttribute('aria-checked') }
  })
  ok(`${tag} 同比开关在「月度支出走势」卡片右上角`,
    !!cmpToggle && /支出走势/.test(cmpToggle.title), JSON.stringify(cmpToggle))

  await page.screenshot({ path: `${SHOTS}/117b10-${tag}-global.png` })

  // =========================================================================
  // 断言 2a：全局分期对比表无内部垂直滚动 + 1~12 月与合计全可见
  // =========================================================================
  const tableInfo = await page.evaluate(() => {
    const root = document.querySelector('[data-linked-compare-table]')
    if (!root) return null
    const content = root.querySelector('.t-table__content') || root
    const rows = [...root.querySelectorAll('tbody tr')].map((tr) => (tr.innerText || '').replace(/\s+/g, ' ').trim())
    return {
      scrollH: content.scrollHeight,
      clientH: content.clientHeight,
      rowCount: rows.length,
      first: rows[0] || '',
      last: rows[rows.length - 1] || '',
      hasTotal: rows.some((r) => r.includes('合计')),
      // 表体所在卡片是否自适应高度（无固定 240）
      cardBodyH: (() => {
        const body = root.closest('.ac__body')
        return body ? Math.round(body.getBoundingClientRect().height) : null
      })(),
    }
  })
  ok(`${tag} 分期对比表无内部垂直滚动`,
    !!tableInfo && tableInfo.scrollH <= tableInfo.clientH + 2, JSON.stringify(tableInfo && { sh: tableInfo.scrollH, ch: tableInfo.clientH }))
  ok(`${tag} 表格含 1月…12月 + 合计（13 行）`,
    !!tableInfo && tableInfo.rowCount === 13 && tableInfo.hasTotal,
    tableInfo ? `rows=${tableInfo.rowCount} first=${tableInfo.first.slice(0, 20)}` : 'n/a')
  ok(`${tag} 表格卡片高度自适应（> 300px，不再是 240 内滚）`,
    !!tableInfo && (tableInfo.cardBodyH || 0) > 300, tableInfo && `bodyH=${tableInfo.cardBodyH}`)

  // =========================================================================
  // 断言 2b：分类占比饼图 —— 无截断 / 表头右对齐 / 无内滚
  // =========================================================================
  const pickedEnergy = await pickSelect(page, '[data-analytics-scope-select]', '全部能耗发票')
  ok(`${tag} 切到「全部能耗发票」`, pickedEnergy)
  if (pickedEnergy) {
    await settle(page)
    const hasDonutBtn = await page.evaluate(() => !!document.querySelector('[data-analytics-view-donut]'))
    if (hasDonutBtn) {
      await page.evaluate(() => document.querySelector('[data-analytics-view-donut]')?.click())
      await sleep(2600)
      const donutInfo = await page.evaluate(() => {
        const root = document.querySelector('[data-breakdown-donut]')
        if (!root) return null
        const legend = root.querySelector('[data-breakdown-legend]')
        const head = root.querySelector('[data-breakdown-head]')
        const rows = [...root.querySelectorAll('[data-breakdown-row]')]
        const rect = (el) => (el ? el.getBoundingClientRect() : null)
        // 用类名精确定位（表头第一个 span 是色点，innerText 为空，按下标取会整体错位）
        const hName = head ? head.querySelector('.bd-head__name') : null
        const hAmount = head ? head.querySelector('.bd-head__amount') : null
        const hRatio = head ? head.querySelector('.bd-head__ratio') : null
        const r0 = rows[0] || null
        const rName = r0 ? r0.querySelector('.bd-name') : null
        const rAmount = r0 ? r0.querySelector('.bd-amount') : null
        const rRatio = r0 ? r0.querySelector('.bd-ratio') : null
        return {
          rowCount: rows.length,
          // 图例是否内部滚动
          legendScroll: legend ? legend.scrollHeight : 0,
          legendClient: legend ? legend.clientHeight : 0,
          hasHead: !!head,
          // 金额/占比表头与数据行右边缘
          headAmountRight: hAmount ? Math.round(rect(hAmount).right) : null,
          headRatioRight: hRatio ? Math.round(rect(hRatio).right) : null,
          rowAmountRight: rAmount ? Math.round(rect(rAmount).right) : null,
          rowRatioRight: rRatio ? Math.round(rect(rRatio).right) : null,
          headNameLeft: hName ? Math.round(rect(hName).left) : null,
          rowNameLeft: rName ? Math.round(rect(rName).left) : null,
        }
      })
      ok(`${tag} 饼图右侧列表无内部滚动`,
        !!donutInfo && donutInfo.legendScroll <= donutInfo.legendClient + 2,
        JSON.stringify(donutInfo && { s: donutInfo.legendScroll, c: donutInfo.legendClient }))
      ok(`${tag} 表头「金额」与数据行右边缘对齐（≤2px）`,
        !!donutInfo && Math.abs(donutInfo.headAmountRight - donutInfo.rowAmountRight) <= 2,
        donutInfo && `head=${donutInfo.headAmountRight} row=${donutInfo.rowAmountRight}`)
      ok(`${tag} 表头「占比」与数据行右边缘对齐（≤2px）`,
        !!donutInfo && Math.abs(donutInfo.headRatioRight - donutInfo.rowRatioRight) <= 2,
        donutInfo && `head=${donutInfo.headRatioRight} row=${donutInfo.rowRatioRight}`)
      ok(`${tag} 表头「分类」与数据行名称左边缘对齐（≤2px）`,
        !!donutInfo && Math.abs(donutInfo.headNameLeft - donutInfo.rowNameLeft) <= 2,
        donutInfo && `head=${donutInfo.headNameLeft} row=${donutInfo.rowNameLeft}`)

      // 引出标签不截断：读 ECharts option 里的 label 配置
      const labelCfg = await page.evaluate(() => {
        const el = document.querySelector('[data-breakdown-donut-chart]')
        const inst = el && el.__daChart
        if (!inst) return null
        const s = (inst.getOption().series || [])[0]
        return { overflow: s?.label?.overflow, width: s?.label?.width, show: s?.label?.show }
      })
      ok(`${tag} 饼图引出标签禁止截断（overflow=none）`,
        !!labelCfg && labelCfg.overflow === 'none', JSON.stringify(labelCfg))

      // 表头必须存在且三列语义齐备（分类 / 金额 / 占比）
      ok(`${tag} 饼图右侧列表有「分类 / 金额 / 占比」表头`,
        !!donutInfo && donutInfo.hasHead &&
        donutInfo.headNameLeft !== null && donutInfo.headAmountRight !== null && donutInfo.headRatioRight !== null,
        donutInfo ? `name=${donutInfo.headNameLeft} amount=${donutInfo.headAmountRight} ratio=${donutInfo.headRatioRight}` : 'n/a')

      await page.screenshot({ path: `${SHOTS}/117b10-${tag}-donut.png` })

      // 切回表格视图
      await page.evaluate(() => document.querySelector('[data-analytics-view-table]')?.click())
      await sleep(1800)
    }
  }

  // =========================================================================
  // 断言 3a：单分类电费 —— 左饼图全部非零月份标签 + 右表无内滚
  // =========================================================================
  const pickedElec = await pickSelect(page, '[data-analytics-scope-select]', '电费发票')
  ok(`${tag} 切到「电费发票」`, pickedElec)
  if (pickedElec) {
    await settle(page)
    await page.evaluate(() => {
      const card = document.querySelector('[data-blueprint-slot="table_12"]')
      card?.scrollIntoView({ block: 'center' })
    })
    await sleep(900)
    const splitInfo = await page.evaluate(() => {
      const sp = document.querySelector('[data-analytics-single-split]')
      if (!sp) return null
      const donut = sp.querySelector('[data-analytics-single-donut]')
      const table = sp.querySelector('[data-analytics-single-table]')
      const cv = donut ? donut.querySelector('canvas') : null
      const content = table ? table.querySelector('.t-table__content') : null
      const rows = table ? [...table.querySelectorAll('tbody tr')] : []
      const ths = table ? [...table.querySelectorAll('thead th')].map((x) => (x.innerText || '').trim()) : []
      // 左环 option：常显标签 + 非零扇区数
      const el = donut ? donut.querySelector('[data-breakdown-donut-chart]') : null
      const inst = el && el.__daChart
      const s = inst ? (inst.getOption().series || [])[0] : null
      const data = (s && s.data) || []
      const nonZero = data.filter((d) => Number(d && d.value) > 0).length
      /*
        第 117-B11 轮：label.show 改为函数（默认全显 / 焦点独显），
        直接读布尔会得到 undefined。这里调用该函数统计「会显示的标签数」。
      */
      let visibleLabels = 0
      if (s && s.label && typeof s.label.show === 'function') {
        data.forEach((d, i) => {
          if (s.label.show({ dataIndex: i, value: Number(d && d.value) || 0 })) visibleLabels += 1
        })
      }
      return {
        has: true,
        canvas: cv ? { w: Math.round(cv.getBoundingClientRect().width), h: Math.round(cv.getBoundingClientRect().height) } : null,
        labelShow: s ? typeof s.label?.show : null,
        visibleLabels,
        dataCount: data.length,
        nonZero,
        tableScroll: content ? content.scrollHeight : 0,
        tableClient: content ? content.clientHeight : 0,
        rowCount: rows.length,
        ths,
      }
    })
    ok(`${tag} 单分类呈现「左饼 + 右表」两栏`, !!splitInfo && !!splitInfo.canvas, JSON.stringify(splitInfo && splitInfo.canvas))
    ok(`${tag} 左饼图默认全引出（可见标签数 == 非零月份数）`,
      !!splitInfo && splitInfo.visibleLabels === splitInfo.nonZero && splitInfo.nonZero > 0,
      splitInfo && `visible=${splitInfo.visibleLabels} nonZero=${splitInfo.nonZero}`)
    ok(`${tag} 左饼图标签覆盖全部非零月份（>5 个）`,
      !!splitInfo && splitInfo.nonZero > 5, splitInfo && `nonZero=${splitInfo.nonZero}/${splitInfo.dataCount}`)
    ok(`${tag} 右侧表格无内部滚动且含 12 期 + 合计`,
      !!splitInfo && splitInfo.tableScroll <= splitInfo.tableClient + 2 && splitInfo.rowCount === 13,
      splitInfo && `sh=${splitInfo.tableScroll} ch=${splitInfo.tableClient} rows=${splitInfo.rowCount}`)
    ok(`${tag} 右侧表格含「占比」列`,
      !!splitInfo && splitInfo.ths.includes('占比'), splitInfo && JSON.stringify(splitInfo.ths))

    await page.screenshot({ path: `${SHOTS}/117b10-${tag}-split.png` })

    // =========================================================================
    // 断言 3b：双轴图开数值后不重叠
    // =========================================================================
    const dualToggle = await page.evaluate(() => {
      const el = document.querySelector('[data-analytics-dual-value-toggle]')
      if (!el) return null
      el.querySelector('.t-switch')?.click()
      return true
    })
    if (dualToggle) {
      await sleep(1500)
      const dualLabels = await page.evaluate(() => {
        const el = document.querySelector('[data-dual-axis-chart]')
        const inst = el && el.__daChart
        if (!inst) return null
        const opt = inst.getOption()
        const series = (opt.series || []).map((s) => ({
          type: s.type,
          show: s.label && s.label.show,
          pos: s.label && s.label.position,
        }))
        return { series, hideOverlap: !!(opt.labelLayout && opt.labelLayout.hideOverlap) }
      })
      ok(`${tag} 双轴图数值标签位置错开（柱内 vs 点上方）`,
        !!dualLabels && dualLabels.series.length === 2 &&
        dualLabels.series[0].pos === 'insideTop' && dualLabels.series[1].pos === 'top',
        JSON.stringify(dualLabels))
      ok(`${tag} 双轴图启用 hideOverlap 兜底`,
        !!dualLabels && dualLabels.hideOverlap === true)
      await page.screenshot({ path: `${SHOTS}/117b10-${tag}-dual.png` })
      // 关掉，避免影响后续截图
      await page.evaluate(() => document.querySelector('[data-analytics-dual-value-toggle] .t-switch')?.click())
      await sleep(800)
    }
  }

  // =========================================================================
  // 断言 4：报告弹窗按钮文案 + 票据数非 0
  // =========================================================================
  const reportBtn = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-report]')
    if (!el) return false
    el.click()
    return true
  })
  if (reportBtn) {
    // 报告弹窗要等后端结论回来（实测 3~10s），先轮询锚点出现
    for (let i = 0; i < 20; i++) {
      const ready = await page.evaluate(() => !!document.querySelector('[data-analytics-report-dialog]'))
      if (ready) break
      await sleep(1000)
    }
    await sleep(3000)
    const dialog = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      if (!dlg) return null
      const btns = [...dlg.querySelectorAll('.rp__footer .t-button')].map((b) => (b.innerText || '').trim())
      // 分期对比数据表：读「票据数」列（最后一列）
      const tbl = dlg.querySelector('[data-report-table]')
      const rows = tbl ? [...tbl.querySelectorAll('tbody tr')] : []
      const parsed = rows.map((tr) => {
        const tds = [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').trim())
        return { label: tds[0] || '', count: tds[tds.length - 1] || '' }
      })
      const counts = parsed.map((r) => Number(String(r.count).replace(/[^\d]/g, '')) || 0)
      const totalRow = parsed.find((r) => r.label.includes('合计'))
      return {
        buttons: btns,
        rowCount: parsed.length,
        counts,
        nonZeroCounts: counts.filter((c) => c > 0).length,
        totalCount: totalRow ? Number(String(totalRow.count).replace(/[^\d]/g, '')) || 0 : 0,
      }
    })
    ok(`${tag} 报告弹窗按钮文案精确为「打印」「导出」`,
      !!dialog && dialog.buttons.length === 2 && dialog.buttons[0] === '打印' && dialog.buttons[1] === '导出',
      dialog && JSON.stringify(dialog.buttons))
    ok(`${tag} 报告「票据数」列非全 0`,
      !!dialog && dialog.nonZeroCounts > 0,
      dialog && `nonzero=${dialog.nonZeroCounts}/${dialog.rowCount} counts=${JSON.stringify(dialog.counts.slice(0, 6))}`)
    ok(`${tag} 报告合计票数 = 电费 22 张（与接口一致）`,
      !!dialog && dialog.totalCount === 22, dialog && `total=${dialog.totalCount}`)

    await page.screenshot({ path: `${SHOTS}/117b10-${tag}-report.png` })
    await closeOverlays(page)
  }

  // =========================================================================
  // 1280：几何 + 无横向溢出
  // =========================================================================
  if (width === 1920) {
    await page.evaluate(() => {
      for (const el of document.querySelectorAll('[data-analytics-canvas] *')) {
        const inst = el.__daChart
        if (inst && !inst.isDisposed()) { try { inst.dispatchAction({ type: 'hideTip' }) } catch {} }
      }
      window.dispatchEvent(new Event('resize'))
    })
    await sleep(300)
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2800)
    const narrow = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const ssa = document.querySelector('[data-analytics-surface]')
      const gran = document.querySelector('[data-analytics-granularity]')
      const bar = document.querySelector('[data-analytics-filter-bar]')
      return {
        scrollW: c ? c.scrollWidth : 0,
        clientW: c ? c.clientWidth : 0,
        radius: ssa ? getComputedStyle(ssa).borderTopLeftRadius : '',
        granW: gran ? Math.round(gran.getBoundingClientRect().width) : 0,
        barW: bar ? Math.round(bar.getBoundingClientRect().width) : 0,
      }
    })
    ok(`${tag} 1280 无横向溢出且容器圆角仍 12px`,
      narrow.scrollW <= narrow.clientW + 2 && narrow.radius === '12px', JSON.stringify(narrow))
    ok(`${tag} 1280 工具栏完整可见（粒度组未溢出）`,
      narrow.granW > 0 && narrow.granW <= narrow.barW, JSON.stringify({ g: narrow.granW, b: narrow.barW }))
    await page.screenshot({ path: `${SHOTS}/117b10-1280-global.png` })

    // =======================================================================
    // 断言 2c：表格自适应变高后，折叠交互仍无死锁（指令 §7 明确要求）
    // =======================================================================
    // 表格从固定 240px 变成 481px 自适应，画布可滚余量随之改变 ——
    // 必须确认「下滚收 KPI / 上滚恢复」在新余量下仍然成立且不会卡死。
    const foldState = () => page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const head = document.querySelector('[data-analytics-head]')
      const r = head.getBoundingClientRect()
      return {
        scrollTop: Math.round(c.scrollTop),
        room: Math.round(c.scrollHeight - c.clientHeight),
        headH: Math.round(r.height),
        tucked: head.classList.contains('is-tucked'),
      }
    })
    /*
      基准必须取「展开态」而不是「当前态」：1920 下表格变高后画布初始就处于
      收起态（余量足够时组件会主动收），若把当前态当基准，恢复后反而判失败。
      这里先显式滚到顶部让头部展开，再采样展开高度作为基准。
    */
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = 0
    })
    await sleep(1200)
    const f0 = await foldState()
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = c.scrollHeight
    })
    await sleep(1400)
    const f1 = await foldState()
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = 0
    })
    await sleep(1200)
    const f2 = await foldState()

    ok(`${tag} 表格变高后画布仍有可滚余量（折叠有空间）`, f0.room > f0.headH + 80,
      `room=${f0.room} headH=${f0.headH}`)
    ok(`${tag} 下滚到底 KPI 行自动收起`, f1.tucked === true && f1.headH === 0,
      JSON.stringify(f1))
    ok(`${tag} 上滚到顶 KPI 行 100% 恢复`, f2.tucked === false && f2.headH === f0.headH,
      JSON.stringify(f2))

    // 死锁兜底：到底后用 wheel 上滚，必须能恢复（B6 修的死锁路径不得回归）
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = c.scrollHeight
    })
    await sleep(1200)
    const cv = await page.evaluate(() => {
      const r = document.querySelector('[data-analytics-canvas]').getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    await page.mouse.move(cv.x, cv.y)
    await page.mouse.wheel(0, -400)
    await sleep(900)
    const f3 = await foldState()
    ok(`${tag} wheel 上滚可恢复（无死锁）`, f3.tucked === false && f3.headH === f0.headH,
      JSON.stringify(f3))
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
console.log(`\n===== 117-B10 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
