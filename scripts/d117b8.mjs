// 第 117-B8 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应本轮指令 §四.2）：
//   1) 业务列表零重复合计栏（电费→水费→气费，仅 1 条且数值实时准确）
//   2) 水电气归属月校准 + 2025 同比灰柱/表格同期非零 + 单分类不显「不含电费」+ 口径提示
//   3) 删除价税切换 + 折叠态四角/内边界无破损 + 上滚恢复
//   4) 截图（impeccable 终审用）
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const KB_ID = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function closeOverlays(page) {
  await page.keyboard.press('Escape')
  for (let i = 0; i < 12; i++) {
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

/** 打开 TDesign 下拉并按文本选一项（真实鼠标点击）。 */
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

/** 读列表底部「可见」合计栏（原始 tfoot 若未隐藏会多出一条）。 */
function footerProbe() {
  const view = document.querySelector('.doc-list-view')
  if (!view) return { error: 'no-doc-list-view' }
  const foots = [...view.querySelectorAll('.t-table__content tfoot, .biz-foot-host tfoot')]
    .map((t) => {
      const st = getComputedStyle(t)
      const r = t.getBoundingClientRect()
      return {
        inHost: !!t.closest('.biz-foot-host'),
        disp: st.display,
        h: Math.round(r.height),
        text: (t.innerText || '').replace(/\s+/g, ' ').trim(),
      }
    })
    .filter((x) => x.disp !== 'none' && x.h > 0)
  return {
    visibleCount: foots.length,
    texts: foots.map((x) => x.text),
    hostTables: view.querySelectorAll('.biz-foot-host > table.biz-foot-table').length,
    rows: view.querySelectorAll('.t-table__content tbody tr').length,
  }
}

/**
 * 把列表滚到底直到行数不再增长（懒加载分页拉全）。
 * 第 117-B12.2 轮：工具栏移除日期区间后列表默认全量（水费 46 条 / 电费 38 条），
 * 不滚到底合计栏只统计已加载行（40 条），与全量合计不符。
 */
async function loadAllRows(page, timeoutMs = 40000) {
  const start = Date.now()
  let last = -1
  while (Date.now() - start < timeoutMs) {
    const n = await page.evaluate(() => {
      const el = document.querySelector('.t-table__content')
      if (el) el.scrollTop = el.scrollHeight
      return document.querySelectorAll('.doc-list-view .t-table__content tbody tr').length
    })
    if (n > 0 && n === last) return n
    last = n
    await sleep(1200)
  }
  return last
}

async function waitFooterText(page, predicate, timeoutMs = 24000) {
  let last = null
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    last = await page.evaluate(footerProbe)
    if (last && typeof predicate === 'function' && predicate(last)) return last
    await sleep(800)
  }
  return last
}

async function apiQuery(page, body) {
  return page.evaluate(async ({ body, KB_ID }) => {
    const token = localStorage.getItem('weknora_token') || ''
    const res = await fetch(`/api/v1/knowledge-bases/${KB_ID}/invoices/analytics/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    })
    const j = await res.json().catch(() => null)
    return { status: res.status, data: j && j.data ? j.data : j }
  }, { body, KB_ID })
}

async function apiDrill(page, params) {
  return page.evaluate(async ({ params, KB_ID }) => {
    const token = localStorage.getItem('weknora_token') || ''
    const qs = new URLSearchParams(params)
    const res = await fetch(`/api/v1/knowledge-bases/${KB_ID}/invoices/analytics/drill-records?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const j = await res.json().catch(() => null)
    return { status: res.status, data: j && j.data ? j.data : j }
  }, { params, KB_ID })
}

function num(x) {
  const v = Number(String(x ?? '').replace(/,/g, ''))
  return Number.isFinite(v) ? v : 0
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
  // 断言 1：业务列表零重复合计栏（电费 → 水费 → 气费）
  // =========================================================================
  await bootPage(page)
  const cardBox = await page.evaluate(() => {
    const el = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes('能耗发票'))
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  ok(`${tag} 找到「能耗发票」业务卡`, !!cardBox)
  if (cardBox) {
    await page.mouse.click(cardBox.x, cardBox.y)
    // 电费发票（能耗卡默认第一个子标签）
    // 第 117-B12.2 轮：工具栏移除日期区间筛选后列表默认全量（电费 38 条），
    // 合计栏口径随之从「近一月 2 条」变为全量，基线同步为全库合计。
    await loadAllRows(page)
    let cur = await waitFooterText(page, (f) => f.visibleCount >= 1 && /合计/.test((f.texts || []).join('')))
    ok(`${tag} 电费发票底部仅 1 条合计栏`, cur && cur.visibleCount === 1,
      JSON.stringify(cur).slice(0, 240))
    ok(`${tag} 电费发票合计栏数值正确（全量 38 条 · 12,494,508.53）`,
      !!cur && cur.visibleCount === 1 && /12,494,508\.53/.test(cur.texts[0] || ''),
      cur ? (cur.texts[0] || '').slice(0, 100) : 'n/a')

    // 切水费发票
    const clickTab = async (text) => {
      const b = await page.evaluate((t) => {
        const els = [...document.querySelectorAll('.invoice-subview-bar .t-radio-button, [data-invoice-subtab]')]
        const hit = els.find((e) => (e.innerText || '').trim().includes(t))
        if (!hit) return null
        const r = hit.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      }, text)
      if (!b) return false
      await page.mouse.click(b.x, b.y)
      return true
    }
    const clickedWater = await clickTab('水费')
    ok(`${tag} 可切换到水费发票`, clickedWater)
    if (clickedWater) {
      await loadAllRows(page)
      cur = await waitFooterText(page, (f) => f.visibleCount === 1 && /136,028\.12/.test((f.texts || []).join('')))
      ok(`${tag} 水费发票底部仅 1 条合计栏`, cur && cur.visibleCount === 1,
        JSON.stringify(cur).slice(0, 240))
      const wt = (cur && cur.texts && cur.texts[0]) || ''
      ok(`${tag} 水费合计栏精确更新为水费（全量 46 条 · 143,113.40 / 3,469.42 / 136,028.12）`,
        /143,113\.40/.test(wt) && /3,469\.42/.test(wt) && /136,028\.12/.test(wt),
        wt.slice(0, 120))
      ok(`${tag} 水费合计栏无电费旧值残留（404,511.28）`,
        !/404,511\.28/.test(wt), wt.slice(0, 120))
    }

    const clickedGas = await clickTab('气费')
    ok(`${tag} 可切换到气费发票`, clickedGas)
    if (clickedGas) {
      await loadAllRows(page)
      cur = await waitFooterText(page, (f) => {
        const t = (f.texts || []).join(' ')
        return f.visibleCount === 1 && /27,209\.26/.test(t)
      })
      const gt = (cur && cur.texts && cur.texts[0]) || ''
      ok(`${tag} 气费发票底部仅 1 条合计栏`, cur && cur.visibleCount === 1,
        JSON.stringify(cur).slice(0, 240))
      ok(`${tag} 气费合计栏精确更新为气费（全量 24 条 · 27,209.26）且无电费/水费旧值残留`,
        /27,209\.26/.test(gt) && !/12,494,508\.53/.test(gt) && !/136,028\.12/.test(gt), gt.slice(0, 120))
    }
  }
  await page.screenshot({ path: `${SHOTS}/117b8-${tag}-list.png` })

  // =========================================================================
  // 进入数据分析
  // =========================================================================
  await bootPage(page)
  const entered = await openAnalytics(page)
  ok(`${tag} 进入分析工作台`, entered)
  if (!entered) { await browser.close(); return }
  await settle(page)

  // =========================================================================
  // 断言 3：删除价税切换 + 折叠态边缘无破损
  // =========================================================================
  const barInfo = await page.evaluate(() => {
    const fb = document.querySelector('[data-analytics-filter-bar]')
    const text = fb ? fb.innerText || '' : ''
    return {
      hasBasis: !!document.querySelector('[data-analytics-basis]'),
      hasLabels: /价税合计|不含税/.test(text),
      text: text.replace(/\s+/g, ' ').slice(0, 120),
    }
  })
  ok(`${tag} 工具栏无「价税合计 / 不含税」切换`,
    !barInfo.hasBasis && !barInfo.hasLabels, JSON.stringify(barInfo))

  // 先滚到中部再连续下滚，触发折叠
  const room = await page.evaluate(() => {
    const c = document.querySelector('[data-analytics-canvas]')
    return c ? c.scrollHeight - c.clientHeight : 0
  })
  if (room > 100) {
    await page.evaluate(async () => {
      const c = document.querySelector('[data-analytics-canvas]')
      c.scrollTop = 200
      c.dispatchEvent(new Event('scroll', { bubbles: true }))
      await new Promise((r) => setTimeout(r, 120))
      for (let i = 0; i < 20; i++) {
        c.scrollTop += 40
        c.dispatchEvent(new Event('scroll', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 30))
      }
    })
    await sleep(900)
    const tucked = await page.evaluate(() => {
      const outer = document.querySelector('.ssa')
      const head = document.querySelector('[data-analytics-head]')
      const canvas = document.querySelector('[data-analytics-canvas]')
      const cardEls = [...document.querySelectorAll('[data-analytics-canvas] [data-analytics-card]')]
      const cs = getComputedStyle(outer)
      const or = outer.getBoundingClientRect()
      const cr = canvas.getBoundingClientRect()
      const oob = cardEls.filter((el) => {
        const r = el.getBoundingClientRect()
        return r.left < or.left - 1 || r.right > or.right + 1
      }).length
      return {
        tucked: head ? head.classList.contains('is-tucked') : false,
        headH: head ? Math.round(head.getBoundingClientRect().height) : -1,
        radii: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomLeftRadius, cs.borderBottomRightRadius],
        overflow: cs.overflow,
        outer: { t: Math.round(or.top), l: Math.round(or.left), r: Math.round(or.right), b: Math.round(or.bottom) },
        canvas: { t: Math.round(cr.top), l: Math.round(cr.left), r: Math.round(cr.right), b: Math.round(cr.bottom) },
        oob,
      }
    })
    ok(`${tag} 下滚触发顶部折叠`, tucked.tucked && tucked.headH < 4, JSON.stringify({ tucked: tucked.tucked, headH: tucked.headH }))
    ok(`${tag} 折叠态外层灰底容器四角仍 12px 圆角且 overflow hidden`,
      tucked.radii.every((r) => r === '12px') && tucked.overflow === 'hidden', JSON.stringify(tucked.radii))
    ok(`${tag} 折叠态画布（含滚动条）严格位于外容器圆角安全区内`,
      tucked.canvas.t - tucked.outer.t >= 10 &&
      tucked.canvas.b <= tucked.outer.b - 10 &&
      tucked.canvas.l - tucked.outer.l >= 10 &&
      tucked.canvas.r <= tucked.outer.r - 10,
      `outer=${JSON.stringify(tucked.outer)} canvas=${JSON.stringify(tucked.canvas)}`)
    ok(`${tag} 折叠态卡片无越界`, tucked.oob === 0, `oob=${tucked.oob}`)
    await page.screenshot({ path: `${SHOTS}/117b8-${tag}-tucked.png` })

    // 真实滚轮向上恢复
    const cbox = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const r = c.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    await page.mouse.move(cbox.x, cbox.y)
    await page.mouse.wheel(0, -160)
    await sleep(900)
    const restored = await page.evaluate(() => {
      const head = document.querySelector('[data-analytics-head]')
      return {
        tucked: head ? head.classList.contains('is-tucked') : true,
        h: head ? Math.round(head.getBoundingClientRect().height) : -1,
      }
    })
    // 第 117-B9 轮：工具栏已上提到灰底容器外，折叠区只剩 KPI 行（展开高约 78px）
    ok(`${tag} 上滚后顶部恢复展开`, !restored.tucked && restored.h > 60, JSON.stringify(restored))
    // 滚回顶部并展开，便于后续截图/交互
    await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      if (c) { c.scrollTop = 0; c.dispatchEvent(new Event('scroll', { bubbles: true })) }
    })
    await sleep(600)
  } else {
    ok(`${tag} 下滚隐藏（内容不足一屏，保持展开）`, true, `room=${room}`)
  }

  await page.screenshot({ path: `${SHOTS}/117b8-${tag}-expanded.png` })

  // =========================================================================
  // 断言 2：水电气归属月 + 2025 同比灰柱 + 单分类不含电费 + 口径提示
  // =========================================================================
  const picked = await pickSelect(page, '[data-analytics-scope-select]', '电费发票')
  ok(`${tag} 视角下拉可切到单分类「电费发票」`, picked)
  if (picked) {
    await settle(page)
    const scopeInfo = await page.evaluate(() => {
      const exclude = document.querySelector('[data-analytics-exclude-toggle]')
      const cards = [...document.querySelectorAll('[data-analytics-blueprint] [data-analytics-card]')]
      const firstCard = cards[0] || null
      const metas = cards.map((c) => (c.querySelector('.ac__meta')?.innerText || '').trim())
      return {
        hasExclude: !!exclude,
        title: firstCard ? (firstCard.querySelector('.ac__title')?.innerText || '').trim() : '',
        meta: firstCard ? (firstCard.querySelector('.ac__meta')?.innerText || '').trim() : '',
        metas,
      }
    })
    ok(`${tag} 单分类电费不渲染「不含电费」开关`, !scopeInfo.hasExclude, JSON.stringify(scopeInfo))
    // 第 117-B12.1 轮：全分类统一前一月 → 文案去掉「水电气」限定
    ok(`${tag} 主图顶栏副注含归属月口径提示`,
      /按所属期（默认取开票前一月）/.test(scopeInfo.meta),
      scopeInfo.meta)

    // 图表：2 个柱状系列（本期 + 去年同期灰柱），灰柱非全 0
    const chartInfo = await page.evaluate(() => {
      const el = document.querySelector('[data-period-compare-chart]')
      const inst = el && el.__daChart
      if (!inst || inst.isDisposed()) return { error: 'no-chart-instance' }
      const opt = inst.getOption()
      const series = (opt.series || []).map((s) => {
        const data = (s.data || []).map((x) => Number(x && typeof x === 'object' ? x.value : x) || 0)
        return { name: s.name || '', type: s.type || '', data }
      })
      return { series }
    })
    ok(`${tag} 月度支出走势实例可读`, !chartInfo.error, JSON.stringify(chartInfo).slice(0, 120))
    if (!chartInfo.error) {
      const bars = chartInfo.series.filter((s) => s.type === 'bar')
      const prevSeries = bars.find((s) => /去年/.test(s.name))
      ok(`${tag} 主图存在 2 个柱状系列（本期 + 去年同期灰柱）`,
        bars.length >= 2 && !!prevSeries, bars.map((s) => s.name).join('|'))
      ok(`${tag} 去年同期灰柱存在且高度 > 0`,
        !!prevSeries && prevSeries.data.some((v) => v > 0),
        prevSeries ? `nonzero=${prevSeries.data.filter((v) => v > 0).length}/12 max=${Math.max(...prevSeries.data)}` : 'n/a')
    }

    // 表格「同期」列非全 0
    const tableInfo = await page.evaluate(() => {
      const root = document.querySelector('[data-linked-compare-table]')
      if (!root) return { error: 'no-table' }
      const ths = [...root.querySelectorAll('thead th')].map((th) => (th.innerText || '').trim())
      const prevIdx = ths.findIndex((t) => t === '同期')
      const yoyIdx = ths.findIndex((t) => t === '同比')
      const rows = [...root.querySelectorAll('tbody tr')]
      const prevVals = rows.map((tr) => {
        const tds = [...tr.querySelectorAll('td')]
        return prevIdx >= 0 && tds[prevIdx] ? (tds[prevIdx].innerText || '').trim() : ''
      })
      return { ths, prevIdx, yoyIdx, prevVals, bodyRows: rows.length }
    })
    ok(`${tag} 分期对比表含「同期 / 同比」列`,
      !tableInfo.error && tableInfo.prevIdx >= 0 && tableInfo.yoyIdx >= 0,
      tableInfo.error ? tableInfo.error : tableInfo.ths.join('|'))
    if (!tableInfo.error) {
      const nz = tableInfo.prevVals.filter((v) => num(v) > 0).length
      ok(`${tag} 分期对比表「同期」列非全 0.00`, nz > 0,
        `nonzero=${nz}/${tableInfo.prevVals.length} sample=${tableInfo.prevVals.slice(0, 4).join(',')}`)
    }

    // 接口层核对 2026 电费：归属月回退 + previous 非零
    const api2026 = await apiQuery(page, {
      scope_key: 'cat:电费发票', granularity: 'month', year: 2026, basis: 'total', compare_prev_year: true,
    })
    const w2026 = (api2026.data && api2026.data.widgets_data || []).find((w) => w.type === 'period_compare')
    ok(`${tag} 接口 2026 电费返回 period_compare`,
      api2026.status === 200 && !!w2026, `status=${api2026.status}`)
    if (w2026) {
      const cur = (w2026.current || []).map(Number)
      const prev = (w2026.previous || []).map(Number)
      // 归属月：2026-01 应为 2026-02 开票的 544,400.42；2026-12 为 0（2026-12 开票已归属 11 月）
      ok(`${tag} 接口 2026 电费按归属月校准（1 月=544400.42 / 12 月=0）`,
        Math.abs(cur[0] - 544400.42) < 0.02 && Math.abs(cur[11]) < 0.02,
        `jan=${cur[0]} dec=${cur[11]}`)
      const nzPrev = prev.filter((v) => v > 0).length
      ok(`${tag} 接口 2026 电费 previous 去年同期非全 0`,
        nzPrev >= 11 && Math.abs(prev[0] - 592136.89) < 0.02 && Math.abs(prev[11] - 621303.56) < 0.02,
        `nonzero=${nzPrev} jan=${prev[0]} dec=${prev[11]}`)
    }

    // 切到 2025 年：1~12 月归属月分布合理（2026-01 开票已归 2025-12）
    const pickedYear = await pickSelect(page, '[data-analytics-year]', '2025 年')
    ok(`${tag} 年份下拉可切到 2025 年`, pickedYear)
    if (pickedYear) {
      await settle(page)
      const api2025 = await apiQuery(page, {
        scope_key: 'cat:电费发票', granularity: 'month', year: 2025, basis: 'total', compare_prev_year: true,
      })
      const w2025 = (api2025.data && api2025.data.widgets_data || []).find((w) => w.type === 'period_compare')
      ok(`${tag} 接口 2025 电费返回 period_compare`, api2025.status === 200 && !!w2025)
      if (w2025) {
        const cur = (w2025.current || []).map(Number)
        const nonzeroMonths = cur.map((v, i) => (v > 0 ? i + 1 : 0)).filter(Boolean)
        ok(`${tag} 2025 电费 12 个月归属分布完整（原 2026-01 开票归入 2025-12）`,
          nonzeroMonths.length === 12 &&
          Math.abs(cur[0] - 592136.89) < 0.02 &&
          Math.abs(cur[11] - 621303.56) < 0.02,
          `months=${nonzeroMonths.join(',')} jan=${cur[0]} dec=${cur[11]}`)
      }
      // drill-records：点 2025年12月 电费行，展开的是 2026-01 开票的票（返回原始日期）
      const drill = await apiDrill(page, {
        scope_key: 'cat:电费发票', granularity: 'month', year: '2025', period_key: '2025-12', limit: '20',
      })
      const recs = Array.isArray(drill.data) ? drill.data : []
      ok(`${tag} 2025-12 电费下钻命中 2026-01 开票票据且返回原始 invoice_date`,
        drill.status === 200 && recs.length > 0 && recs.every((r) => String(r.invoice_date || '').startsWith('2026-01')),
        `n=${recs.length} dates=${recs.slice(0, 3).map((r) => r.invoice_date).join(',')}`)
    }
  }

  // =========================================================================
  // 截图 + 1280 窄屏无横向溢出（1920 跑完后缩窗复核）
  // =========================================================================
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
    await settle(page, 1)
    await page.screenshot({ path: `${SHOTS}/117b8-narrow.png` })
    const narrow = await page.evaluate(() => {
      const c = document.querySelector('[data-analytics-canvas]')
      const ssa = document.querySelector('.ssa')
      return {
        scrollW: c ? c.scrollWidth : 0,
        clientW: c ? c.clientWidth : 0,
        radius: ssa ? getComputedStyle(ssa).borderTopLeftRadius : '',
      }
    })
    ok(`${tag} 缩到 1280 后无横向溢出`, narrow.scrollW <= narrow.clientW + 2, JSON.stringify(narrow))
    ok(`${tag} 缩到 1280 后外层圆角仍 12px`, narrow.radius === '12px', narrow.radius)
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
console.log(`\n===== 117-B8 真机验收：${pass} 通过 / ${fail} 失败 / 共 ${results.length} =====`)
if (fail) {
  console.log('失败项：')
  results.filter((r) => !r.pass).forEach((r) => console.log(` - ${r.name} :: ${r.detail}`))
  process.exitCode = 1
}
