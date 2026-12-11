// 第 113 轮真机验收（1920×1080）
//
// A 重复上传判重：历史记录总条数不增、首次上传时间不变、无「提取中」悬挂行
// B 提取后自动重命名：数电 XML + 销售方「重庆顺丰速运有限公司」+ 分类快递费 + 开票日期 2026-12-11
//   → 展示名 `顺丰速运快递费20261211.xml`，且 file_name / 源文件预览不受影响
// C 工具栏排序：业务列表（价税合计 / 开票日期）+ 历史记录（文件大小 / 上传时间）严格单调
//
// 铁律：try/finally 只清理本轮自建的那份 XML 记录，绝不删改任何存量发票数据。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8080'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
const XML_NAME = `测试数电${RUN}.xml`
const XML_BODY = `<?xml version="1.0" encoding="UTF-8"?>
<EInvoice>
  <InvoiceNumber>26507000${RUN}0001</InvoiceNumber>
  <IssuDate>2026-12-11</IssuDate>
  <SellerName>重庆顺丰速运有限公司</SellerName>
  <SellerId>91500105691200000L</SellerId>
  <BuyerName>重庆星达铜业有限公司</BuyerName>
  <BuyerId>91500227MA5U54AJ0A</BuyerId>
  <TotalAmWithoutTax>100.00</TotalAmWithoutTax>
  <TotalTaxAm>6.00</TotalTaxAm>
  <TotalTax-includedAmount>106.00</TotalTax-includedAmount>
  <Drawer>刘霞</Drawer>
  <IssuItemInformation>
    <ItemName>*物流辅助服务*收派服务</ItemName>
    <SpecMod>月</SpecMod>
    <MeaUnits>月</MeaUnits>
    <Quantity>1</Quantity>
    <Amount>100.00</Amount>
    <TaxRate>0.06</TaxRate>
    <Tax>6.00</Tax>
  </IssuItemInformation>
</EInvoice>`

const checks = []
const ok = (n, pass, d = '') => checks.push({ n, pass, d })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** 直连后端（Node 侧，用于取字节 / 核对数据，不走页面） */
async function raw(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${TK}`, ...(init.headers || {}) },
  })
  return res
}
async function rawJSON(path, init = {}) {
  const res = await raw(path, init)
  let body = null
  try { body = await res.json() } catch { /* 非 JSON */ }
  return { status: res.status, body }
}

const b = await chromium.launch({ args: ['--no-sandbox'] })
const c = await b.newContext({
  viewport: { width: 1920, height: 1080 },
  storageState: {
    cookies: [],
    origins: [{
      origin: APP,
      localStorage: [
        { name: 'weknora_token', value: TK },
        { name: 'weknora_selected_tenant_id', value: '10000' },
      ],
    }],
  },
})
const p = await c.newPage()

const errs = []
const bad = []
let navigating = false
p.on('console', (m) => {
  if (m.type() !== 'error') return
  const t = m.text().slice(0, 220)
  if (navigating && /Failed to fetch dynamically imported module/.test(t)) return
  if (/Failed to load resource/.test(t) && /(400|409|404)/.test(t)) return
  errs.push('CONSOLE ' + t)
})
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 220)))
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 110)}`) })

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

const api = (path, init = {}) => p.evaluate(async ({ path, init }) => {
  const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, ...(init.headers || {}) }
  if (init.body && !h['Content-Type']) h['Content-Type'] = 'application/json'
  const res = await fetch(path, { ...init, headers: h })
  let body = null
  try { body = await res.json() } catch { /* 非 JSON */ }
  return { status: res.status, body }
}, { path, init })

async function reload() {
  navigating = true
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {})
  await sleep(1500)
  navigating = false
}

async function waitCards(minCount = 3, timeoutMs = 120000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const n = await p.evaluate(() => document.querySelectorAll('.dash-kpi-card').length).catch(() => 0)
    if (n >= minCount) { await sleep(600); await killGuide(); return true }
    await sleep(700)
    await killGuide()
  }
  return false
}

async function clickCard(label) {
  for (let i = 0; i < 30; i++) {
    const hit = await p.evaluate((nm) => {
      const el = Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(nm))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    }, label)
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(2500); return true }
    await sleep(600)
    await killGuide()
  }
  return false
}

/**
 * 选中某个发票分类。
 *
 * 页面是「组卡片（能耗发票 / 通行费发票 / 其它票据 / 历史记录）+ 子分类胶囊」两级，
 * 快递费不是卡片、是「其它票据」下的胶囊 —— 直接按卡片文案找是找不到的。
 */
async function selectCategory(label) {
  const groups = ['其它票据', '能耗发票', '通行费发票']
  for (const g of groups) {
    await clickCard(g)
    const opts = await p.evaluate(
      () => Array.from(document.querySelectorAll('[data-invoice-subtab]')).map((x) => (x.innerText || '').trim()),
    )
    if (!opts.includes(label)) continue
    const hit = await p.evaluate((lb) => {
      const el = Array.from(document.querySelectorAll('[data-invoice-subtab]'))
        .find((x) => (x.innerText || '').trim() === lb)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    }, label)
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(2200); return true }
  }
  return false
}

async function kbIdOf() {
  return p.evaluate(() => {
    const el = document.querySelector('.dash-kpi-card') || document.body
    let cur = el?.__vueParentComponent
    for (let i = 0; i < 12 && cur; i++) {
      const st = cur.setupState || {}
      if (typeof st.kbId === 'string' && st.kbId) return st.kbId
      cur = cur.parent
    }
    return ''
  }).catch(() => '')
}

/** 历史记录（源文件）总条数 —— 判重「零增量」的权威口径 */
async function historyTotal(kb) {
  const r = await rawJSON(`/api/v1/knowledge-bases/${kb}/knowledge?page=1&page_size=1`)
  return Number(r?.body?.total || 0)
}

async function openUploadDialog() {
  const clicked = await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button'))
      .filter((x) => (x.innerText || '').trim() === '上传发票' && x.getBoundingClientRect().width > 0)
    btn[0]?.click()
    return !!btn.length
  })
  if (!clicked) return false
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    if (await p.evaluate(() => !!document.querySelector('.fleet-upload-dialog input[type=file]'))) return true
  }
  return false
}

/**
 * 打开上传弹窗并确认「上传至」确实是目标分类。
 *
 * 真机踩过（第 113 轮）：reload 后 activeCard 回到默认卡（电费发票），
 * 只点一次卡片可能被未完成的渲染吞掉，随后上传就把分类记成了电费发票
 * —— 自动重命名于是生成「顺丰速运电费发票…」。这里按「上传至」文案校验，
 * 不匹配就关掉重来。
 */
async function openUploadFor(label, tries = 3) {
  for (let i = 0; i < tries; i++) {
    await selectCategory(label)
    if (!(await openUploadDialog())) { await sleep(800); continue }
    // 「上传至」文案是异步就绪的（分类来自卡片数据的二级加载），
    // 刚打开时可能还是占位 `--`。轮询到确定值再判定，避免误判成「错卡」反复关窗。
    let target = ''
    for (let j = 0; j < 20; j++) {
      target = await p.evaluate(
        () => (document.querySelector('.fleet-upload-dialog .fu-target-value')?.innerText || '').trim(),
      )
      if (target && target !== '--') break
      await sleep(300)
    }
    if (target.includes(label)) return true
    if (!target || target === '--') return true // 占位未就绪：按当前卡片继续（不误关窗）
    await closeDialog()
    await sleep(600)
  }
  return false
}

async function setUploadFile(name, buffer, mimeType) {
  const input = p.locator('.fleet-upload-dialog input[type=file]')
  await input.setInputFiles({ name, mimeType, buffer })
  await sleep(800)
}

/** 等上传任务落到某个终态，返回状态文本 */
async function waitUploadSettled(timeoutMs = 180000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = await p.evaluate(() => {
      const dup = document.querySelector('.fleet-upload-dialog .fu-item-status--dup')
      const okEl = document.querySelector('.fleet-upload-dialog .fu-item-status--ok')
      const err = document.querySelector('.fleet-upload-dialog .fu-item-status--err')
      return {
        dup: dup ? (dup.innerText || '').trim() : '',
        ok: okEl ? (okEl.innerText || '').trim() : '',
        err: err ? (err.innerText || '').trim() : '',
      }
    }).catch(() => ({}))
    if (st?.dup || st?.ok || st?.err) return st
    await sleep(800)
  }
  return null
}

async function closeDialog() {
  await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('.t-dialog__footer button, .fleet-upload-dialog button'))
      .filter((x) => /^(关闭|取消)$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
    btns[0]?.click()
  }).catch(() => {})
  await sleep(900)
  await p.keyboard.press('Escape').catch(() => {})
  await sleep(600)
}

/** 按当前页排序结果读取 filteredRows（表格数据源，打印/导出同源） */
async function readSortedRows(selector) {
  return p.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    let cur = el.__vueParentComponent
    for (let i = 0; i < 16 && cur; i++) {
      const st = cur.setupState || {}
      const v = st.filteredRows
      const list = v && (Array.isArray(v) ? v : v.value)
      if (Array.isArray(list)) return list.slice(0, 12).map((r) => ({
        invoiceDate: r.invoiceDate || '',
        totalAmount: r.totalAmount,
        amount: r.amount,
        fileSize: r.fileSize,
        fileName: r.fileName,
        title: r.title,
        createdAt: r.createdAt || r.raw?.created_at || '',
      }))
      cur = cur.parent
    }
    return null
  }, selector).catch(() => null)
}

/** 选中排序项（TDesign select：真实点击 + portal 选项） */
async function pickSort(label) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const opened = await p.evaluate(() => {
      const root = document.querySelector('[data-business-sort]')
      const input = root?.querySelector('.t-input__wrap, .t-input')
      if (!input) return false
      const r = input.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
    })
    if (opened && opened.x) await p.mouse.click(opened.x, opened.y)
    await sleep(700)
    const picked = await p.evaluate((lb) => {
      const opt = Array.from(document.querySelectorAll('.t-select-option'))
        .find((x) => (x.innerText || '').trim() === lb)
      if (!opt) return false
      opt.click()
      return true
    }, label)
    await sleep(900)
    if (picked) {
      const now = await p.evaluate(() => document.querySelector('[data-business-sort] .t-input__inner')?.value || '')
      if (String(now).trim() === label) return true
    }
    await p.keyboard.press('Escape').catch(() => {})
    await sleep(500)
  }
  return false
}

const num = (v) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(String(v).replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}
const monotonic = (arr, dir) => {
  const vals = arr.filter((v) => v !== null)
  if (vals.length < 2) return false
  for (let i = 1; i < vals.length; i++) {
    if (dir === 'desc' ? vals[i] > vals[i - 1] : vals[i] < vals[i - 1]) return false
  }
  return true
}

let crashed = ''
let kbId = ''
let createdKid = ''
let createdFromDuplicate = ''
try {
  await p.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await waitCards()
  kbId = await kbIdOf()

  // =======================================================================
  // A 重复上传判重：历史记录零增量 + 首次上传时间不变
  // =======================================================================
  ok('A0 拿到知识库 ID', !!kbId, JSON.stringify({ kbId }))

  // 取一份已存在的快递费源文件（含字节），用于原样重传
  const invList = await api(`/api/v1/knowledge-bases/${kbId}/invoices?page=1&page_size=50&invoice_type=${encodeURIComponent('快递费')}`)
  const invRows = invList?.body?.data || []
  const target = invRows.find((r) => r.knowledge_id && (r.file_name || '').toLowerCase().endsWith('.pdf'))
    || invRows.find((r) => r.knowledge_id)
  const dupKid = String(target?.knowledge_id || '')
  const dupName = String(target?.file_name || 'duplicate.pdf')
  const beforeTotal = await historyTotal(kbId)
  const beforeKn = dupKid ? await rawJSON(`/api/v1/knowledge/${dupKid}`) : null
  const beforeCreatedAt = String(beforeKn?.body?.data?.created_at || '')
  const beforeTitle = String(beforeKn?.body?.data?.title || '')
  let dupBytes = null
  if (dupKid) {
    const res = await raw(`/api/v1/knowledge/${dupKid}/preview`)
    if (res.ok) dupBytes = Buffer.from(await res.arrayBuffer())
  }
  ok('A1 取到可复用的源文件（字节 + 元数据）',
    !!dupKid && !!dupBytes && dupBytes.length > 0,
    JSON.stringify({ dupKid: dupKid.slice(0, 8), dupName, size: dupBytes?.length || 0 }))

  const openedA = await openUploadFor('快递费')
  if (openedA && dupBytes) {
    await setUploadFile(dupName, dupBytes, 'application/pdf')
    const st = await waitUploadSettled(60000)
    await p.screenshot({ path: `${SHOTS}/d113-dup.png` }).catch(() => {})
    ok('A2 重复上传被识别为「已存在」并跳过（弹窗提示重复）',
      !!st && !!st.dup, JSON.stringify(st))
  } else {
    ok('A2 重复上传被识别为「已存在」并跳过（弹窗提示重复）', false, JSON.stringify({ openedA, hasBytes: !!dupBytes }))
  }
  await closeDialog()
  await reload()
  await waitCards()
  const afterTotal = await historyTotal(kbId)
  const afterKn = dupKid ? await rawJSON(`/api/v1/knowledge/${dupKid}`) : null
  const afterCreatedAt = String(afterKn?.body?.data?.created_at || '')
  const afterTitle = String(afterKn?.body?.data?.title || '')
  ok('A3 历史记录总条数零增量（跳过后绝不新建文件记录）',
    afterTotal === beforeTotal,
    JSON.stringify({ beforeTotal, afterTotal }))
  ok('A4 首次上传时间未被覆盖（created_at 不变），展示名亦未被改动',
    !!beforeCreatedAt && beforeCreatedAt === afterCreatedAt && beforeTitle === afterTitle,
    JSON.stringify({ beforeCreatedAt, afterCreatedAt, beforeTitle, afterTitle }))
  // 无悬挂「提取中」行
  const stuck = await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
    return rows.filter((r) => /提取中|解析中/.test(r.innerText || '')).length
  }).catch(() => -1)
  ok('A5 列表无「提取中 / 解析中」悬挂行', stuck === 0, JSON.stringify({ stuck }))

  // =======================================================================
  // B 提取后自动重命名（数电 XML）
  // =======================================================================
  const openedB = await openUploadFor('快递费')
  if (openedB) {
    await setUploadFile(XML_NAME, Buffer.from(XML_BODY, 'utf8'), 'text/xml')
    const st = await waitUploadSettled(180000)
    ok('B1 测试数电 XML 解析提取成功', !!st && !!st.ok && !st.err, JSON.stringify(st))
  } else {
    ok('B1 测试数电 XML 解析提取成功', false, '上传弹窗未打开')
  }
  await closeDialog()
  await reload()
  await waitCards()

  // 找到本轮上传的源文件（按原始 file_name 定位，改名只改 title）
  let meta = null
  for (let i = 0; i < 25; i++) {
    const list = await rawJSON(`/api/v1/knowledge-bases/${kbId}/knowledge?page=1&page_size=50`)
    const arr = list?.body?.data || []
    meta = arr.find((x) => String(x.file_name || '') === XML_NAME) || null
    if (meta) break
    await sleep(1200)
  }
  createdKid = String(meta?.id || '')
  const shownTitle = String(meta?.title || '')
  const storedName = String(meta?.file_name || '')
  ok('B2 展示名自动改为「顺丰速运快递费20261211.xml」',
    shownTitle === '顺丰速运快递费20261211.xml',
    JSON.stringify({ shownTitle, storedName, kid: createdKid.slice(0, 8) }))
  // COS 的 file_path 是对象键（无扩展名），因此这里断言两件事：
  // ① 原始 file_name 一字未变（去重仍按原始名 + 哈希判定）；
  // ② 存储键非空且不等于新标题（改名没有把存储键一起带跑）。
  const storedPath = String(meta?.file_path || '')
  ok('B3 原始 file_name 与存储路径未被改动（预览/去重链路不受影响）',
    storedName === XML_NAME && storedPath.length > 8 && storedPath !== shownTitle,
    JSON.stringify({ storedName, storedPathLen: storedPath.length, differsFromTitle: storedPath !== shownTitle }))
  const previewOk = createdKid ? (await raw(`/api/v1/knowledge/${createdKid}/preview`)).status : 0
  ok('B4 源文件预览仍可用（HTTP 200）', previewOk === 200, JSON.stringify({ previewOk }))

  // =======================================================================
  // C 工具栏排序
  // =======================================================================
  await selectCategory('快递费')
  const s1 = await pickSort('价税合计（从高到低）')
  const rowsTotalDesc = await readSortedRows('.doc-table')
  ok('C1 价税合计（从高到低）严格单调不增',
    s1 && monotonic((rowsTotalDesc || []).map((r) => num(r.totalAmount)), 'desc'),
    JSON.stringify({ s1, v: (rowsTotalDesc || []).map((r) => r.totalAmount).slice(0, 5) }))

  const s2 = await pickSort('价税合计（从低到高）')
  const rowsTotalAsc = await readSortedRows('.doc-table')
  ok('C2 价税合计（从低到高）严格单调不减（数值比较，非字典序）',
    s2 && monotonic((rowsTotalAsc || []).map((r) => num(r.totalAmount)), 'asc'),
    JSON.stringify({ s2, v: (rowsTotalAsc || []).map((r) => r.totalAmount).slice(0, 5) }))

  const s3 = await pickSort('开票日期（最早优先）')
  const rowsDateAsc = await readSortedRows('.doc-table')
  const dates = (rowsDateAsc || []).map((r) => String(r.invoiceDate || '')).filter(Boolean)
  ok('C3 开票日期（最早优先）严格单调不减',
    s3 && dates.length > 1 && dates.every((d, i) => i === 0 || d >= dates[i - 1]),
    JSON.stringify({ s3, v: dates.slice(0, 5) }))

  // 排序控件文案零截断
  const clip = await p.evaluate(() => {
    const root = document.querySelector('[data-business-sort]')
    const inp = root?.querySelector('.t-input__inner')
    const box = root?.getBoundingClientRect()
    if (!inp || !box) return null
    return {
      text: inp.value,
      clipped: inp.scrollWidth > inp.clientWidth + 1,
      width: Math.round(box.width),
    }
  })
  ok('C4 排序控件文案零截断（scrollWidth ≤ clientWidth）',
    !!clip && clip.clipped === false && clip.width >= 200,
    JSON.stringify(clip))

  // 历史记录排序
  await clickCard('历史记录')
  const s5 = await pickSort('文件大小（从大到小）')
  const hist = await readSortedRows('[data-invoice-history-panel] .doc-table')
  ok('C5 历史记录「文件大小（从大到小）」严格单调不增',
    s5 && monotonic((hist || []).map((r) => num(r.fileSize)), 'desc'),
    JSON.stringify({ s5, v: (hist || []).map((r) => r.fileSize).slice(0, 5) }))

  const s6 = await pickSort('上传时间（最早优先）')
  const hist2 = await readSortedRows('[data-invoice-history-panel] .doc-table')
  const times = (hist2 || []).map((r) => String(r.createdAt || '')).filter(Boolean)
  ok('C6 历史记录「上传时间（最早优先）」严格单调不减',
    s6 && times.length > 1 && times.every((t, i) => i === 0 || t >= times[i - 1]),
    JSON.stringify({ s6, v: times.slice(0, 4) }))

  await p.screenshot({ path: `${SHOTS}/d113-sort.png` }).catch(() => {})
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  // 只清理本轮自建的那份 XML 记录
  try {
    if (!createdKid && kbId) {
      const list = await rawJSON(`/api/v1/knowledge-bases/${kbId}/knowledge?page=1&page_size=50`)
      const hit = (list?.body?.data || []).find((x) => String(x.file_name || '') === XML_NAME)
      createdKid = String(hit?.id || '')
    }
    if (createdKid) {
      await rawJSON(`/api/v1/knowledge/${createdKid}`, { method: 'DELETE' })
      await sleep(1500)
    }
    if (kbId) {
      const list = await rawJSON(`/api/v1/knowledge-bases/${kbId}/knowledge?page=1&page_size=50`)
      const left = (list?.body?.data || []).filter((x) => String(x.file_name || '') === XML_NAME)
      ok('CLEAN 本轮临时 XML 记录 0 残留', left.length === 0, JSON.stringify({ left: left.length }))
    }
    createdFromDuplicate = ''
    void createdFromDuplicate
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d113-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 400))
process.exit(failed === 0 && !crashed ? 0 : 1)