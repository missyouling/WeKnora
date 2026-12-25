// 第 117-B11 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §三.2）：
//   1) P0：其它 / 电话费 数据完整恢复
//   2) 车牌动态全量胶囊
//   3) 全饼图默认全引出 + 焦点独显 + 移出恢复
//   4) 供应商跳转返回原分类（办公用品）
//   5) 工具栏 0px 左对齐 + 细滚动条 + 报告选图与清晰排版
//   6) 截图（impeccable 终审用）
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
  await sleep(14000)
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill()
    setInterval(kill, 500)
  })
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
  await sleep(7000)
  return true
}

/** 点顶部业务卡（能耗发票 / 其它票据 / 数据分析 …）。 */
async function clickTopCard(page, keyword) {
  const box = await page.evaluate((kw) => {
    const cards = [...document.querySelectorAll('.dash-kpi-card')]
    const el = cards.find((x) => (x.innerText || '').includes(kw))
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, keyword)
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(6500)
  return true
}

async function openAnalytics(page) {
  const clicked = await clickTopCard(page, '数据分析')
  if (!clicked) return false
  await sleep(4000)
  return page.evaluate(() => !!document.querySelector('[data-analytics-workspace]'))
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

  // =========================================================================
  // 断言 1：P0 —— 其它票据卡片计数 + 电话费 / 其它 子标签均有数据
  // =========================================================================
  // 卡片计数由一次轻量分析请求填充，首屏可能还是 `--`，先等就绪。
  for (let i = 0; i < 20; i++) {
    const ready = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.dash-kpi-card')]
      const c = cards.find((x) => (x.innerText || '').includes('其它票据'))
      const num = c ? c.querySelector('.dash-kpi-card__num') : null
      return !!(num && /\d/.test(num.innerText || ''))
    })
    if (ready) break
    await sleep(1000)
  }
  const cardCounts = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.dash-kpi-card')]
    const pick = (kw) => {
      const c = cards.find((x) => (x.innerText || '').includes(kw))
      if (!c) return null
      const num = c.querySelector('.dash-kpi-card__num')
      return num ? (num.innerText || '').replace(/\s+/g, '') : null
    }
    return { misc: pick('其它票据'), energy: pick('能耗发票'), history: pick('历史记录') }
  })
  const miscNum = Number(String(cardCounts.misc || '').replace(/[^\d]/g, ''))
  ok(`${tag} 「其它票据」卡片张数已恢复（> 64，修复前仅 64）`,
    Number.isFinite(miscNum) && miscNum > 64, JSON.stringify(cardCounts))

  // 进入「其它票据」卡，逐个点 电话费 / 其它 子标签
  const miscClicked = await clickTopCard(page, '其它票据')
  ok(`${tag} 进入「其它票据」`, miscClicked)
  if (miscClicked) {
    await sleep(3000)
    const tabs = await page.evaluate(() =>
      [...document.querySelectorAll('[data-invoice-subtab]')].map((e) => (e.innerText || '').trim()))
    ok(`${tag} 子标签含「电话费」与「其它」（不再是「其它发票」）`,
      tabs.includes('电话费') && tabs.includes('其它') && !tabs.includes('其它发票'),
      JSON.stringify(tabs))

    for (const tab of ['电话费', '其它']) {
      const clicked = await page.evaluate((t) => {
        const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === t)
        if (!el) return false
        el.click()
        return true
      }, tab)
      if (!clicked) { ok(`${tag} 子标签「${tab}」可点击`, false); continue }
      await sleep(6000)
      const state = await page.evaluate(() => {
        const rows = document.querySelectorAll('.t-table__body tr')
        const empty = document.body.innerText.includes('暂无数据')
        return { rows: rows.length, empty }
      })
      ok(`${tag} 子标签「${tab}」加载出真实数据（非空表）`,
        state.rows > 0 || !state.empty, JSON.stringify(state))
    }
  }

  // =========================================================================
  // 断言 2：车牌动态全量胶囊
  // =========================================================================
  const toAnalytics = await openAnalytics(page)
  ok(`${tag} 进入数据分析`, toAnalytics)
  if (!toAnalytics) { await closeOverlays(page); await browser.close(); return }
  await settle(page)

  const pickedToll = await pickSelect(page, '[data-analytics-scope-select]', '通行费发票')
  ok(`${tag} 切到「通行费发票」`, pickedToll)
  if (pickedToll) {
    await settle(page)
    const plateInfo = await page.evaluate(() => {
      // 车牌胶囊：多序列图的图例项（ECharts legend）
      const el = document.querySelector('[data-multi-series-chart]')
      const inst = el && el.__daChart
      const legend = inst ? (inst.getOption().legend || [])[0] : null
      const names = (legend && legend.data) ? legend.data.map(String) : []
      // 同时读 series 名（legend 未显式给 data 时）
      const series = inst ? (inst.getOption().series || []).map((s) => String(s.name)) : []
      // 下方分期表里的车牌列（对照用）
      const ths = [...document.querySelectorAll('[data-linked-compare-table] thead th')]
        .map((th) => (th.innerText || '').trim())
      return { legend: names, series, ths }
    })
    const pool = plateInfo.legend.length ? plateInfo.legend : plateInfo.series
    ok(`${tag} 车牌胶囊全量（>= 8 个，修复前仅 5 个）`,
      pool.length >= 8, `count=${pool.length} names=${JSON.stringify(pool)}`)
    for (const want of ['渝A75R1C', '川AE75938', '京AN8145']) {
      ok(`${tag} 车牌胶囊含 ${want}`, pool.includes(want), JSON.stringify(pool))
    }
    // 点渝A75R1C 切换
    const toggled = await page.evaluate(() => {
      const el = document.querySelector('[data-multi-series-chart]')
      const inst = el && el.__daChart
      if (!inst) return false
      inst.dispatchAction({ type: 'legendToggleSelect', name: '渝A75R1C' })
      return true
    })
    await sleep(1200)
    const afterToggle = await page.evaluate(() => {
      const el = document.querySelector('[data-multi-series-chart]')
      const inst = el && el.__daChart
      const legend = inst ? (inst.getOption().legend || [])[0] : null
      const sel = legend && legend.selected ? legend.selected : {}
      return { selected: sel['渝A75R1C'] }
    })
    ok(`${tag} 点击「渝A75R1C」胶囊可切换显隐`, toggled && afterToggle.selected === false,
      JSON.stringify(afterToggle))
    // 恢复
    await page.evaluate(() => {
      const el = document.querySelector('[data-multi-series-chart]')
      const inst = el && el.__daChart
      if (inst) inst.dispatchAction({ type: 'legendToggleSelect', name: '渝A75R1C' })
    })
    await sleep(600)
    await page.screenshot({ path: `${SHOTS}/117b11-${tag}-toll.png` })
  }

  // =========================================================================
  // 断言 3：全饼图默认全引出 + 焦点独显 + 移出恢复
  // =========================================================================
  // 3a 单分类分期饼图（电费发票）
  const pickedElec = await pickSelect(page, '[data-analytics-scope-select]', '电费发票')
  ok(`${tag} 切到「电费发票」`, pickedElec)
  if (pickedElec) {
    await settle(page)
    await page.evaluate(() => {
      const card = document.querySelector('[data-blueprint-slot="table_12"]')
      card?.scrollIntoView({ block: 'center' })
    })
    await sleep(900)
    const defaultLabels = await page.evaluate(() => {
      const el = document.querySelector('[data-analytics-single-donut] [data-breakdown-donut-chart]')
      const inst = el && el.__daChart
      if (!inst) return null
      const s = (inst.getOption().series || [])[0]
      const data = (s && s.data) || []
      const nonZero = data.filter((d) => Number(d && d.value) > 0).length
      /*
        label.show 是函数（第 117-B11 轮），不能直接读布尔。
        zrender 遍历数不到 ECharts 的文本节点（实测恒为 0），
        因此改为**直接调用该函数**统计「当前会显示标签的扇区数」——
        这正是我们要断言的口径（无焦点时应等于非零扇区数）。
      */
      let visible = 0
      if (s && s.label && typeof s.label.show === 'function') {
        data.forEach((d, i) => {
          const v = Number(d && d.value) || 0
          if (s.label.show({ dataIndex: i, value: v })) visible += 1
        })
      }
      return { nonZero, dataCount: data.length, visible }
    })
    ok(`${tag} 单分类饼图默认全引出（可见标签数 == 非零扇区数）`,
      !!defaultLabels && defaultLabels.visible === defaultLabels.nonZero && defaultLabels.nonZero > 5,
      JSON.stringify(defaultLabels))

    // 悬停右侧第 2 行 → 只保留该扇区标签
    /*
      先滚动、再取坐标（第 117-B11 轮修正）。

      旧写法在同一个 evaluate 里先 `scrollIntoView` 再读 rect —— 滚动是
      异步的，读到的仍是滚动前的旧坐标，鼠标因此落到别的行上，
      「焦点独显」被误判成未生效（实测手写脚本 hoverRows=1 / visible=1，
      说明实现本身正常）。拆成两步并留出滚动稳定时间。
    */
    await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-analytics-single-table] tbody tr')
      const tr = rows[1]
      if (tr) tr.scrollIntoView({ block: 'center' })
    })
    await sleep(600)
    const rowPt = await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-analytics-single-table] tbody tr')
      const tr = rows[1]
      if (!tr) return null
      const r = tr.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    if (rowPt) {
      await page.mouse.move(rowPt.x, rowPt.y)
      await sleep(1000)
      const focused = await page.evaluate(() => {
        const el = document.querySelector('[data-analytics-single-donut] [data-breakdown-donut-chart]')
        const inst = el && el.__daChart
        if (!inst) return null
        const s = (inst.getOption().series || [])[0]
        const data = (s && s.data) || []
        let visible = 0
        if (s && s.label && typeof s.label.show === 'function') {
          data.forEach((d, i) => {
            const v = Number(d && d.value) || 0
            if (s.label.show({ dataIndex: i, value: v })) visible += 1
          })
        }
        return { visible }
      })
      ok(`${tag} 焦点态只保留 1 个扇区标签（独显）`,
        !!focused && focused.visible === 1,
        JSON.stringify(focused))

      // 移出 → 恢复全部
      await page.mouse.move(4, 4)
      await page.mouse.move(6, 6)
      await sleep(1100)
      const restored = await page.evaluate(() => {
        const el = document.querySelector('[data-analytics-single-donut] [data-breakdown-donut-chart]')
        const inst = el && el.__daChart
        if (!inst) return null
        const s = (inst.getOption().series || [])[0]
        const data = (s && s.data) || []
        let visible = 0
        if (s && s.label && typeof s.label.show === 'function') {
          data.forEach((d, i) => {
            const v = Number(d && d.value) || 0
            if (s.label.show({ dataIndex: i, value: v })) visible += 1
          })
        }
        return { visible }
      })
      ok(`${tag} 移出后恢复全部引出标签`,
        !!restored && restored.visible === defaultLabels?.visible,
        JSON.stringify(restored))
    }
    await page.screenshot({ path: `${SHOTS}/117b11-${tag}-split.png` })
  }

  // 3b 分类占比饼图（能耗发票）
  const pickedEnergy = await pickSelect(page, '[data-analytics-scope-select]', '全部能耗发票')
  if (pickedEnergy) {
    await settle(page)
    const hasDonut = await page.evaluate(() => !!document.querySelector('[data-analytics-view-donut]'))
    if (hasDonut) {
      await page.evaluate(() => document.querySelector('[data-analytics-view-donut]')?.click())
      await sleep(2600)
      const donutLabels = await page.evaluate(() => {
        const el = document.querySelector('[data-breakdown-donut-chart]')
        const inst = el && el.__daChart
        if (!inst) return null
        const s = (inst.getOption().series || [])[0]
        const data = (s && s.data) || []
        const nonZero = data.filter((d) => Number(d && d.value) > 0).length
        let visible = 0
        if (s && s.label && typeof s.label.show === 'function') {
          data.forEach((d, i) => {
            const v = Number(d && d.value) || 0
            if (s.label.show({ dataIndex: i, value: v })) visible += 1
          })
        }
        return { nonZero, visible }
      })
      ok(`${tag} 分类占比饼图默认全引出`,
        !!donutLabels && donutLabels.visible === donutLabels.nonZero && donutLabels.nonZero >= 2,
        JSON.stringify(donutLabels))
      await page.screenshot({ path: `${SHOTS}/117b11-${tag}-donut.png` })
      await page.evaluate(() => document.querySelector('[data-analytics-view-table]')?.click())
      await sleep(1600)
    }
  }

  // =========================================================================
  // 断言 4：供应商跳转返回原分类（办公用品）
  // =========================================================================
  const pickedOffice = await pickSelect(page, '[data-analytics-scope-select]', '办公用品')
  ok(`${tag} 切到「办公用品」`, pickedOffice)
  if (pickedOffice) {
    await settle(page)
    // 点供应商排行的第一行（品轩办公用品）
    const drilled = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-dimension-rank-row]')]
      if (!rows.length) return null
      const hit = rows.find((r) => (r.innerText || '').includes('品轩')) || rows[0]
      hit.click()
      return (hit.innerText || '').replace(/\s+/g, ' ').slice(0, 40)
    })
    ok(`${tag} 点击供应商行触发穿透`, !!drilled, String(drilled))
    await sleep(7000)
    const onList = await page.evaluate(() => !!document.querySelector('[data-invoice-back-bar]'))
    ok(`${tag} 已跳到业务列表（出现返回带）`, onList)
    if (onList) {
      const backClicked = await page.evaluate(() => {
        const btn = document.querySelector('[data-invoice-back-analytics]')
        if (!btn) return false
        btn.click()
        return true
      })
      ok(`${tag} 点击「← 返回数据分析」`, backClicked)
      await sleep(8000)
      const backState = await page.evaluate(() => {
        const sel = document.querySelector('[data-analytics-scope-select]')
        const input = sel ? sel.querySelector('input') : null
        return {
          onAnalytics: !!document.querySelector('[data-analytics-workspace]'),
          scopeText: input ? String(input.value || '').trim() : '',
          scopeTitle: sel ? String(sel.innerText || '').trim() : '',
        }
      })
      ok(`${tag} 返回后仍停在「办公用品」视角（不掉回全局总览）`,
        backState.onAnalytics && /办公用品/.test(backState.scopeText + backState.scopeTitle),
        JSON.stringify(backState))
      await page.screenshot({ path: `${SHOTS}/117b11-${tag}-back-office.png` })
    }
  }

  // =========================================================================
  // 断言 5：工具栏 0px 左对齐 + 细滚动条 + 报告选图与排版
  // =========================================================================
  await page.evaluate(() => {
    const g = document.querySelector('.dash-kpi-group')
    if (g) g.scrollLeft = 0
  })
  await sleep(300)
  const align = await page.evaluate(() => {
    const card = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes('能耗发票'))
    const bar = document.querySelector('[data-analytics-filter-bar]')
    const surface = document.querySelector('[data-analytics-surface]')
    const L = (el) => (el ? Math.round(el.getBoundingClientRect().left) : null)
    return { card: L(card), bar: L(bar), surface: L(surface) }
  })
  ok(`${tag} 工具栏左缘与顶部首卡 0px 对齐（<=1px）`,
    align.card !== null && align.bar !== null && Math.abs(align.bar - align.card) <= 1,
    JSON.stringify(align))
  ok(`${tag} 灰底容器左缘与顶部首卡 0px 对齐（<=1px）`,
    align.card !== null && align.surface !== null && Math.abs(align.surface - align.card) <= 1,
    JSON.stringify(align))

  const scrollbar = await page.evaluate(() => {
    const c = document.querySelector('[data-analytics-canvas]')
    if (!c) return null
    const st = getComputedStyle(c)
    return { scrollbarWidth: st.scrollbarWidth, overflowY: st.overflowY }
  })
  ok(`${tag} 画布应用细滚动条（scrollbar-width: thin）`,
    !!scrollbar && scrollbar.scrollbarWidth === 'thin', JSON.stringify(scrollbar))

  // 报告：选图 / 移除 / 摘要
  const reportOpened = await page.evaluate(() => {
    const el = document.querySelector('[data-analytics-report]')
    if (!el) return false
    el.click()
    return true
  })
  if (reportOpened) {
    for (let i = 0; i < 20; i++) {
      const ready = await page.evaluate(() => !!document.querySelector('[data-analytics-report-dialog]'))
      if (ready) break
      await sleep(1000)
    }
    await sleep(3500)
    const reportState = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      if (!dlg) return null
      const picks = [...dlg.querySelectorAll('[data-report-pick]')].map((b) => ({
        id: b.getAttribute('data-report-pick'),
        off: b.classList.contains('is-off'),
      }))
      const figs = [...dlg.querySelectorAll('[data-report-figure]')].map((f) => ({
        id: f.getAttribute('data-report-figure'),
        wide: f.classList.contains('is-wide'),
        h: Math.round(f.getBoundingClientRect().height),
        w: Math.round(f.getBoundingClientRect().width),
      }))
      // 结论区文本（检查是否含违和句）
      const conclusions = (dlg.querySelector('[data-report-conclusions]')?.value
        || dlg.innerText || '').slice(0, 2000)
      return { picks, figs, conclusions }
    })
    ok(`${tag} 报告有选图胶囊（默认全选）`,
      !!reportState && reportState.picks.length > 0 && reportState.picks.every((p) => !p.off),
      reportState ? `picks=${reportState.picks.length}` : 'n/a')
    ok(`${tag} 单分类摘要不含「建议剔除」`,
      !!reportState && !reportState.conclusions.includes('建议剔除'),
      reportState ? reportState.conclusions.slice(0, 120) : 'n/a')
    // 宽图整行
    const wideFig = reportState?.figs.find((f) => f.wide)
    ok(`${tag} 宽幅图独占整行（宽度接近容器）`,
      !!wideFig && wideFig.w > 600, wideFig ? JSON.stringify(wideFig) : 'n/a')

    // 移除第一张图 → 预览消失
    const beforeCount = reportState?.figs.length || 0
    const removed = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      const btn = dlg?.querySelector('[data-report-remove]')
      if (!btn) return null
      const id = btn.getAttribute('data-report-remove')
      btn.click()
      return id
    })
    await sleep(900)
    const afterRemove = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      return {
        figs: dlg ? dlg.querySelectorAll('[data-report-figure]').length : -1,
        offPicks: dlg ? [...dlg.querySelectorAll('[data-report-pick]')].filter((b) => b.classList.contains('is-off')).length : -1,
      }
    })
    ok(`${tag} 点「移除」后该图从预览消失且胶囊转未选中`,
      !!removed && afterRemove.figs === beforeCount - 1 && afterRemove.offPicks === 1,
      JSON.stringify({ removed, afterRemove, beforeCount }))

    // 点胶囊恢复
    const restored = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      const off = dlg?.querySelector('[data-report-pick].is-off')
      if (!off) return false
      off.click()
      return true
    })
    await sleep(900)
    const afterRestore = await page.evaluate(() => {
      const dlg = document.querySelector('[data-analytics-report-dialog]')
      return {
        figs: dlg ? dlg.querySelectorAll('[data-report-figure]').length : -1,
        offPicks: dlg ? [...dlg.querySelectorAll('[data-report-pick]')].filter((b) => b.classList.contains('is-off')).length : -1,
      }
    })
    ok(`${tag} 点胶囊可恢复该图`,
      restored && afterRestore.figs === beforeCount && afterRestore.offPicks === 0,
      JSON.stringify(afterRestore))

    await page.screenshot({ path: `${SHOTS}/117b11-${tag}-report.png` })
    await closeOverlays(page)
  }

  await page.screenshot({ path: `${SHOTS}/117b11-${tag}-global.png` })

  ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
  ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))

  await closeOverlays(page)
  await browser.close()
}

await run(1920, 1080, '1920')
await run(1280, 800, '1280')

const pass = results.filter((r) => r.pass).length
const fail = results.length - pass
console.log(`\n===== 117-B11 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
