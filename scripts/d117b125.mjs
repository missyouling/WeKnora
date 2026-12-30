// 第 117-B12.5 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖：
//   1) 电费列表 4 张目标票所属期正确且已解除误锁：
//      26507000000351962606/607（2026-12-05）→ 2026-11；
//      26507000000309546564/565（2026-11-04）→ 2026-10；
//   2) 0 console.error / 0 pageerror / 0 5xx；
//   3) 截图 1920/1280 电费列表修复后实景。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const TARGETS = [
  { file: '2026.11月电费发票', invoices: { '26507000000351962606': '2026-11', '26507000000351962607': '2026-11' } },
  { file: '2026.10月电费发票', invoices: { '26507000000309546564': '2026-10', '26507000000309546565': '2026-10' } },
]

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function apiGet(path) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } })
  const text = await res.text()
  try { return { status: res.status, ...JSON.parse(text) } } catch { return { status: res.status, _raw: text } }
}

async function waitOverviewReady(page) {
  for (let i = 0; i < 60; i++) {
    const ready = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.dash-kpi-card')]
        .find((c) => (c.querySelector('.dash-kpi-card__label')?.innerText || '').trim() === '能耗发票')
      if (!card) return false
      const num = (card.querySelector('.dash-kpi-card__num')?.innerText || '').trim()
      return /\d/.test(num) && !num.includes('--')
    })
    if (ready) return true
    await sleep(2000)
  }
  return false
}

async function clickTopCard(page, name) {
  const box = await page.evaluate((kw) => {
    const el = [...document.querySelectorAll('.dash-kpi-card')]
      .find((x) => (x.querySelector('.dash-kpi-card__label')?.innerText || '').trim() === kw)
    if (!el) return null
    el.scrollIntoView({ block: 'nearest', inline: 'center' })
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  }, name)
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(4500)
  return true
}

async function switchSubTab(page, cat) {
  const clicked = await page.evaluate((c) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === c)
    if (!el) return false
    el.click(); return true
  }, cat)
  if (!clicked) return false
  for (let i = 0; i < 30; i++) {
    const active = await page.evaluate((c) => {
      const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === c)
      const wrap = el?.closest('label') || el
      return /t-is-checked/.test(`${el?.className || ''} ${wrap?.className || ''}`)
    }, cat)
    if (active) return true
    await sleep(500)
  }
  return false
}

async function enterSearch(page, keyword) {
  const set = await page.evaluate(() => {
    const inp = document.querySelector('.doc-toolbar .doc-search-field input')
    if (!inp) return false
    inp.focus(); return true
  })
  if (!set) return false
  await page.keyboard.press('Control+A')
  await page.keyboard.press('Backspace')
  await page.keyboard.type(keyword)
  await sleep(3200)
  return true
}

async function readRows(page) {
  return page.evaluate(() => {
    const table = document.querySelector('.t-table')
    const headers = [...document.querySelectorAll('.t-table__header th')].map((th) => (th.innerText || '').trim())
    const idxNo = headers.findIndex((h) => h === '发票号码')
    const idxAp = headers.findIndex((h) => h === '所属期')
    const rows = [...document.querySelectorAll('.t-table__body tr')]
      .filter((tr) => tr.querySelectorAll('td').length > 0)
      .map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').replace(/\s+/g, ' ').trim()))
    return { headers, idxNo, idxAp, rows: rows.filter((cells) => cells.some((c) => c)) }
  })
}

async function waitRowsMatch(page, target) {
  for (let i = 0; i < 30; i++) {
    const t = await readRows(page)
    const hitAll = Object.keys(target.invoices).every((no) => {
      const row = t.rows.find((cells) => (t.idxNo >= 0 ? cells[t.idxNo] : cells.join(' ')).includes(no))
      if (!row) return false
      const apCell = t.idxAp >= 0 ? row[t.idxAp] : row.join(' ')
      return apCell.includes(target.invoices[no])
    })
    if (hitAll) return { ok: true, ...t }
    await sleep(1000)
  }
  return { ok: false, ...(await readRows(page)) }
}

async function runViewport(browser, tag, width, height) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  const consoleErrors = []
  const pageErrors = []
  const http5xx = []
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => pageErrors.push(String(e).slice(0, 200)))
  page.on('response', (r) => { if (r.status() >= 500) http5xx.push(`${r.status()} ${r.url().slice(0, 120)}`) })

  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill(); setInterval(kill, 500)
  })

  ok(`${tag} 首屏概览数据已就绪`, await waitOverviewReady(page))
  ok(`${tag} 可进入「能耗发票」卡片`, await clickTopCard(page, '能耗发票'))
  ok(`${tag} 可切到「电费发票」子标签`, await switchSubTab(page, '电费发票'))

  for (const target of TARGETS) {
    const searched = await enterSearch(page, target.file)
    const got = await waitRowsMatch(page, target)
    ok(`${tag} 电费「${target.file}」列表所属期正确（4 张目标票）`,
      searched && got.ok,
      `headers=${got.headers.join(',')} rows=${got.rows.length} sample=${(got.rows[0] || []).join(' | ').slice(0, 140)}`)

    // API 同步核对：4 张票所属期 + locked=false/缺省
    const q = encodeURIComponent(target.file)
    const api = await apiGet(`/api/v1/knowledge-bases/${KB}/invoices?invoice_type=${encodeURIComponent('电费发票')}&q=${q}&date_range_all=1&page_size=50`)
    const apiRows = Array.isArray(api.data) ? api.data : []
    const apiOk = Object.keys(target.invoices).every((no) => {
      const r = apiRows.find((x) => String(x.invoice_no || '') === no)
      return !!r && String(r.accounting_period || '') === target.invoices[no] && r.accounting_period_locked !== true
    })
    ok(`${tag} 电费「${target.file}」API 所属期与解锁状态一致`, api.status === 200 && apiOk,
      `rows=${apiRows.map((r) => `${r.invoice_no}:${r.accounting_period}:${r.accounting_period_locked}`).join(',')}`)
  }
  await page.screenshot({ path: `${SHOTS}/117b125-${tag}-elec-periods.png` })

  ok(`${tag} 0 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))
  ok(`${tag} 0 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '))
  ok(`${tag} 0 5xx`, http5xx.length === 0, http5xx.slice(0, 3).join(' | '))
  await context.close()
}

const browser = await chromium.launch({ args: ['--no-sandbox'] })
try {
  await runViewport(browser, '1920', 1920, 1080)
  await runViewport(browser, '1280', 1280, 800)
} finally {
  await browser.close()
}
const passed = results.filter((r) => r.pass).length
const failed = results.filter((r) => !r.pass)
console.log(`===== SUMMARY ${passed}/${results.length} passed =====`)
if (failed.length) {
  for (const f of failed) console.log(`FAILED: ${f.name} :: ${f.detail}`)
  process.exit(1)
}
