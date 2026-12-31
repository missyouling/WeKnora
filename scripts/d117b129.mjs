// 第 117-B12.9 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖：
//   1) 「通行费发票」子标签含维保费且紧跟车险；「其它票据」不再含维保费，大卡计数同步；
//   2) 维保费列表完整展示全部记录；
//   3) 同销售方全迁端到端（验完原样迁回，实库零残留）：
//      - 当前勾选销售方（重庆戎晟信息科技有限公司，源分类实库 1 张）优先出现在弹窗；
//      - 多张销售方（重庆博海商贸有限公司，源分类实库 3 张）全迁 → 原分类 0 / 目标 3 → 全迁还原；
//   4) 0 console.error / 0 pageerror / 0 5xx；双分辨率截图。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const SELLERS = [
  // 目标分类原本已有该销售方 3 张：迁回用「仅所选发票」精确还原这 1 张，避免误迁目标原有票
  { label: '重庆戎晟信息科技有限公司', keyword: '戎晟信息', source: '维保费', target: '办公设备', expect: 1, restoreMode: 'selected' },
  // 目标分类原本 0 张：迁回同样走「同销售方全迁」完整还原 3 张
  { label: '重庆博海商贸有限公司', keyword: '博海商贸', source: '维保费', target: '办公设备', expect: 3, restoreMode: 'same_seller' },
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

async function sellerCount(category, sellerName) {
  const r = await apiGet(`/api/v1/knowledge-bases/${KB}/invoices?invoice_type=${encodeURIComponent(category)}&date_range_all=1&page_size=200`)
  const rows = Array.isArray(r.data) ? r.data : []
  return rows.filter((x) => String(x.seller_name || '') === sellerName).length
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

async function subTabs(page) {
  return page.evaluate(() => [...document.querySelectorAll('[data-invoice-subtab]')]
    .map((e) => (e.innerText || '').trim()).filter(Boolean))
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

async function readRows(page, n = 30) {
  return page.evaluate((limit) => {
    const trs = [...document.querySelectorAll('.t-table__body tr, tbody tr')].slice(0, limit)
    return trs.map((tr) => [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').trim()))
  }, n)
}

async function selectFirstRow(page) {
  const hit = await page.evaluate(() => {
    const tr = document.querySelector('.t-table__body tr, tbody tr')
    if (!tr || (tr.innerText || '').includes('暂无数据')) return false
    const cb = tr.querySelector('input[type="checkbox"]')
    if (!cb) return false
    if (!cb.checked) cb.click()
    return true
  })
  await sleep(1200)
  return hit
}

async function openTransferDialog(page) {
  const hit = await page.evaluate(() => {
    const bar = document.querySelector('.doc-batch-bar-fixed')
    const b = [...(bar?.querySelectorAll('button, .t-button') || [])]
      .find((x) => (x.innerText || '').trim() === '转移分类' && x.getBoundingClientRect().width > 0)
      || document.querySelector('[data-invoice-batch-transfer]')
    if (!b || b.disabled) return false
    b.click(); return true
  })
  if (!hit) return false
  for (let i = 0; i < 25; i++) {
    if (await page.evaluate(() => !!document.querySelector('[data-invoice-transfer-dialog]')?.getBoundingClientRect().width)) {
      await sleep(1200)
      return true
    }
    await sleep(400)
  }
  return false
}

async function dialogText(page) {
  return page.evaluate(() => {
    const d = document.querySelector('[data-invoice-transfer-dialog]')
    return (d?.innerText || '').replace(/\s+/g, ' ')
  })
}

async function pickSellerOption(page, label) {
  return page.evaluate((want) => {
    const radios = [...document.querySelectorAll('[data-ivt-scope] .t-radio, [data-ivt-scope] label')]
    const hit = radios.find((e) => (e.innerText || '').includes(want))
    if (!hit) return false
    hit.click()
    return true
  }, label)
}

async function pickTarget(page, name) {
  const box = await page.evaluate(() => {
    const el = document.querySelector('[data-ivt-target]')
    if (!el) return null
    const inp = el.matches('input') ? el : el.querySelector('input')
    const r = (inp || el).getBoundingClientRect()
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
  })
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  await sleep(800)
  return page.evaluate((want) => {
    const hit = [...document.querySelectorAll('.t-select-option')]
      .find((e) => (e.innerText || '').trim() === want)
    if (!hit) return false
    hit.click(); return true
  }, name)
}

async function confirmTransfer(page) {
  return page.evaluate(() => {
    const d = document.querySelector('[data-invoice-transfer-dialog]')
    const btn = [...(d?.querySelectorAll('button, .t-button') || [])]
      .find((b) => (b.innerText || '').trim() === '确定转移' && b.getBoundingClientRect().width > 0)
    if (!btn || btn.disabled) return false
    btn.click()
    return true
  })
}

async function waitDialogClosed(page) {
  for (let i = 0; i < 40; i++) {
    if (!await page.evaluate(() => !!document.querySelector('[data-invoice-transfer-dialog]')?.getBoundingClientRect().width)) return true
    await sleep(500)
  }
  return false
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
  const tollTabs = await subTabs(page)
  const ti = tollTabs.indexOf('车险'), wi = tollTabs.indexOf('维保费')
  ok(`${tag} 子标签维保费紧跟车险后`, ti >= 0 && wi === ti + 1, `tabs=${tollTabs.join(',')}`)
  ok(`${tag} 点击维保费列表完整展示 11 条`, await clickSubTab(page, '维保费') && (await readRows(page, 30)).length === 11,
    `rows=${(await readRows(page, 30)).length}`)
  await page.screenshot({ path: `${SHOTS}/117b129-${tag}-weibao.png` })

  ok(`${tag} 进入「其它票据」`, await clickTopCard(page, '其它票据'))
  ok(`${tag} 其它票据子标签不再包含维保费`, !(await subTabs(page)).includes('维保费'),
    `tabs=${(await subTabs(page)).join(',')}`)

  // ---- 同销售方全迁端到端 + 还原（try/finally 保证零残留）----
  ok(`${tag} 回到通行费 → 维保费`, await clickTopCard(page, '通行费发票') && await clickSubTab(page, '维保费'))
  try {
    for (const s of SELLERS) {
      const before = await sellerCount('维保费', s.label)
      const dstBefore = await sellerCount(s.target, s.label)
      ok(`${tag} 基线：维保费下「${s.label}」${before} 张`, before === s.expect, `got=${before}`)
      await enterSearch(page, s.keyword)
      ok(`${tag} 勾选「${s.label}」1 条`, await selectFirstRow(page))
      ok(`${tag} 打开转移分类弹窗`, await openTransferDialog(page))
      const txt = await dialogText(page)
      const wantOpt = `同销售方全迁：${s.label}（共 ${before} 张）`
      ok(`${tag} 弹窗优先展示 ${wantOpt}`, txt.includes(wantOpt), `dialog=${txt.slice(0, 220)}`)
      if (tag === '1920') await page.screenshot({ path: `${SHOTS}/117b129-1920-transfer-dialog.png` })
      ok(`${tag} 选中同销售方全迁并设目标「${s.target}」`,
        await pickSellerOption(page, wantOpt) && await pickTarget(page, s.target))
      ok(`${tag} 点击确定转移`, await confirmTransfer(page) && await waitDialogClosed(page))

      const srcAfter = await sellerCount('维保费', s.label)
      const dstAfter = await sellerCount(s.target, s.label)
      ok(`${tag} 全迁生效：原分类 0 / 目标新增 ${before}`,
        srcAfter === 0 && dstAfter === dstBefore + before, `src=${srcAfter} dst=${dstAfter} want=${dstBefore + before}`)

      // 原样迁回：在目标分类下按「该销售方在目标分类的当前全量张数」全迁回维保费
      await clickTopCard(page, '其它票据')
      await clickSubTab(page, s.target)
      await enterSearch(page, s.keyword)
      ok(`${tag} 迁回勾选「${s.label}」1 条`, await selectFirstRow(page))
      await openTransferDialog(page)
      const backOpt = `同销售方全迁：${s.label}（共 ${dstAfter} 张）`
      const backTxt = await dialogText(page)
      ok(`${tag} 迁回弹窗展示 ${backOpt}`, backTxt.includes(backOpt), `dialog=${backTxt.slice(0, 220)}`)
      const restoreOpt = s.restoreMode === 'selected' ? '仅所选发票（1 张）' : backOpt
      ok(`${tag} 选中迁回选项「${restoreOpt}」并设目标「维保费」`,
        await pickSellerOption(page, restoreOpt) && await pickTarget(page, '维保费'))
      ok(`${tag} 点击确定迁回`, await confirmTransfer(page) && await waitDialogClosed(page))
      const restored = await sellerCount('维保费', s.label)
      const dstRestored = await sellerCount(s.target, s.label)
      ok(`${tag} 迁回还原：维保费 ${before} / 目标 ${dstBefore}`,
        restored === before && dstRestored === dstBefore, `src=${restored} dst=${dstRestored}`)
      await clickTopCard(page, '通行费发票')
      await clickSubTab(page, '维保费')
    }
  } finally {
    // 兜底核对零点残留（若中途异常，仍报告实库状态）
    for (const s of SELLERS) {
      const n = await sellerCount('维保费', s.label)
      if (n !== s.expect) console.log(`RESTORE_NEEDED ${tag} ${s.label} src=${n} want=${s.expect}`)
    }
  }
  await page.screenshot({ path: `${SHOTS}/117b129-${tag}-weibao-restored.png` })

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
