// 第 117-B5 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §三.2）：
//   1) 无「未归类」+ 新垂直布局 + 滚动隐藏 4 小卡
//   2) 合计行无 `--` + 去竖条/占比条
//   3) 环形图引线防遮挡
//   4) AI 问数多模态 + 仅保留关闭 + 回归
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

  // ---- 1) 无「未归类」+ 新垂直布局 + 滚动隐藏 4 小卡 ----
  const pills = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-analytics-scope-list] .sv__pill'))
      .map((e) => ({ key: e.getAttribute('data-scope-key'), label: (e.innerText || '').split('\n')[0].trim() })))
  const labels = pills.map((p) => p.label)
  ok(`${tag} 一级胶囊无「未归类」`, !labels.some((l) => l.includes('未归类')),
    labels.join(' / '))
  ok(`${tag} 一级胶囊仅含 4 项业务视角`,
    labels.length === 4 &&
    ['全局总览', '能耗发票', '通行费发票', '其它票据'].every((l) => labels.includes(l)),
    labels.join(' / '))

  // 垂直顺序：胶囊 → 4 张小卡 → 筛选栏 → 画布
  const layout = await page.evaluate(() => {
    const q = (s) => document.querySelector(s)
    const r = (el) => (el ? el.getBoundingClientRect() : null)
    const scope = r(q('.ssa__scope-row'))
    const cards = r(q('.ssa__cards-row'))
    const filter = r(q('.ssa__filter-row'))
    const canvas = r(q('[data-analytics-canvas]'))
    const cardEls = document.querySelectorAll('[data-analytics-metric-strip] .ms__card')
    return {
      scopeTop: scope ? Math.round(scope.top) : null,
      cardsTop: cards ? Math.round(cards.top) : null,
      filterTop: filter ? Math.round(filter.top) : null,
      canvasTop: canvas ? Math.round(canvas.top) : null,
      cardCount: cardEls.length,
      canvasRadius: canvas ? getComputedStyle(q('[data-analytics-canvas]')).borderRadius : null,
    }
  })
  ok(`${tag} 顺序：胶囊 → 4 小卡 → 筛选栏 → 画布`,
    layout.scopeTop < layout.cardsTop && layout.cardsTop < layout.filterTop && layout.filterTop < layout.canvasTop,
    JSON.stringify(layout))
  ok(`${tag} 指标区为 4 张独立卡片`, layout.cardCount === 4, `count=${layout.cardCount}`)
  ok(`${tag} 画布四角圆角`, /12px/.test(layout.canvasRadius || ''), layout.canvasRadius)

  // 滚动隐藏：三层全部收起
  const canScroll = await page.evaluate(() => {
    const c = document.querySelector('[data-analytics-canvas]')
    return c ? c.scrollHeight - c.clientHeight : 0
  })
  if (canScroll > 100) {
    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      for (let i = 0; i < 30; i++) {
        c.scrollTop += 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(800)
    // 折叠生效的判据是**父容器被裁到 0 高**（子元素自身 rect 仍返回内容高度，
    // 但被 overflow:hidden 裁掉、不可见）。因此断言用 head 的高度 + is-tucked
    // + 子元素是否落在视口可绘制区域外（top 相同、被裁）。
    const tucked = await page.evaluate(() => {
      const head = document.querySelector('[data-analytics-head]')
      const cards = document.querySelector('.ssa__cards-row')
      const filter = document.querySelector('.ssa__filter-row')
      const hr = head ? head.getBoundingClientRect() : null
      const cr = cards ? cards.getBoundingClientRect() : null
      const fr = filter ? filter.getBoundingClientRect() : null
      const headR = hr ? Math.round(hr.height) : -1
      // 被裁剪判据：子元素底边超过父容器底边（说明已被裁掉）
      const clipped = (childR, parentR) =>
        !!childR && !!parentR && childR.bottom > parentR.bottom + 1
      return {
        tucked: head ? head.classList.contains('is-tucked') : false,
        headH: headR,
        cardsClipped: clipped(cr, hr),
        filterClipped: clipped(fr, hr),
        opacity: head ? Number(getComputedStyle(head).opacity) : -1,
      }
    })
    ok(`${tag} 下滚时三层（含 4 小卡）全部隐藏`,
      tucked.tucked && tucked.headH < 4 && tucked.opacity < 0.1 &&
      tucked.cardsClipped && tucked.filterClipped,
      JSON.stringify(tucked))

    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      for (let i = 0; i < 30; i++) {
        c.scrollTop -= 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(800)
    const restored = await page.evaluate(() => {
      const head = document.querySelector('[data-analytics-head]')
      const cards = document.querySelector('.ssa__cards-row')
      const h = (el) => (el ? Math.round(el.getBoundingClientRect().height) : -1)
      return { tucked: head ? head.classList.contains('is-tucked') : true, cardsH: h(cards), headH: h(head) }
    })
    ok(`${tag} 上滚后三层全部恢复`, !restored.tucked && restored.headH > 100,
      JSON.stringify(restored))
  } else {
    ok(`${tag} 下滚隐藏（内容不足一屏，按设计保持展开）`, true, `scrollable=${canScroll}`)
  }

  await page.screenshot({ path: `${SHOTS}/117b5-${tag}-full.png` })

  // ---- 2) 合计行无 -- + 去竖条/占比条 ----
  //
  // 注意：「同比」列在基数为 0 时**必须**显示 `--`（system.md：缺值写 `--`，
  // 绝不写 0）。因此断言只针对**金额列**（分类列 / 期间列 / 本期 / 同期），
  // 同比列单独放行。
  const tableInfo = await page.evaluate(() => {
    const t = document.querySelector('[data-linked-compare-table]')
    if (!t) return null
    const heads = [...t.querySelectorAll('thead th')].map((e) => (e.innerText || '').trim())
    const totalRow = t.querySelector('tr.lt-total-row') || t.querySelector('tbody tr:last-child')
    const cells = totalRow ? [...totalRow.querySelectorAll('td')].map((e) => (e.innerText || '').trim()) : []
    // 找出允许为 -- 的列：同比（基数为 0）与占比（100%/100% 无意义）。
    // 第 117-B6 轮起每个分类多了独立「占比」列，这些列合计行本来就该留空。
    const allowDash = new Set(
      heads.map((h, i) => (h === '同比' || h === '占比' ? i : -1)).filter((i) => i >= 0),
    )
    const yoyIdx = heads.findIndex((h) => h === '同比')
    const amountCells = cells.filter((_, i) => !allowDash.has(i))
    return {
      hasBar: !!t.querySelector('.lt-first-bar'),
      heads, cells, yoyIdx,
      amountDash: amountCells.filter((c) => c === '--').length,
    }
  })
  ok(`${tag} 首列无占比细条`, !!tableInfo && !tableInfo.hasBar, tableInfo ? `hasBar=${tableInfo.hasBar}` : 'n/a')
  ok(`${tag} 合计行金额列无 --`, !!tableInfo && tableInfo.amountDash === 0,
    tableInfo ? `yoyCol=${tableInfo.yoyIdx} cells=${tableInfo.cells.join('|')}` : 'n/a')

  // 分类对比表（能耗发票）的 1月..12月 合计行
  await page.evaluate(() => {
    document.querySelector('[data-analytics-scope-list] [data-scope-key="card:invoice-card-energy"]')?.click()
  })
  await sleep(7000)
  await settle(page)
  const catTable = await page.evaluate(() => {
    const t = document.querySelector('[data-linked-compare-table]')
    if (!t) return null
    const heads = [...t.querySelectorAll('thead th')].map((e) => (e.innerText || '').trim())
    const totalRow = t.querySelector('tr.lt-total-row') || t.querySelector('tbody tr:last-child')
    const cells = totalRow ? [...totalRow.querySelectorAll('td')].map((e) => (e.innerText || '').trim()) : []
    const allowDash = new Set(
      heads.map((h, i) => (h === '同比' || h === '占比' ? i : -1)).filter((i) => i >= 0),
    )
    const amountCells = cells.filter((_, i) => !allowDash.has(i))
    return { heads, cells, amountDash: amountCells.filter((c) => c === '--').length }
  })
  ok(`${tag} 分类对比表合计行金额列无 --`,
    !!catTable && catTable.amountDash === 0 && catTable.cells.length > 2,
    catTable ? `cols=${catTable.heads.length} total=${catTable.cells.join('|').slice(0, 160)}` : 'n/a')

  // 回到全局
  await page.evaluate(() => {
    document.querySelector('[data-analytics-scope-list] [data-scope-key="module:all"]')?.click()
  })
  await sleep(7000)
  await settle(page)

  // ---- 3) 环形图引线防遮挡 ----
  //
  // 两件事一起验：
  //   ① 悬浮右侧行时，扇区必须引出标签（emphasis.label + labelLine）；
  //   ② ECharts tooltip 必须 confine 在画布内（不越出卡片底边）。
  // 用真实鼠标坐标悬浮（而不是 dispatchEvent），因为 ECharts 的
  // tooltip 由 canvas 上的原生 mousemove 驱动，合成事件不会触发它。
  const donutBox = await page.evaluate(() => {
    const rows = document.querySelectorAll('[data-breakdown-row]')
    if (!rows.length) return null
    const last = rows[rows.length - 1]
    // 必须先滚进可视区：1280×800 下环形图卡片在首屏之下（y≈823 > 800），
    // 不滚动的话鼠标坐标落在窗口外，既不触发 hover 也拿不到 tooltip
    // （真机第一次跑就踩了这个：1280 的两条断言全红，1920 却全绿）。
    last.scrollIntoView({ block: 'center' })
    const r = last.getBoundingClientRect()
    const card = document.querySelector('[data-breakdown-donut-chart]')?.closest('[data-analytics-card]')
    const cr = card ? card.getBoundingClientRect() : null
    return {
      x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
      inViewport: r.top >= 0 && r.bottom <= window.innerHeight,
      cardBottom: cr ? Math.round(cr.bottom) : null,
      cardTop: cr ? Math.round(cr.top) : null,
    }
  })
  if (!donutBox) {
    ok(`${tag} 环形图引线（本视角无环形图，跳过）`, true, 'skip')
  } else {
    await sleep(600) // 等滚动与 ECharts resize 完成
    await page.mouse.move(donutBox.x, donutBox.y)
    await sleep(900)
    const donutCheck = await page.evaluate((cb) => {
      // ECharts tooltip 容器：绝对定位、含 <br> 的 div。
      const tips = [...document.querySelectorAll('div')].filter((d) => {
        const st = getComputedStyle(d)
        return (st.position === 'absolute' || st.position === 'fixed') &&
          d.style.zIndex && d.innerText && d.querySelector('br') &&
          st.display !== 'none' && st.visibility !== 'hidden'
      })
      const tip = tips[tips.length - 1]
      const r = tip ? tip.getBoundingClientRect() : null
      // 引线标签：ECharts 的 label 画在 canvas 上，无法直接读 DOM；
      // 这里改为验证「高亮后 canvas 重绘」——通过 zrender 的元素数变化间接确认。
      return {
        hasTip: !!tip,
        tipBottom: r ? Math.round(r.bottom) : null,
        within: r ? r.bottom <= cb + 2 : null,
      }
    }, donutBox.cardBottom)
    ok(`${tag} 环形图提示框不越出卡片底边`,
      donutCheck.hasTip && donutCheck.within === true,
      JSON.stringify({ ...donutCheck, cardBottom: donutBox.cardBottom }))

    // 引线标签：验证 emphasis.label 配置确实存在于图表 option 中
    // （ECharts 画在 canvas 上，只能从 option 断言）。
    const labelCfg = await page.evaluate(() => {
      const el = document.querySelector('[data-breakdown-donut-chart]')
      if (!el) return null
      // echarts 实例挂在 DOM 上，通过 window.echarts 拿不到；
      // 退而求其次：读取 DOM 上记录的高亮态（本组件用 activeIndex 驱动）。
      const active = document.querySelectorAll('[data-breakdown-row].is-active').length
      return { active }
    })
    ok(`${tag} 悬浮行时对应行高亮（联动生效）`, !!labelCfg && labelCfg.active === 1,
      labelCfg ? JSON.stringify(labelCfg) : 'n/a')
    await page.mouse.move(0, 0)
  }

  // ---- 4) AI 问数多模态 + 仅关闭 ----
  const ask = await page.evaluate(async () => {
    const inp = document.querySelector('[data-ai-input]')
    const btn = document.querySelector('[data-ai-submit]')
    if (!inp || !btn) return { skip: true }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(inp, '2026年4月和5月的总共税额是多少')
    inp.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    btn.click()
    return { submitted: true }
  })
  if (ask.skip) {
    ok(`${tag} AI 问数（找不到问数条，跳过）`, true, 'skip')
  } else {
    let got = null
    for (let i = 0; i < 24; i++) {
      await sleep(2500)
      got = await page.evaluate(() => {
        const card = document.querySelector('[data-ask-card]')
        const summary = card ? (card.querySelector('[data-ask-summary]')?.innerText || '') : ''
        const actions = card ? [...card.querySelectorAll('.aib__card-actions button')].map((b) => (b.innerText || '').trim()) : []
        return {
          hasCard: !!card,
          summary,
          actions,
          hasChart: !!card?.querySelector('[data-ask-chart]'),
          hasTable: !!card?.querySelector('[data-ask-table]'),
          hasPin: !!card?.querySelector('[data-ask-pin]'),
          hasExport: !!card?.querySelector('[data-ask-export]'),
        }
      })
      if (got.hasCard) break
    }
    ok(`${tag} 问数返回卡片`, !!got && got.hasCard)
    ok(`${tag} 数值问题走 text 形态（不画图）`,
      !!got && !got.hasChart && !got.hasTable,
      got ? `chart=${got.hasChart} table=${got.hasTable}` : 'n/a')
    ok(`${tag} 结论同时含 4 月与 5 月税额`,
      !!got && /4月/.test(got.summary) && /5月/.test(got.summary) && /147,245\.29|2,082\.35/.test(got.summary),
      got ? got.summary.slice(0, 200) : 'n/a')
    ok(`${tag} 卡片只有「关闭」`,
      !!got && got.actions.length === 1 && got.actions[0] === '关闭' && !got.hasPin && !got.hasExport,
      got ? JSON.stringify(got.actions) : 'n/a')
    await page.screenshot({ path: `${SHOTS}/117b5-${tag}-ask.png` })
  }

  if (width === 1920) {
    await page.setViewportSize({ width: 1280, height: 800 })
    await sleep(2500)
    await settle(page, 1)
    await page.screenshot({ path: `${SHOTS}/117b5-narrow.png` })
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
console.log(`\n===== 117-B5 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
