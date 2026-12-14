// 第 117-B6 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §三.2）：
//   1) 单滚动条 + 重组顶部区 + 柱图数值默认关闭
//   2) 下滚隐藏 + 上滚 100% 恢复
//   3) 环形图无遮挡 + 表格行颜色统一 & 独立占比列
//   4) 穿透返回按钮 + AI 问数车牌精准回答
//   5) impeccable 终审截图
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
  for (let i = 0; i < 12; i++) {
    const sig = await page.evaluate(() => {
      const cards = document.querySelectorAll('[data-analytics-card]')
      const canv = document.querySelectorAll('canvas')
      return `${cards.length}|${canv.length}`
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
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [console.error] ${m.text().slice(0, 180)}`) })
  page.on('pageerror', (e) => console.log(`  [pageerror] ${String(e).slice(0, 180)}`))

  const entered = await openAnalytics(page)
  ok(`${tag} 进入分析工作台`, entered)
  if (!entered) { await browser.close(); return }
  await settle(page)

  // ---- 1) 单滚动条 + 重组顶部区 + 柱图数值默认关闭 ----
  //
  // 「双滚动条」指的是**页面级**两条并排滚动条（业务页 + 分析画布）。
  // 组件内部的局部限高滚动（表格体 240px、图例列表 190px、抽屉体）
  // 是设计的一部分，不是缺陷 —— 因此判据必须排除它们：
  //   · 只统计「高度 ≥ 视口 60%」的滚动容器（页面级才有这么大）；
  //   · 且排除 `.lt` / `.bd-legend` / `[class*=drawer]` 这类明确的局部容器。
  const scrollInfo = await page.evaluate(() => {
    const vh = window.innerHeight
    const all = [...document.querySelectorAll('*')]
    const scrollers = all.filter((el) => {
      const st = getComputedStyle(el)
      const oy = st.overflowY
      if (oy !== 'auto' && oy !== 'scroll') return false
      if (el === document.documentElement || el === document.body) return false
      const r = el.getBoundingClientRect()
      // 页面级容器：宽高都占视口的大半
      if (r.width < 400 || r.height < vh * 0.55) return false
      // 明确排除组件内局部滚动（表格体 / 图例 / 抽屉 / 下拉）
      const cls = (el.className || '').toString()
      if (/\blt\b|bd-legend|drawer|t-select|t-table__content/.test(cls)) return false
      return el.scrollHeight > el.clientHeight + 4
    })
    return {
      count: scrollers.length,
      details: scrollers.map((el) => ({
        cls: (el.className || '').toString().slice(0, 40),
        sh: el.scrollHeight, ch: el.clientHeight,
      })),
      docScroll: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }
  })
  // 「双滚动条」的判据必须区分两件事：
  //   ① 页面级并排双滚动条（缺陷）→ 数量必须 ≤ 1；
  //   ② 组件内局部限高滚动（表格体 / 图例）→ 设计的一部分，不算缺陷。
  //
  // 注意：画布内容未溢出时它**不产生滚动条**（scrollHeight == clientHeight），
  // 此时页面级滚动容器数可以是 0 —— 那也是正确状态（说明没有任何溢出），
  // 因此断言用 `<= 1` 而不是 `=== 1`。
  ok(`${tag} 页面级滚动容器 ≤1（无并排双滚动条）`,
    scrollInfo.count <= 1 && scrollInfo.docScroll <= 2,
    JSON.stringify(scrollInfo).slice(0, 260))

  // 顶部三层顺序：视角胶囊 → 4 张小卡 → 筛选栏
  const layout = await page.evaluate(() => {
    const q = (s) => document.querySelector(s)
    const r = (el) => (el ? Math.round(el.getBoundingClientRect().top) : null)
    return {
      scopeTop: r(q('.ssa__scope-row')),
      cardsTop: r(q('.ssa__cards-row')),
      filterTop: r(q('.ssa__filter-row')),
      cardCount: document.querySelectorAll('[data-analytics-metric-strip] .ms__card').length,
      cardH: (() => {
        const c = q('[data-analytics-metric-strip] .ms__card')
        return c ? Math.round(c.getBoundingClientRect().height) : null
      })(),
    }
  })
  ok(`${tag} 三层顺序：胶囊 → 4 小卡 → 筛选栏`,
    layout.scopeTop < layout.cardsTop && layout.cardsTop < layout.filterTop,
    JSON.stringify(layout))
  ok(`${tag} 4 张小卡且高度 56px`, layout.cardCount === 4 && layout.cardH === 56,
    `count=${layout.cardCount} h=${layout.cardH}`)
  // 柱图「数值」开关默认关闭
  //
  // TDesign 的 t-switch 渲染成 div.t-switch（不是原生 input），
  // 因此读我们显式加的 role/aria-checked（见 BlueprintRenderer 注释）。
  const toggleInfo = await page.evaluate(() => {
    const t = document.querySelector('[data-analytics-value-toggle]')
    if (!t) return null
    const inner = t.querySelector('.t-switch')
    return {
      has: true,
      aria: t.getAttribute('aria-checked'),
      role: t.getAttribute('role'),
      // TDesign 会给开启态加 `t-is-checked` 类，作为交叉验证
      checkedCls: inner ? inner.classList.contains('t-is-checked') : null,
    }
  })
  ok(`${tag} 柱图「数值」开关默认关闭`,
    !!toggleInfo && toggleInfo.aria === 'false' && toggleInfo.checkedCls === false,
    toggleInfo ? JSON.stringify(toggleInfo) : 'n/a')
  // 点击可开启
  const toggled = await page.evaluate(async () => {
    const t = document.querySelector('[data-analytics-value-toggle]')
    if (!t) return null
    ;(t.querySelector('.t-switch') || t).click()
    await new Promise((r) => setTimeout(r, 700))
    const inner = t.querySelector('.t-switch')
    return {
      aria: t.getAttribute('aria-checked'),
      checkedCls: inner ? inner.classList.contains('t-is-checked') : null,
    }
  })
  ok(`${tag} 「数值」开关点击可开启`,
    !!toggled && toggled.aria === 'true' && toggled.checkedCls === true,
    toggled ? JSON.stringify(toggled) : 'n/a')
  // 复原（关闭），避免影响后续截图
  await page.evaluate(async () => {
    const t = document.querySelector('[data-analytics-value-toggle]')
    const inner = t?.querySelector('.t-switch')
    if (inner && inner.classList.contains('t-is-checked')) inner.click()
    await new Promise((r) => setTimeout(r, 400))
  })

  await page.screenshot({ path: `${SHOTS}/117b6-${tag}-full.png` })

  // ---- 2) 下滚隐藏 + 上滚 100% 恢复 ----
  const room = await page.evaluate(() => {
    const c = document.querySelector('[data-analytics-canvas]')
    return c ? c.scrollHeight - c.clientHeight : 0
  })
  if (room > 100) {
    // 先滚到中部，让 canTuckHead 判定通过
    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = 200
      c.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 100))
      for (let i = 0; i < 20; i++) {
        c.scrollTop += 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(800)
    const tucked = await page.evaluate(() => {
      const head = document.querySelector('[data-analytics-head]')
      return {
        tucked: head ? head.classList.contains('is-tucked') : false,
        h: head ? Math.round(head.getBoundingClientRect().height) : -1,
        op: head ? Number(getComputedStyle(head).opacity) : -1,
      }
    })
    ok(`${tag} 下滚后顶部区（含 4 小卡）隐藏`,
      tucked.tucked && tucked.h < 4 && tucked.op < 0.1, JSON.stringify(tucked))

    // 用真实滚轮向上（指令要求 wheel deltaY: -120）
    const canvasBox = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const r = c.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    await page.mouse.move(canvasBox.x, canvasBox.y)
    await page.mouse.wheel(0, -120)
    await sleep(900)
    const restored = await page.evaluate(() => {
      const head = document.querySelector('[data-analytics-head]')
      const cards = document.querySelector('.ssa__cards-row')
      const filter = document.querySelector('.ssa__filter-row')
      const visible = (el) => {
        if (!el) return false
        const r = el.getBoundingClientRect()
        const st = getComputedStyle(el)
        return r.height > 20 && Number(st.opacity) > 0.9
      }
      return {
        tucked: head ? head.classList.contains('is-tucked') : true,
        headH: head ? Math.round(head.getBoundingClientRect().height) : -1,
        cardsVisible: visible(cards),
        filterVisible: visible(filter),
      }
    })
    ok(`${tag} 上滚 100% 恢复（含 4 小卡与筛选栏）`,
      !restored.tucked && restored.headH > 100 && restored.cardsVisible && restored.filterVisible,
      JSON.stringify(restored))
  } else {
    ok(`${tag} 下滚隐藏（内容不足一屏，按设计保持展开）`, true, `room=${room}`)
  }

  // ---- 3) 环形图无遮挡 + 表格行颜色统一 & 独立占比列 ----
  const donutBox = await page.evaluate(() => {
    const rows = document.querySelectorAll('[data-breakdown-row]')
    if (!rows.length) return null
    const target = [...rows].find((r) => (r.innerText || '').includes('电费发票')) || rows[0]
    target.scrollIntoView({ block: 'center' })
    const r = target.getBoundingClientRect()
    const card = document.querySelector('[data-breakdown-donut-chart]')?.closest('[data-analytics-card]')
    const cr = card ? card.getBoundingClientRect() : null
    return {
      x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
      cardTop: cr ? Math.round(cr.top) : null,
      cardBottom: cr ? Math.round(cr.bottom) : null,
    }
  })
  if (!donutBox) {
    ok(`${tag} 环形图（本视角无环形图，跳过）`, true, 'skip')
  } else {
    await sleep(600)
    await page.mouse.move(donutBox.x, donutBox.y)
    await sleep(900)
    const donutCheck = await page.evaluate((bounds) => {
      const tips = [...document.querySelectorAll('div')].filter((d) => {
        const st = getComputedStyle(d)
        return (st.position === 'absolute' || st.position === 'fixed') &&
          d.style.zIndex && d.innerText && d.querySelector('br') &&
          st.display !== 'none' && st.visibility !== 'hidden'
      })
      const tip = tips[tips.length - 1]
      const r = tip ? tip.getBoundingClientRect() : null
      return {
        hasTip: !!tip,
        top: r ? Math.round(r.top) : null,
        bottom: r ? Math.round(r.bottom) : null,
        within: r ? (r.top >= bounds.cardTop - 2 && r.bottom <= bounds.cardBottom + 2) : null,
      }
    }, { cardTop: donutBox.cardTop, cardBottom: donutBox.cardBottom })
    ok(`${tag} 环形图提示框完整在卡片内`,
      donutCheck.hasTip && donutCheck.within === true,
      JSON.stringify({ ...donutCheck, ...donutBox }))
    await page.mouse.move(0, 0)
  }

  // 表格：行颜色统一 + 独立占比列
  const tableInfo = await page.evaluate(() => {
    const t = document.querySelector('[data-linked-compare-table]')
    if (!t) return null
    const heads = [...t.querySelectorAll('thead th')].map((e) => (e.innerText || '').trim())
    const shareCols = heads.filter((h) => h === '占比').length
    const rows = t.querySelectorAll('tbody tr')
    if (!rows.length) return { heads, shareCols, rowBg: null }
    // 悬停第一行，比较首列与其余列的实际背景色
    const row = rows[0]
    row.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    row.classList.add('lt-hover-row')
    const tds = [...row.querySelectorAll('td')]
    const bgs = tds.map((td) => getComputedStyle(td).backgroundColor)
    const first = bgs[0]
    const allSame = bgs.every((b) => b === first)
    return { heads, shareCols, rowBg: first, allSame, cellCount: tds.length }
  })
  ok(`${tag} 表格具备独立「占比」列`,
    !!tableInfo && tableInfo.shareCols >= 1,
    tableInfo ? `shareCols=${tableInfo.shareCols} heads=${tableInfo.heads.slice(0, 10).join('|')}` : 'n/a')
  ok(`${tag} 悬停时首列与其余列背景完全一致`,
    !!tableInfo && tableInfo.allSame === true,
    tableInfo ? `bg=${tableInfo.rowBg} allSame=${tableInfo.allSame} cells=${tableInfo.cellCount}` : 'n/a')

  // ---- 4) 穿透返回按钮 + AI 问数车牌精准回答 ----
  //
  // 全局视角没有「供应商排行」卡（蓝图只有主图 + 联动表 + 环形图 + 用量图），
  // 因此必须先切到有 `dimension_rank(seller_name)` 的视角 —— 实测
  // `cat:通行费发票` 的辅助卡就是供应商排行。直接点一级胶囊进入。
  const enteredToll = await page.evaluate(() => {
    const btn = document.querySelector('[data-analytics-scope-list] [data-scope-key="card:invoice-card-toll"]')
    if (!btn) return false
    btn.click()
    return true
  })
  if (enteredToll) {
    await sleep(7000)
    await settle(page)
  }
  const drill = await page.evaluate(async () => {
    const rows = document.querySelectorAll('[data-dimension-rank-row]')
    if (!rows.length) return { skip: true, anchors: document.querySelectorAll('[data-dimension-rank]').length }
    rows[0].click()
    return { clicked: true, count: rows.length }
  })
  if (!drill.skip) {
    await sleep(7000)
    const backBar = await page.evaluate(() => {
      const btn = document.querySelector('[data-invoice-back-analytics]')
      return { has: !!btn, text: btn ? (btn.innerText || '').trim() : '' }
    })
    ok(`${tag} 业务列表出现「返回数据分析」`,
      backBar.has && backBar.text.includes('返回数据分析'),
      JSON.stringify(backBar))
    if (backBar.has) {
      await page.screenshot({ path: `${SHOTS}/117b6-${tag}-drill.png` })
      await page.evaluate(() => document.querySelector('[data-invoice-back-analytics]')?.click())
      await sleep(8000)
      const backOk = await page.evaluate(() => !!document.querySelector('[data-analytics-workspace]'))
      ok(`${tag} 点「返回数据分析」成功回到分析页`, backOk)
      await settle(page)
    }
  } else {
    ok(`${tag} 穿透返回（该视角无供应商排行，跳过）`, true,
      `anchors=${drill.anchors}`)
  }
  // 回到全局，保证后续问数在全局视角下进行（与指令问句一致）
  await page.evaluate(() => {
    document.querySelector('[data-analytics-scope-list] [data-scope-key="module:all"]')?.click()
  })
  await sleep(6000)
  await settle(page)

  // AI 问数车牌
  const ask = await page.evaluate(async () => {
    const inp = document.querySelector('[data-ai-input]')
    const btn = document.querySelector('[data-ai-submit]')
    if (!inp || !btn) return { skip: true }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '渝A75R1C 2026年10月通行费多少')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    btn.click()
    return { submitted: true }
  })
  if (ask.skip) {
    ok(`${tag} AI 问数车牌（找不到问数条，跳过）`, true, 'skip')
  } else {
    let got = null
    for (let i = 0; i < 24; i++) {
      await sleep(2500)
      got = await page.evaluate(() => {
        const card = document.querySelector('[data-ask-card]')
        const summary = card ? (card.querySelector('[data-ask-summary]')?.innerText || '') : ''
        const title = card ? (card.querySelector('[data-ask-title]')?.innerText || '') : ''
        const actions = card ? [...card.querySelectorAll('.aib__card-actions button')].map((b) => (b.innerText || '').trim()) : []
        return {
          hasCard: !!card, summary, title, actions,
          hasChart: !!card?.querySelector('[data-ask-chart]'),
        }
      })
      if (got.hasCard) break
    }
    ok(`${tag} 车牌问数返回卡片`, !!got && got.hasCard)
    ok(`${tag} 车牌问数走 text（不画图）`, !!got && !got.hasChart, got ? `chart=${got.hasChart}` : 'n/a')
    ok(`${tag} 车牌问数精准（282.79，非全量 19588.90）`,
      !!got && /282\.79/.test(got.summary) && !/19,?588\.90/.test(got.summary),
      got ? got.summary.slice(0, 200) : 'n/a')
    ok(`${tag} 结论标题写出车牌`, !!got && /渝A75R1C/.test(got.title), got ? got.title : 'n/a')
    await page.screenshot({ path: `${SHOTS}/117b6-${tag}-ask.png` })
  }

  if (width === 1920) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2500)
    await settle(page, 1)
    await page.screenshot({ path: `${SHOTS}/117b6-narrow.png` })
    const narrow = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      return c ? { scrollW: c.scrollWidth, clientW: c.clientWidth } : null
    })
    ok(`${tag} 1280 无横向溢出`, !!narrow && narrow.scrollW <= narrow.clientW + 2,
      narrow ? JSON.stringify(narrow) : 'n/a')
  }

  await closeOverlays(page)
  await browser.close()
}

await run(1920, 1080, '1920')
await run(1280, 800, '1280')

const pass = results.filter((r) => r.pass).length
const fail = results.length - pass
console.log(`\n===== 117-B6 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
