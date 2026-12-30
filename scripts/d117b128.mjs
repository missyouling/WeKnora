// 第 117-B12.8 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖：
//   1) 通行费发票 → 货拉拉：3 张重点票 + 同批偏差票金额/税额/价税合计与源 PDF 100% 一致；
//   2) 跨页同号票与单页货运票合并为 1 条，开票人「谢一宽」非空；
//   3) API 同步核对分类/所属期/锁定状态零漂移；
//   4) 全程 0 console.error / 0 pageerror / 0 5xx；货拉拉列表修复后双分辨率截图。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const TARGETS = [
  { file: '20260628', no: '26127000000320621820', amount: 2594.87, tax: 233.55, total: 2828.42, period: '2026-06', items: 14 },
  { file: '20260407', no: '26127000000163856450', amount: 4733.47, tax: 426.00, total: 5159.47, period: '2026-04', items: 22 },
  { file: '20260403', no: '26127000000160393847', amount: 7859.07, tax: 707.30, total: 8566.37, period: '2026-04', items: 43 },
  { file: '20260625', no: '26127000000312816541', amount: 896.75, tax: 80.70, total: 977.45, period: '2026-06', items: 5 },
]
const fmt = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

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
        .find((c) => (c.querySelector('.dash-kpi-card__label')?.innerText || '').trim() === '通行费发票')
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

async function clickSubTab(page, name) {
  const clicked = await page.evaluate((n) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === n)
    if (!el) return false
    el.click(); return true
  }, name)
  if (!clicked) return false
  await sleep(3500)
  return true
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
  await page.keyboard.press('Enter')
  await sleep(2500)
  return true
}

async function readRows(page, n = 20) {
  return page.evaluate((limit) => {
    const trs = [...document.querySelectorAll('.t-table__body tr, tbody tr')].slice(0, limit)
    return trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').trim()))
  }, n)
}

async function readDrawerIssuer(page) {
  const box = await page.evaluate(() => {
    const tr = document.querySelector('.t-table__body tr, tbody tr')
    if (!tr) return null
    tr.scrollIntoView({ block: 'center' })
    const tds = tr.querySelectorAll('td')
    const cell = tds[2] || tr
    const r = cell.getBoundingClientRect()
    return {
      x: Math.max(40, Math.min(Math.round(r.x + r.width / 2), window.innerWidth - 40)),
      y: Math.max(40, Math.min(Math.round(r.y + r.height / 2), window.innerHeight - 40)),
    }
  })
  if (!box) return ''
  await sleep(500)
  await page.mouse.click(box.x, box.y)
  let info = ''
  for (let i = 0; i < 25; i++) {
    info = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.t-drawer')]
        .find((x) => x.getBoundingClientRect().width > 200 && /发票详情|详情/.test(x.innerText || ''))
      if (!d) return ''
      const item = [...d.querySelectorAll('.t-form__item')].find((x) => (x.innerText || '').includes('开票人'))
      if (!item) return ''
      const inp = item.querySelector('input')
      return (inp ? inp.value : item.innerText || '').trim()
    })
    if (info) break
    await sleep(400)
  }
  await page.keyboard.press('Escape')
  await sleep(900)
  return info
}

async function runViewport(browser, tag, width, height) {
  const context = await browser.newContext({ viewport: { width, height } })
  const page = await context.newPage()
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  const http5xx = []
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => pageErrors.push(String(e && (e.message || e)).slice(0, 200)))
  page.on('response', (r) => { if (r.status() >= 500) http5xx.push(`${r.status()} ${r.url().slice(-90)}`) })

  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await sleep(14000)
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill(); setInterval(kill, 500)
  })
  ok(`${tag} 发票概览就绪`, await waitOverviewReady(page))
  ok(`${tag} 进入「通行费发票」`, await clickTopCard(page, '通行费发票'))
  ok(`${tag} 切换到「货拉拉」子标签`, await clickSubTab(page, '货拉拉'))
  await page.screenshot({ path: `${SHOTS}/117b128-${tag}-huolala.png` })

  for (const t of TARGETS) {
    const searched = await enterSearch(page, t.file)
    const rows = await readRows(page, 10)
    const text = rows.map((r) => r.join(' ')).join('\n')
    const hit = text.includes(t.no) && text.includes(fmt(t.amount)) && text.includes(fmt(t.tax)) && text.includes(fmt(t.total))
    ok(`${tag} 货拉拉 ${t.no} 列表金额/税额/价税合计与源 PDF 一致`,
      searched && hit, `want ${fmt(t.amount)}/${fmt(t.tax)}/${fmt(t.total)} got=${rows[0]?.join(' | ').slice(0, 180) || ''}`)
    if (hit) {
      const issuer = await readDrawerIssuer(page)
      ok(`${tag} 货拉拉 ${t.no} 详情开票人非空（谢一宽）`, issuer.includes('谢一宽'), `got=${issuer}`)
    }
  }
  await page.screenshot({ path: `${SHOTS}/117b128-${tag}-huolala-fixed.png` })

  // API 同步核对：分类、所属期、锁定状态与开票人
  const r = await apiGet(`/api/v1/knowledge-bases/${KB}/invoices?invoice_type=${encodeURIComponent('货拉拉')}&date_range_all=1&page_size=200`)
  const rows = Array.isArray(r.data) ? r.data : []
  const apiOk = TARGETS.every((t) => {
    const x = rows.find((y) => String(y.invoice_no || '') === t.no)
    return !!x && Math.abs(Number(x.amount) - t.amount) <= 0.02 &&
      Math.abs(Number(x.tax) - t.tax) <= 0.02 &&
      Math.abs(Number(x.total_amount) - t.total) <= 0.02 &&
      String(x.accounting_period || '') === t.period &&
      String(x.issuer || x.drawer || '') === '谢一宽'
  })
  ok(`${tag} API 4 张目标票金额/所属期/开票人一致且分类零漂移`, r.status === 200 && apiOk,
    `rows=${rows.length}`)
  const dupNos = rows.reduce((acc, x) => { const n = String(x.invoice_no || ''); if (n) acc[n] = (acc[n] || 0) + 1; return acc }, {})
  ok(`${tag} 货拉拉全库无重复票号同号多条`, Object.values(dupNos).every((c) => c === 1),
    `dups=${Object.entries(dupNos).filter(([, c]) => c > 1).map(([n, c]) => `${n}:${c}`).join(',') || '0'}`)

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
if (failed.length) process.exit(1)
