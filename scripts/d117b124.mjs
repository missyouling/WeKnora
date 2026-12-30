// 第 117-B12.4 轮真机验收（1920×1080 + 1280×800）
//
// 事故：2026-12-26 16:56–16:57 旧版本实例重启，旧版 DaMigrateInvoiceSubTabs97
// 把 115 条已分类记录洗成旧分类（其它发票 86 / 办公费 27 / 快递费 1 / 通行费 1），
// 导致「其它票据」卡片 161 → 43、「办公用品」暂无数据。
//
// 本脚本用实库期望（/tmp/pw/r124_expected.json，由 psql 按概览同口径去重算出）核对：
//   1) 「其它票据」顶部卡片张数 = 14 个子分类票数之和（161），不再是 43；
//   2) 依次点击 14 个子标签（办公用品/办公设备/快递费/电话费/房租费/维保费/福利费/
//      咨询服务/广告费/差旅费/租赁费/垃圾清运/收据类/其它），逐个断言列表有真实数据
//      且 API total 与实库计数严格一致；有数据的子标签首行文本含该分类；
//   3) 0 console.error / 0 pageerror / 0 5xx；
//   4) 留存「其它票据 → 办公用品」1920/1280 实景截图。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })
const EXPECTED = JSON.parse(fs.readFileSync('/tmp/pw/r124_expected.json', 'utf8'))

const MISC_CATS = [
  '办公用品', '办公设备', '快递费', '电话费', '房租费', '维保费', '福利费',
  '咨询服务', '广告费', '差旅费', '租赁费', '垃圾清运', '收据类', '其它',
]
const EXPECTED_CARD_TOTAL = MISC_CATS.reduce((s, c) => s + (Number(EXPECTED[c]) || 0), 0)

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function apiGet(path) {
  const res = await fetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${TOKEN}` } })
  const text = await res.text()
  let body = {}
  try { body = JSON.parse(text) } catch { body = { _raw: text } }
  return { status: res.status, ...body }
}
async function listInvoices(cat) {
  const r = await apiGet(`/api/v1/knowledge-bases/${KB}/invoices?invoice_type=${encodeURIComponent(cat)}&date_range_all=1&page_size=200`)
  return { status: r.status, total: Number(r.total || 0), rows: Array.isArray(r.data) ? r.data : [] }
}

async function waitOverviewReady(page) {
  for (let i = 0; i < 60; i++) {
    const ready = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.dash-kpi-card')]
        .find((c) => (c.querySelector('.dash-kpi-card__label')?.innerText || '').trim() === '其它票据')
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
  await sleep(4000)
  return true
}

async function readCardTotal(page, name) {
  return page.evaluate((kw) => {
    const card = [...document.querySelectorAll('.dash-kpi-card')]
      .find((x) => (x.querySelector('.dash-kpi-card__label')?.innerText || '').trim() === kw)
    if (!card) return null
    const raw = (card.querySelector('.dash-kpi-card__num')?.innerText || '').replace(/\s+/g, '')
    return { raw, num: Number((raw.match(/\d[\d,]*/) || [''])[0].replace(/,/g, '')) }
  }, name)
}

async function readSubTabs(page) {
  return page.evaluate(() =>
    [...document.querySelectorAll('[data-invoice-subtab]')].map((e) => (e.innerText || '').trim()),
  )
}

async function waitSubTabs(page) {
  for (let i = 0; i < 40; i++) {
    const tabs = await readSubTabs(page)
    if (tabs.length >= MISC_CATS.length) return tabs
    await sleep(1000)
  }
  return readSubTabs(page)
}

async function switchSubTab(page, cat, expectCount) {
  const clicked = await page.evaluate((c) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')]
      .find((e) => (e.innerText || '').trim() === c)
    if (!el) return false
    el.click()
    return true
  }, cat)
  if (!clicked) return { clicked: false, active: false, rows: [] }
  const wantRows = Math.min(expectCount, 20)
  for (let i = 0; i < 45; i++) {
    const st = await page.evaluate((c) => {
      const el = [...document.querySelectorAll('[data-invoice-subtab]')]
        .find((e) => (e.innerText || '').trim() === c)
      const wrap = el?.closest('label') || el
      const active = /t-is-checked/.test(`${el?.className || ''} ${wrap?.className || ''}`)
      const rows = [...document.querySelectorAll('.t-table__body tr')]
        .filter((tr) => tr.querySelectorAll('td').length > 0)
        .map((tr) => (tr.innerText || '').replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && !/暂无数据|暂无内容|没有数据/.test(t))
      const tableText = (document.querySelector('.t-table__body')?.innerText || '')
      return { active, rows, tableText }
    }, cat)
    if (st.active) {
      if (expectCount === 0) {
        if (st.rows.length === 0) return { clicked: true, ...st }
      } else if (st.rows.length === wantRows && st.rows[0].includes(cat)) {
        return { clicked: true, ...st }
      }
    }
    await sleep(700)
  }
  return { clicked: true, active: false, rows: [] }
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

  const ready = await waitOverviewReady(page)
  ok(`${tag} 首屏概览数据已就绪`, ready)

  const beforeCard = await readCardTotal(page, '其它票据')
  const clicked = await clickTopCard(page, '其它票据')
  ok(`${tag} 可点击进入「其它票据」卡片`, clicked)
  const tabs = await waitSubTabs(page)
  ok(`${tag} 其它票据子标签完整（14 个）`,
    tabs.length === MISC_CATS.length && MISC_CATS.every((c) => tabs.includes(c)),
    `tabs=${tabs.join(',')}`)

  // 卡片计数：应与实库概览去重后 14 子分类之和严格相等（实库期望由 psql 同口径生成，不再是 43）。
  const card = await readCardTotal(page, '其它票据')
  ok(`${tag} 顶部「其它票据」卡片张数 = 实库子分类票数之和`,
    !!card && card.num === EXPECTED_CARD_TOTAL && EXPECTED_CARD_TOTAL >= 161 && beforeCard?.num === EXPECTED_CARD_TOTAL,
    `ui=${card?.raw} expected=${EXPECTED_CARD_TOTAL} before=${beforeCard?.raw}`)

  // 逐个点击 14 个子标签：列表有真实数据、API total 与实库计数一致。
  let sumApiTotal = 0
  for (const cat of MISC_CATS) {
    const expect = Number(EXPECTED[cat]) || 0
    const api = await listInvoices(cat)
    ok(`${tag} 子分类「${cat}」实库计数与列表 API 一致`,
      api.status === 200 && api.total === expect,
      `api=${api.total} db=${expect} rows=${api.rows.length}`)
    sumApiTotal += api.total

    const ui = await switchSubTab(page, cat, expect)
    if (expect === 0) {
      ok(`${tag} 子分类「${cat}」空分类列表为空`,
        ui.clicked && ui.active && ui.rows.length === 0,
        `rows=${ui.rows.length}`)
    } else {
      const firstHasCat = ui.rows.length > 0 && ui.rows[0].includes(cat)
      ok(`${tag} 子分类「${cat}」列表有真实数据且含该分类`,
        ui.clicked && ui.active && ui.rows.length > 0 && ui.rows.length <= expect && firstHasCat,
        `rows=${ui.rows.length} expected=${expect} first=${ui.rows[0]?.slice(0, 60) || ''}`)
    }
    if (cat === '办公用品') {
      await sleep(600)
      await page.screenshot({ path: `${SHOTS}/117b124-${tag}-misc-office.png` })
    }
  }
  ok(`${tag} 14 子分类列表计数之和 = 卡片张数`,
    sumApiTotal === EXPECTED_CARD_TOTAL,
    `sum=${sumApiTotal} card=${EXPECTED_CARD_TOTAL}`)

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
