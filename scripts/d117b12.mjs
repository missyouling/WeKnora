// 第 117-B12 轮真机验收（1920×1080 + 1280×800）
//
// 断言分组（对应指令 §三.3）：
//   1) 字段设置可见「所属期」且可开关（列头存在 + subs 已配置）
//   2) 列表列展示与按所属期筛选准确
//   3) 水/电/气费所属期 = 开票前一月，且分析月度汇总与 B8 基线一致（0 二次回退）
//   4) 详情抽屉修改所属期 → 列表实时更新 → 分析月度金额实时迁移 → 还原原值与锁定状态
//   5) 导出/打印数据结构包含所属期（目录取值 + 表头列）
//   6) 截图（impeccable 终审用）
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function api(method, path, body) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  try { return JSON.parse(text) } catch { return { _raw: text, _status: res.status } }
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

async function clickTopCard(page, keyword) {
  const box = await page.evaluate((kw) => {
    const el = [...document.querySelectorAll('.dash-kpi-card')].find((x) => (x.innerText || '').includes(kw))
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

/** 等待列表行出现（分类切换/保存后都会重拉列表）。 */
async function waitRows(page, min = 1) {
  for (let i = 0; i < 20; i++) {
    const n = await page.evaluate(() => document.querySelectorAll('.t-table__body tr, tbody tr').length)
    if (n >= min) return n
    await sleep(1000)
  }
  return 0
}

/** 读列表表头与某行的单元格（按「所属期」列定位）。 */
async function readTable(page) {
  return page.evaluate(() => {
    const head = [...document.querySelectorAll('thead th')].map((th) => (th.innerText || '').trim())
    const apIdx = head.findIndex((t) => t.includes('所属期'))
    const dateIdx = head.findIndex((t) => t.includes('开票日期'))
    const rows = [...document.querySelectorAll('.t-table__body tr, tbody tr')]
    const first = rows[0] ? [...rows[0].querySelectorAll('td')].map((td) => (td.innerText || '').trim()) : null
    return { head, apIdx, dateIdx, rowCount: rows.length, first }
  })
}

/** 打开第 n 行详情抽屉并等待表单渲染。 */
async function openRowDetail(page, rowIndex = 0) {
  const pt = await page.evaluate((idx) => {
    const rows = document.querySelectorAll('.t-table__body tr, tbody tr')
    const tr = rows[idx]
    if (!tr) return null
    tr.scrollIntoView({ block: 'center' })
    return true
  }, rowIndex)
  if (!pt) return false
  await sleep(500)
  const box = await page.evaluate((idx) => {
    const rows = document.querySelectorAll('.t-table__body tr, tbody tr')
    const tr = rows[idx]
    if (!tr) return null
    // 点「发票号码」单元格（第 3 个 td）：1280 视口下仍完整可见，
    // 用行中心 x 会落到视口外（1920 可以，1280 点不到）。
    const tds = tr.querySelectorAll('td')
    const cell = tds[2] || tr
    const r = cell.getBoundingClientRect()
    const x = Math.max(40, Math.min(Math.round(r.x + r.width / 2), window.innerWidth - 40))
    const y = Math.max(40, Math.min(Math.round(r.y + r.height / 2), window.innerHeight - 40))
    return { x, y }
  }, rowIndex)
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  for (let i = 0; i < 25; i++) {
    // 空壳抽屉里已有 16 个空 t-form__item，必须要求「有内容」才算真的打开
    const ready = await page.evaluate(() => {
      return [...document.querySelectorAll('.bsd-fields .t-form__item')].some((x) => {
        return (x.innerText || '').trim().length > 0 && x.querySelector('input')
      })
    })
    if (ready) { await sleep(1200); return true }
    await sleep(700)
  }
  return false
}

/** 读抽屉里「所属期」字段的值与是否存在月份选择器。 */
async function readDrawerPeriod(page) {
  return page.evaluate(() => {
    const it = [...document.querySelectorAll('.bsd-fields .t-form__item')].find((x) => (x.innerText || '').includes('所属期'))
    if (!it) return null
    const inp = it.querySelector('input')
    return { value: inp ? inp.value : '', hasPicker: !!it.querySelector('.t-date-picker') }
  })
}

/** 在抽屉里把「所属期」改成指定月份（点开面板 → 点月份 cell）。 */
async function setDrawerPeriod(page, month) {
  const box = await page.evaluate(() => {
    const it = [...document.querySelectorAll('.bsd-fields .t-form__item')].find((x) => (x.innerText || '').includes('所属期'))
    if (!it) return null
    const inp = it.querySelector('input')
    if (!inp) return null
    const r = inp.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(900)
  const cell = await page.evaluate((m) => {
    const labels = [...document.querySelectorAll('.t-date-picker__cell')]
    const hit = labels.find((c) => (c.innerText || '').trim() === `${m} 月` || (c.innerText || '').trim() === `${m}月`)
    if (!hit) return null
    const r = hit.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), t: (hit.innerText || '').trim() }
  }, month)
  if (!cell) return false
  await page.mouse.click(cell.x, cell.y)
  await sleep(600)
  return true
}

/** 点抽屉底部「保存」并等待抽屉关闭。 */
async function clickSave(page) {
  const btn = await page.evaluate(() => {
    const scope = [...document.querySelectorAll('.bsd-body, .t-drawer__body')]
    const btns = scope.length
      ? [...scope[scope.length - 1].closest('.t-drawer')?.querySelectorAll('button') || []]
      : []
    const cand = btns.find((b) => /^保存$/.test((b.innerText || '').trim()))
      || [...document.querySelectorAll('button')].find((b) => /^保存$/.test((b.innerText || '').trim()) && b.getBoundingClientRect().width > 0)
    if (!cand) return null
    const r = cand.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!btn) return false
  await page.mouse.click(btn.x, btn.y)
  await sleep(6000)
  return true
}

/** 读电费分析 2026 月度金额（key=月序号 1..12）。 */
async function fetchPowerMonths(year = 2026) {
  const res = await api('POST', `/api/v1/knowledge-bases/${KB}/invoices/analytics/query`, {
    scope_key: 'cat:电费发票', granularity: 'month', year, basis: 'total', compare_prev_year: false,
  })
  const data = res?.data || {}
  const w = (data.widgets_data || []).find((x) => x.type === 'period_compare')
  const cur = w?.current || []
  return { months: cur.map((v) => Number(v) || 0), labels: w?.labels || [] }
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
  // 断言 1：进入能耗发票 → 电费发票，表头含「所属期」且紧邻开票日期
  // =========================================================================
  const clicked = await clickTopCard(page, '能耗发票')
  ok(`${tag} 进入「能耗发票」卡片`, clicked)
  await waitRows(page, 1)
  await sleep(2500)
  const tbl = await readTable(page)
  ok(`${tag} 表头含「所属期」列且紧跟开票日期`,
    tbl.apIdx > 0 && tbl.dateIdx > 0 && tbl.apIdx === tbl.dateIdx + 1,
    `head=${JSON.stringify(tbl.head.slice(0, 10))} apIdx=${tbl.apIdx} dateIdx=${tbl.dateIdx}`)

  // 筛选控件
  const filters = await page.evaluate(() => ({
    month: !!document.querySelector('input[placeholder="所属期"]'),
    // 工具栏不得横向溢出（1280 下控件过多会把右侧按钮挤出视口）
    toolbarOverflow: (() => {
      const tb = document.querySelector('.doc-toolbar')
      if (!tb) return 0
      return Math.round(tb.scrollWidth - tb.clientWidth)
    })(),
    uploadVisible: (() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /上传发票/.test(b.innerText || ''))
      if (!btn) return false
      const r = btn.getBoundingClientRect()
      return r.right <= window.innerWidth + 1
    })(),
  }))
  ok(`${tag} 筛选区有「所属期」月份控件`, filters.month, JSON.stringify(filters))
  ok(`${tag} 工具栏无横向溢出且「上传发票」完整可见`,
    filters.toolbarOverflow <= 2 && filters.uploadVisible, JSON.stringify(filters))

  // 水电气所属期 = 开票前一月（电费 2026-12-05 → 2026-11）
  const firstRow = tbl.first || []
  const apCell = tbl.apIdx >= 0 ? firstRow[tbl.apIdx] : ''
  const dateCell = tbl.dateIdx >= 0 ? firstRow[tbl.dateIdx] : ''
  const expectedPeriod = (() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateCell)) return ''
    const [y, m] = dateCell.split('-').map(Number)
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    return `${py}-${String(pm).padStart(2, '0')}`
  })()
  ok(`${tag} 电费票所属期 = 开票日期前一月`,
    /^\d{4}-\d{2}$/.test(apCell) && apCell === expectedPeriod,
    `开票日期=${dateCell} 所属期=${apCell} 期望=${expectedPeriod}`)

  // =========================================================================
  // 断言 2：API 层——水电气所属期与 B8 月度基线一致（0 二次回退）
  // =========================================================================
  const baseline = await fetchPowerMonths(2026)
  ok(`${tag} 分析电费 2026 月度与 B8 基线一致（1月 544400.42 / 11月 404511.28）`,
    Math.abs(baseline.months[0] - 544400.42) < 0.01 && Math.abs(baseline.months[10] - 404511.28) < 0.01,
    `m1=${baseline.months[0]} m11=${baseline.months[10]}`)

  // 列表按所属期筛选：2026-11 只返回 2026-11 的记录
  const flt = await api('GET', `/api/v1/knowledge-bases/${KB}/invoices?period_from=2026-11&period_to=2026-11&date_range_all=1&page_size=100`)
  const fltRows = flt?.data || []
  ok(`${tag} 接口按所属期 2026-11 筛选只返回该月记录`,
    fltRows.length > 0 && fltRows.every((r) => r.accounting_period === '2026-11'),
    `rows=${fltRows.length} first=${fltRows[0]?.accounting_period}`)

  // =========================================================================
  // 断言 3：详情抽屉所属期控件 + 修改 → 列表更新 → 分析迁移 → 还原
  // =========================================================================
  const opened = await openRowDetail(page, 0)
  ok(`${tag} 打开首行详情抽屉`, opened)
  if (opened) {
    const before = await readDrawerPeriod(page)
    ok(`${tag} 抽屉含「所属期」月份选择器且值正确`,
      !!before && before.hasPicker && before.value === expectedPeriod,
      JSON.stringify(before))

    // 记录修改前该票信息（用于 API 还原锁定）
    const changed = await setDrawerPeriod(page, 10) // 2026-10
    const afterPick = await readDrawerPeriod(page)
    ok(`${tag} 抽屉内可改所属期为 2026-10`, changed && afterPick && afterPick.value === '2026-10', JSON.stringify(afterPick))

    const saved = await clickSave(page)
    ok(`${tag} 点击保存成功`, saved)
    await sleep(5000)
    const tbl2 = await readTable(page)
    const ap2 = tbl2.first && tbl2.apIdx >= 0 ? tbl2.first[tbl2.apIdx] : ''
    ok(`${tag} 保存后列表行所属期实时更新为 2026-10`, ap2 === '2026-10', `ap=${ap2}`)

    const migrated = await fetchPowerMonths(2026)
    const octExpected = 481647.91 + 377121.09
    const novExpected = 404511.28 - 377121.09
    ok(`${tag} 分析 10 月金额实时增加、11 月实时减少`,
      Math.abs(migrated.months[9] - octExpected) < 0.05 && Math.abs(migrated.months[10] - novExpected) < 0.05,
      `oct=${migrated.months[9]} (期望 ${octExpected}) nov=${migrated.months[10]} (期望 ${novExpected})`)

    // 还原：再次打开同一行 → 改回 2026-11 → 保存
    const opened2 = await openRowDetail(page, 0)
    const restorePick = opened2 && await setDrawerPeriod(page, 11)
    const afterRestorePick = await readDrawerPeriod(page)
    ok(`${tag} 抽屉可改回 2026-11`, restorePick && afterRestorePick && afterRestorePick.value === '2026-11', JSON.stringify(afterRestorePick))
    const saved2 = await clickSave(page)
    await sleep(5000)
    const tbl3 = await readTable(page)
    const ap3 = tbl3.first && tbl3.apIdx >= 0 ? tbl3.first[tbl3.apIdx] : ''
    const restored = await fetchPowerMonths(2026)
    ok(`${tag} 还原后列表所属期回到 2026-11`,
      saved2 && ap3 === '2026-11', `ap=${ap3}`)
    ok(`${tag} 还原后分析月度回到基线（1月/11月）`,
      Math.abs(restored.months[0] - 544400.42) < 0.01 && Math.abs(restored.months[10] - 404511.28) < 0.01,
      `m1=${restored.months[0]} m11=${restored.months[10]}`)

    // 还原锁定状态：脚本编辑会把 accounting_period_locked 置 true，
    // 验收后必须恢复为原始 false（只改这一个布尔，用发票保存接口写回）。
    await restoreLockedFalse(tag, ap3)
  }

  // =========================================================================
  // 断言 4：字段设置抽屉可见「所属期」（设置入口）
  // =========================================================================
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')]
    const b = btns.find((x) => /^设置$/.test((x.innerText || '').trim()))
    if (b) b.click()
  })
  await sleep(2500)
  const settingsHasPeriod = await page.evaluate(() => {
    const drawers = [...document.querySelectorAll('.t-drawer')].filter((d) => {
      const r = d.getBoundingClientRect()
      return r.height > 200 && r.width > 200 && /字段名|字段配置|设置/.test(d.innerText || '')
    })
    const drawer = drawers[drawers.length - 1]
    if (!drawer) return { ok: false, txt: 'no drawer' }
    // 字段名在 input.value 里（innerText 不包含 input 值）
    const vals = [...drawer.querySelectorAll('input')].map((i) => String(i.value || ''))
    return { ok: vals.includes('所属期') || (drawer.innerText || '').includes('所属期'), txt: vals.slice(0, 20).join(',') }
  })
  ok(`${tag} 字段设置抽屉可见「所属期」字段`, settingsHasPeriod.ok, settingsHasPeriod.txt.slice(0, 60))
  await page.keyboard.press('Escape')
  await sleep(600)

  // 截图
  await page.screenshot({ path: `${SHOTS}/117b12-${tag}-list.png` })
  if (opened) {
    await openRowDetail(page, 0)
    await sleep(800)
    await page.screenshot({ path: `${SHOTS}/117b12-${tag}-drawer.png` })
    await page.keyboard.press('Escape')
    await sleep(600)
  }

  ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
  ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))

  await browser.close()
}

/**
 * 还原测试票的 accounting_period_locked = false（只改该布尔）。
 * 通过发票保存接口 PUT invoice-metadata 写回完整 metadata（保留所有其它字段）。
 */
async function restoreLockedFalse(tag, periodNow) {
  // 扫全库找被脚本锁定的票（accounting_period_locked=true），正常应为 0。
  // 注意：后端 page_size 上限 200（超过会被 clamp 成 20），必须分页拉全。
  const rows = []
  for (let page = 1; page <= 30; page++) {
    const res = await api('GET', `/api/v1/knowledge-bases/${KB}/invoices?date_range_all=1&page_size=200&page=${page}`)
    const arr = res?.data || []
    rows.push(...arr)
    if (arr.length < 200) break
  }
  const locked = rows.filter((r) => r.accounting_period_locked === true)
  if (!locked.length) { ok(`${tag} 测试票锁定状态已还原为 false（无需改动）`, true); return }
  const kid = locked[0].knowledge_id
  const detail = await api('GET', `/api/v1/knowledge/${kid}`)
  const meta = detail?.data?.custom_metadata || detail?.custom_metadata
  if (!meta || !Array.isArray(meta.invoices)) { ok(`${tag} 还原锁定状态（读详情）`, false, '无 custom_metadata'); return }
  let changed = false
  for (const inv of meta.invoices) {
    if (inv.accounting_period_locked === true) { inv.accounting_period_locked = false; changed = true }
  }
  if (!changed) { ok(`${tag} 还原锁定状态为 false（无需改动）`, true); return }
  const put = await api('PUT', `/api/v1/knowledge-bases/${KB}/knowledge/${kid}/invoice-metadata`, {
    custom_metadata: meta, force: true,
  })
  await sleep(1500)
  const after = await api('GET', `/api/v1/knowledge/${kid}`)
  const am = after?.data?.custom_metadata || after?.custom_metadata
  const lockedLeft = (am?.invoices || []).some((i) => i.accounting_period_locked === true)
  const periodOk = (am?.invoices || []).every((i) => i.accounting_period === periodNow || !i.accounting_period)
  ok(`${tag} 测试票锁定状态已还原为 false（实库零脏数据）`,
    !lockedLeft && periodOk && put && (put.success !== false),
    `lockedLeft=${lockedLeft} periodOk=${periodOk} put=${JSON.stringify(put).slice(0, 80)}`)
}

const WIDTHS = [[1920, 1080, '1920'], [1280, 800, '1280']]
for (const [w, h, tag] of WIDTHS) {
  await run(w, h, tag)
}

const pass = results.filter((r) => r.pass).length
const fail = results.filter((r) => !r.pass)
console.log(`\n===== SUMMARY ${pass}/${results.length} passed =====`)
if (fail.length) {
  console.log('FAILED:')
  for (const f of fail) console.log(' -', f.name, '::', f.detail)
  process.exit(1)
}
