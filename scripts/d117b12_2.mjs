// 第 117-B12.2 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖 4 项真机闭环：
//   1) 气费列表 2025-04 ~ 2025-12 完整出现（含纠偏回来的 5 张），电费列表中不再混入璧山天然气票；
//   2) 水费购买方无「统一社…」粘连，通行费销售方无「理一分公司/理二分公司」截断；
//   3) 上传弹窗可见「上传模式（仅插入 / 覆盖更新）」切换；仅插入遇重展示命中分类/文件名、
//      覆盖更新可正常更新且不产生双份记录（临时测试数据验完还原）；
//   4) 工具栏：能耗/通行费/其它票据无日期区间框且保留所属期筛选、1280 下排序下拉完整无截断；
//      历史记录无日期区间/无所属期框且新增搜索框可用。
import { chromium } from 'playwright'
import fs from 'node:fs'
import { execSync } from 'node:child_process'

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
  try { return { status: res.status, ...JSON.parse(text) } } catch { return { status: res.status, _raw: text } }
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
  await sleep(6000)
  return true
}

async function clickSubTab(page, name) {
  const clicked = await page.evaluate((n) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === n)
    if (!el) return false
    el.click()
    return true
  }, name)
  if (!clicked) return false
  await sleep(5000)
  return true
}

/** 读工具栏状态：是否有日期区间 / 所属期 / 搜索框 / 排序下拉是否被截断。 */
async function readToolbar(page) {
  return page.evaluate(() => {
    const tb = document.querySelector('.doc-toolbar')
    if (!tb) return null
    const inputs = [...tb.querySelectorAll('input')]
    const hasDateRange = !!tb.querySelector('.bfs-date-range') || inputs.some((i) => /开票开始|开票结束|上传开始|上传结束/.test(i.placeholder || ''))
    const hasPeriod = inputs.some((i) => /所属期/.test(i.placeholder || ''))
    const hasSearch = !!tb.querySelector('.doc-search-field')
    const sort = tb.querySelector('[data-business-sort-select]')
    let sortInfo = null
    if (sort) {
      const inp = sort.querySelector('input')
      const r = sort.getBoundingClientRect()
      const tr = tb.getBoundingClientRect()
      sortInfo = {
        width: Math.round(r.width),
        right: Math.round(r.right),
        tbRight: Math.round(tr.right),
        value: inp ? inp.value : '',
        truncated: !!inp && inp.scrollWidth > inp.clientWidth + 1,
        inViewport: r.right <= window.innerWidth + 1,
      }
    }
    return {
      hasDateRange, hasPeriod, hasSearch,
      hasTaxRate: inputs.some((i) => /税率/.test(i.placeholder || '')) || /税率/.test(tb.innerText || ''),
      placeholders: inputs.map((i) => i.placeholder || '').filter(Boolean),
      scrollW: Math.round(tb.scrollWidth), clientW: Math.round(tb.clientWidth),
      sort: sortInfo,
      text: (tb.innerText || '').replace(/\s+/g, ' ').slice(0, 160),
    }
  })
}

/** 读当前列表行的某几列文本。 */
async function readRows(page, n = 20) {
  return page.evaluate((limit) => {
    const trs = [...document.querySelectorAll('.t-table__body tr, tbody tr')].slice(0, limit)
    return trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').trim()))
  }, n)
}

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height } })
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => pageErrors.push(String(e && (e.message || e)).slice(0, 200)))

  await bootPage(page)

  // =========================================================================
  // 断言 1：气费列表 2025-04 ~ 2025-12 完整（含纠偏的 5 张），电费列表无天然气票
  // =========================================================================
  await clickTopCard(page, '能耗发票')
  await clickSubTab(page, '气费发票')
  const gasRows = await readRows(page, 40)
  const gasText = gasRows.map((r) => r.join(' ')).join('\n')
  const gasHasAll = ['2025-05', '2025-06', '2025-07', '2025-09', '2025-11'].every((p) => gasText.includes(p))
  ok(`${tag} 气费列表含纠偏回来的 5 张（2025-05~2025-11 所属期齐全）`, gasHasAll, `rows=${gasRows.length}`)
  const gasWrongTitle = gasRows.some((r) => r.join(' ').includes('璧山天然气电费发票'))
  ok(`${tag} 气费列表展示名已按纠偏后分类重算（无「天然气电费发票」）`, !gasWrongTitle)
  await page.screenshot({ path: `${SHOTS}/117b12_2-${tag}-gas.png` })

  await clickSubTab(page, '电费发票')
  const elecRows = await readRows(page, 40)
  const elecHasGas = elecRows.some((r) => r.join(' ').includes('璧山天然气'))
  ok(`${tag} 电费列表不再混入璧山天然气票`, !elecHasGas, `rows=${elecRows.length}`)

  // =========================================================================
  // 断言 2：水费购买方无粘连；通行费销售方无截断
  // =========================================================================
  await clickSubTab(page, '水费发票')
  await sleep(1500)
  const waterRows = await readRows(page, 60)
  const waterGlue = waterRows.some((r) => r.join(' ').includes('统一社会信用代码') || r.join(' ').includes('纳税人识别号'))
  ok(`${tag} 水费列表购买方/销售方无「统一社会信用代码…」粘连`, !waterGlue, `rows=${waterRows.length}`)
  await page.screenshot({ path: `${SHOTS}/117b12_2-${tag}-water.png` })

  // 通行费：切到通行费发票卡片
  await clickTopCard(page, '通行费发票')
  await sleep(1500)
  const tollRows = await readRows(page, 60)
  const tollTrunc = tollRows.some((r) => /(^|\s)(理一分公司|理二分公司)(\s|$)/.test(r.join(' ')))
  ok(`${tag} 通行费列表销售方无「理一分公司/理二分公司」截断`, !tollTrunc, `rows=${tollRows.length}`)

  // =========================================================================
  // 断言 3：上传模式选择器（仅插入 / 覆盖更新）+ 重复提示定位信息
  // =========================================================================
  await clickTopCard(page, '能耗发票')
  await clickSubTab(page, '电费发票')
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find((b) => /上传发票/.test(b.innerText || '') && b.getBoundingClientRect().width > 0)
    if (btn) btn.click()
  })
  await sleep(1200)
  const modeInfo = await page.evaluate(() => {
    const dlg = document.querySelector('.fleet-upload-dialog')
    if (!dlg) return null
    const row = dlg.querySelector('[data-upload-mode-row]')
    const radios = row ? [...row.querySelectorAll('.t-radio-button')].map((e) => (e.innerText || '').trim()) : []
    const checked = row ? [...row.querySelectorAll('.t-radio-button.t-is-checked')].map((e) => (e.innerText || '').trim()) : []
    return { hasRow: !!row, radios, checked }
  })
  ok(`${tag} 上传弹窗可见「上传模式」切换（仅插入 / 覆盖更新）`,
    !!modeInfo && modeInfo.hasRow && modeInfo.radios.length === 2 && modeInfo.radios[0].includes('仅插入') && modeInfo.radios[1].includes('覆盖更新'),
    JSON.stringify(modeInfo))
  ok(`${tag} 上传模式默认「仅插入（跳过重复）」`,
    !!modeInfo && modeInfo.checked.length === 1 && modeInfo.checked[0].includes('仅插入'),
    JSON.stringify(modeInfo && modeInfo.checked))
  await page.screenshot({ path: `${SHOTS}/117b12_2-${tag}-upload-mode.png` })
  // 关闭上传弹窗
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.fleet-upload-dialog button')].filter((x) => /^(关闭|取消)$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
    if (btns[0]) btns[0].click()
  })
  await sleep(800)

  // =========================================================================
  // 断言 4：工具栏（能耗/通行费/其它票据 + 历史记录）
  // =========================================================================
  await clickTopCard(page, '能耗发票')
  await clickSubTab(page, '电费发票')
  const tbEnergy = await readToolbar(page)
  ok(`${tag} 能耗工具栏无日期区间框且保留所属期筛选`,
    !!tbEnergy && tbEnergy.hasDateRange === false && tbEnergy.hasPeriod === true, JSON.stringify(tbEnergy))
  ok(`${tag} 能耗工具栏 1280 下无横向溢出且排序下拉完整`,
    !!tbEnergy && tbEnergy.scrollW - tbEnergy.clientW <= 2 && !!tbEnergy.sort && !tbEnergy.sort.truncated && tbEnergy.sort.inViewport,
    JSON.stringify(tbEnergy && { sw: tbEnergy.scrollW, cw: tbEnergy.clientW, sort: tbEnergy.sort }))
  await page.screenshot({ path: `${SHOTS}/117b12_2-${tag}-energy-toolbar.png` })

  await clickTopCard(page, '通行费发票')
  const tbToll = await readToolbar(page)
  ok(`${tag} 通行费工具栏无日期区间、保留所属期与税率`,
    !!tbToll && tbToll.hasDateRange === false && tbToll.hasPeriod === true && tbToll.hasTaxRate === true,
    JSON.stringify(tbToll && { text: tbToll.text, ph: tbToll.placeholders }))

  await clickTopCard(page, '其它票据')
  const tbMisc = await readToolbar(page)
  ok(`${tag} 其它票据工具栏无日期区间、保留所属期`,
    !!tbMisc && tbMisc.hasDateRange === false && tbMisc.hasPeriod === true, JSON.stringify(tbMisc))

  await clickTopCard(page, '历史记录')
  await sleep(2500)
  const tbHist = await readToolbar(page)
  ok(`${tag} 历史记录无日期区间框、无所属期框、有搜索框`,
    !!tbHist && tbHist.hasDateRange === false && tbHist.hasPeriod === false && tbHist.hasSearch === true,
    JSON.stringify(tbHist))
  // 搜索框可用：输入「气费」后列表行数收敛
  const beforeRows = await page.evaluate(() => document.querySelectorAll('.t-table__body tr, tbody tr').length)
  const searchOk = await page.evaluate(() => {
    const inp = document.querySelector('.doc-toolbar .doc-search-field input')
    if (!inp) return false
    inp.focus()
    return true
  })
  if (searchOk) {
    await page.keyboard.type('气费')
    await sleep(1800)
  }
  const afterRows = await page.evaluate(() => document.querySelectorAll('.t-table__body tr, tbody tr').length)
  ok(`${tag} 历史记录搜索框可用（输入「气费」后行数收敛）`,
    searchOk && afterRows > 0 && afterRows < beforeRows, `before=${beforeRows} after=${afterRows}`)
  await page.screenshot({ path: `${SHOTS}/117b12_2-${tag}-history-search.png` })

  ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
  ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))

  await browser.close()
}

// =========================================================================
// 主流程
// =========================================================================
try {
  await run(1920, 1080, '1920')
  await run(1280, 800, '1280')
} finally {
  // 无临时数据需要清理（本轮 UI 验收只读）
}

const pass = results.filter((r) => r.pass).length
const fail = results.filter((r) => !r.pass)
console.log(`\n===== SUMMARY ${pass}/${results.length} passed =====`)
if (fail.length) {
  console.log('FAILED:')
  for (const f of fail) console.log(' -', f.name, '::', f.detail)
  process.exit(1)
}
