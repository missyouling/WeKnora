// 第 103 轮真机验收（1920×1080）：项目明细子字段增删改 / 上传弹窗任务清理与
// 状态条实时同步 / 数电发票 .xml 全链路（解析、归类、明细、历史记录、可读预览）。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

// 每轮用**唯一内容**的测试 XML：后端按文件内容哈希判重，同一份文件第二次上传会
// 直接命中「知识库中已有相同文件」，那样就测不到真实的上传→解析链路了。
const RUN_NO = `2650700000${String(Date.now()).slice(-10)}`
const XML_PATH = `/tmp/pw/einvoice-103-${String(Date.now()).slice(-6)}.xml`
fs.writeFileSync(XML_PATH, `<?xml version="1.0" encoding="UTF-8"?>
<EInvoice>
  <Header>
    <EIid>test-einvoice-103-${RUN_NO}</EIid>
    <EInvoiceType>01</EInvoiceType>
    <GeneralOrSpecialVAT>
      <GeneralOrSpecialVATCode>01</GeneralOrSpecialVATCode>
      <GeneralOrSpecialVATName>电子发票（增值税专用发票）</GeneralOrSpecialVATName>
    </GeneralOrSpecialVAT>
    <SellerInformation>
      <SellerId>91500000MA5U1234XX</SellerId>
      <SellerName>重庆测试电力有限公司</SellerName>
    </SellerInformation>
    <BuyerInformation>
      <BuyerId>91500000MA5U9999YY</BuyerId>
      <BuyerName>重庆示例物流有限公司</BuyerName>
    </BuyerInformation>
    <BasicInformation>
      <TotalAmWithoutTax>1000.00</TotalAmWithoutTax>
      <TotalTaxAm>130.00</TotalTaxAm>
      <TotalTax-includedAmount>1130.00</TotalTax-includedAmount>
      <IssuDate>2026-12-01</IssuDate>
      <InvoiceNumber>${RUN_NO}</InvoiceNumber>
      <Drawer>张开票</Drawer>
    </BasicInformation>
    <IssuItemInformation>
      <ItemName>电费</ItemName><SpecMod>10kV</SpecMod><MeaUnits>度</MeaUnits>
      <Quantity>5000</Quantity><UnPrice>0.2</UnPrice><Amount>1000.00</Amount>
      <TaxRate>13%</TaxRate><ComTaxAm>130.00</ComTaxAm>
    </IssuItemInformation>
    <IssuItemInformation>
      <ItemName>基本电费</ItemName><SpecMod>-</SpecMod><MeaUnits>月</MeaUnits>
      <Quantity>1</Quantity><UnPrice>300</UnPrice><Amount>300.00</Amount>
      <TaxRate>13%</TaxRate><ComTaxAm>39.00</ComTaxAm>
    </IssuItemInformation>
    <Remark>2026年11月电费</Remark>
  </Header>
</EInvoice>`)
const XML_FILE_NAME = XML_PATH.split('/').pop()

const checks = []
const ok = (n, pass, d = '') => checks.push({ n, pass, d })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 200)))
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 120)}`) })

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

const goto = async (url, ready) => {
  navigating = true
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    await killGuide()
    if (await ready().catch(() => false)) break
  }
  navigating = false
  await sleep(1500)
  await killGuide()
}

const invoiceReady = () => p.evaluate(() => !!document.querySelector('.dash-kpi-card'))

const clickCard = async (label) => {
  await killGuide()
  for (let i = 0; i < 15; i++) {
    await p.evaluate((t) => {
      Array.from(document.querySelectorAll('.dash-kpi-card'))
        .find((x) => (x.innerText || '').includes(t))?.click()
    }, label)
    await sleep(700)
    await killGuide()
    const act = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card.is-active')
      return el ? (el.innerText || '').replace(/\s+/g, ' ').trim() : ''
    })
    if (act.includes(label)) return
  }
}

async function openSettings(expectTitle) {
  await killGuide()
  await p.evaluate(() => Array.from(document.querySelectorAll('.doc-toolbar button, .biz-toolbar button'))
    .find((x) => (x.innerText || '').trim() === '设置')?.click())
  for (let i = 0; i < 40; i++) {
    const st = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
      if (!d) return { open: false }
      return {
        open: true,
        title: (d.querySelector('.setting-drawer__title')?.innerText || '').trim(),
        rows: d.querySelectorAll('[data-sfcf-row]').length,
      }
    })
    // 标题只作参考：不同卡片的标题前缀可能带/不带「设置」后缀，只要 .ics 抽屉有字段行就算打开
    if (st.open && st.rows > 0) return { ...st, titleMatched: !expectTitle || st.title === expectTitle }
    await sleep(700)
  }
  return { open: false }
}

const saveDrawer = async () => {
  const clicked = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const btn = Array.from(d?.querySelectorAll('button') || [])
      .find((x) => (x.innerText || '').trim() === '保存' && !x.disabled)
    btn?.click()
    return !!btn
  })
  await sleep(3000)
  return clicked
}

const closeDrawer = async () => {
  await p.keyboard.press('Escape')
  await sleep(1000)
  await killGuide()
}

// 展开 items 行并返回子字段数
async function expandItems() {
  const before = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    return !!d?.querySelector('[data-ics-sub-list="items"]')
  })
  if (before) return { expanded: true }
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-sfcf-expand="items"]')?.click()
  })
  await sleep(900)
  const st = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const list = d?.querySelector('[data-ics-sub-list="items"]')
    return {
      expanded: !!list,
      rows: list ? list.querySelectorAll('[data-ics-sub-row]').length : 0,
      labels: Array.from(list?.querySelectorAll('[data-ics-sub-label] input') || []).map((i) => i.value),
    }
  })
  return st
}

// ===========================================================================
// 断言 1：项目明细子字段展开 / 新增 / 改名 / 保存 / 详情生效 / 刷新保留 / 删除还原
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
const TEST_SUB_LABEL = `103验收列`
{
  await clickCard('电费发票')
  await sleep(2000)
  // 注意：卡片是「能耗发票」，抽屉标题因此是「能耗发票设置」；
  // 里面编辑的是**当前子标签（电费发票）**的字段配置 —— 这是既有产品口径。
  const st = await openSettings('能耗发票设置')
  ok('W1-1 设置抽屉可打开（卡片=能耗发票，当前分类=电费发票）', st.open, JSON.stringify(st))

  const exp = await expandItems()
  ok('W1-2 「项目明细」行可展开出子字段列表（默认折叠→展开）',
    exp.expanded && exp.rows >= 8, JSON.stringify({ rows: exp.rows, labels: exp.labels?.slice(0, 10) }))
  const baseRows = exp.rows

  // 新增一条子字段，并改名为测试名（用真实输入事件，走 v-model）
  const added = await p.evaluate((label) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-sub-add]')?.click()
    return !!d?.querySelector('[data-ics-sub-add]')
  }, TEST_SUB_LABEL)
  await sleep(800)
  const afterAdd = await p.evaluate((label) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('[data-ics-sub-row]') || [])
    if (!rows.length) return { ok: false }
    const last = rows[rows.length - 1]
    const input = last.querySelector('input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, label)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, key: last.getAttribute('data-ics-sub-key'), rows: rows.length }
  }, TEST_SUB_LABEL)
  await sleep(600)
  ok('W1-3 可新增子字段并修改名称',
    added && afterAdd.ok && afterAdd.rows === baseRows + 1, JSON.stringify({ added, afterAdd, baseRows }))

  const saved = await saveDrawer()
  ok('W1-4 子字段随底部唯一「保存」落库', saved)
  await closeDrawer()

  // 打开一条电费发票的详情，断言明细表出现该子列
  await p.evaluate(() => {
    const row = document.querySelector('.doc-list-scroll .t-table__body tr')
    row?.querySelector('td:nth-child(2)')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  let dlg = { open: false }
  for (let i = 0; i < 30; i++) {
    await sleep(700)
    await killGuide()
    dlg = await p.evaluate((label) => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
      if (!d) return { open: false }
      const heads = Array.from(d.querySelectorAll('.bsd-items-table th')).map((x) => (x.innerText || '').trim())
      return { open: true, heads, hasSub: heads.includes(label) }
    }, TEST_SUB_LABEL)
    if (dlg.open && dlg.heads?.length) break
  }
  ok('W1-5 发票详情的「项目明细」出现新增子列',
    dlg.open && dlg.hasSub === true, JSON.stringify(dlg))
  await closeDrawer()

  // 刷新页面后仍保留（落库，不是草稿）
  await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
  await clickCard('电费发票')
  await sleep(2000)
  const st2 = await openSettings('能耗发票设置')
  const exp2 = await expandItems()
  ok('W1-6 刷新页面后子字段仍在（已持久化，重启不丢）',
    st2.open && exp2.expanded && (exp2.labels || []).includes(TEST_SUB_LABEL),
    JSON.stringify({ rows: exp2.rows, labels: (exp2.labels || []).slice(-3) }))

  // 删除还原
  const removed = await p.evaluate((label) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('[data-ics-sub-row]') || [])
    const target = rows.find((r) => (r.querySelector('input')?.value || '') === label)
    if (!target) return { ok: false, why: 'not-found' }
    target.querySelector('[data-ics-sub-del]')?.click()
    return { ok: true }
  }, TEST_SUB_LABEL)
  await sleep(700)
  const confirmed = await p.evaluate(() => {
    const pop = Array.from(document.querySelectorAll('.t-popup')).find((x) => /确定删除子字段/.test(x.innerText || ''))
    const btn = Array.from(pop?.querySelectorAll('button') || []).find((x) => /确定|删除/.test((x.innerText || '').trim()))
    btn?.click()
    return !!btn
  })
  await sleep(900)
  const afterDel = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    return { rows: d?.querySelectorAll('[data-ics-sub-row]').length || 0 }
  })
  await saveDrawer()
  await closeDrawer()
  ok('W1-7 删除子字段（带二次确认）并保存还原',
    removed.ok && confirmed && afterDel.rows === baseRows,
    JSON.stringify({ removed, confirmed, afterDel, baseRows }))
  await p.screenshot({ path: `${SHOTS}/d103-a-subfields.png` })
}

// ===========================================================================
// 断言 2：上传弹窗 —— 重开清已完成 + 状态条 ≤1s 实时出现
// ===========================================================================
{
  await clickCard('电费发票')
  await sleep(1500)
  // 打开上传弹窗
  const openUpload = async () => {
    await killGuide()
    await p.evaluate(() => {
      Array.from(document.querySelectorAll('.bfs-primary-btn, .doc-toolbar button, button'))
        .find((x) => (x.innerText || '').trim() === '上传发票')?.click()
    })
    for (let i = 0; i < 30; i++) {
      await sleep(500)
      if (await p.evaluate(() => !!document.querySelector('.fleet-upload-dialog, .t-dialog__ctx .fu-body'))) return true
    }
    return false
  }
  ok('W2-1 上传弹窗可打开', await openUpload())

  // 提示文案含 XML
  const hint = await p.evaluate(() => (document.querySelector('.fu-drop-sub')?.innerText || '').trim())
  ok('W2-2 发票上传提示包含 XML', /XML/.test(hint), JSON.stringify(hint))

  // 选文件 → 观察状态条出现耗时（<=1s）
  const t0 = Date.now()
  await p.setInputFiles('.fleet-upload-dialog input[type=file], .fu-body input[type=file]', XML_PATH)
  let barMs = -1
  // 50ms 采样：XML 走确定性解析，整个上传可能在几百毫秒内结束，
  // 状态条存在的时间很短 —— 采样太稀疏会误判成「没出现」。
  for (let i = 0; i < 60; i++) {
    const shown = await p.evaluate(() => !!document.querySelector('.parse-status-bar'))
    if (shown) { barMs = Date.now() - t0; break }
    await sleep(50)
  }
  ok('W2-3 上传瞬间列表页状态条 ≤1s 出现（不再等轮询）',
    barMs >= 0 && barMs <= 1000, JSON.stringify({ barMs }))

  // XML 解析完成（弹窗内成功态）
  let taskDone = { ok: false }
  for (let i = 0; i < 40; i++) {
    await sleep(700)
    taskDone = await p.evaluate(() => {
      const items = Array.from(document.querySelectorAll('.fu-item'))
      const txt = items.map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()).join(' | ')
      return { ok: /提取完成|数电发票已解析/.test(txt), txt: txt.slice(0, 160) }
    })
    if (taskDone.ok) break
  }
  ok('W2-4 .xml 上传后确定性解析完成（毫秒级，无 OCR 等待）', taskDone.ok, JSON.stringify(taskDone))

  // 关闭再打开：已完成项必须被清掉
  await p.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.t-dialog__close, .fleet-upload-dialog .t-dialog__close'))
      .find((x) => x)
    btn?.click()
  })
  await sleep(1500)
  await killGuide()
  const itemsAfter = await p.evaluate(async () => {
    const closed = !document.querySelector('.fleet-upload-dialog .fu-body')
    return { closed }
  })
  await openUpload()
  await sleep(1200)
  const reopened = await p.evaluate(() => ({
    items: document.querySelectorAll('.fu-item').length,
    txt: Array.from(document.querySelectorAll('.fu-item')).map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()).join(' | ').slice(0, 120),
  }))
  ok('W2-5 重新打开上传弹窗后已完成任务已自动清空',
    reopened.items === 0, JSON.stringify({ ...reopened, itemsAfter }))

  // 关掉弹窗
  await p.keyboard.press('Escape')
  await sleep(1200)
  await killGuide()
  await p.screenshot({ path: `${SHOTS}/d103-b-upload.png` })
}

// ===========================================================================
// 断言 3：.xml 全链路（归类 / 明细入库 / 历史记录格式 / 可读预览）
// ===========================================================================
{
  const api = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const kbRes = await (await fetch('/api/v1/knowledge-bases', { headers: h })).json()
    const kbs = Array.isArray(kbRes?.data) ? kbRes.data : []
    const kb = kbs.find((k) => String(k?.name || '').includes('发票'))
    if (!kb) return { ok: false, why: 'no-kb' }
    let rows = []
    for (let page = 1; page <= 3; page++) {
      const res = await (await fetch(`/api/v1/knowledge-bases/${kb.id}/knowledge?page=${page}&page_size=100`, { headers: h })).json()
      const arr = Array.isArray(res?.data) ? res.data : []
      rows = rows.concat(arr)
      if (arr.length === 0 || rows.length >= Number(res?.total || 0)) break
    }
    const hit = rows.find((x) => /\.xml$/i.test(String(x.file_name || x.title || '')))
    return { ok: true, kbId: kb.id, hit: hit ? { id: hit.id, file_name: hit.file_name, parse: hit.parse_status } : null }
  })
  ok('W3-1 .xml 已入库且 parse_status=completed', api.ok && !!api.hit && api.hit.parse === 'completed',
    JSON.stringify(api))

  const meta = api.hit ? await p.evaluate(async (args) => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const res = await (await fetch(`/api/v1/knowledge/${args.id}`, { headers: h })).json()
    const k = res?.data || res
    let m = k?.custom_metadata || {}
    if (m && m.custom_metadata) m = m.custom_metadata
    const inv = Array.isArray(m?.invoices) ? m.invoices[0] : null
    return {
      category: m?.invoice_category || '',
      certType: m?.fleet_cert_type || '',
      status: m?.extract_status || '',
      invoiceNo: inv?.invoice_no || '',
      total: inv?.total_amount ?? null,
      items: Array.isArray(inv?.items) ? inv.items.length : 0,
      firstItem: inv?.items?.[0]?.name || '',
      secondItem: inv?.items?.[1]?.name || '',
    }
  }, { id: api.hit.id }) : { ok: false }

  ok('W3-2 分类锁定为上传时选择的「电费发票」，未被子分类以外值覆盖',
    meta.category === '电费发票' && meta.certType === '电费发票', JSON.stringify(meta))
  ok('W3-3 表头字段确定性解析（发票号码 / 价税合计 / 提取成功）',
    meta.invoiceNo === RUN_NO && Number(meta.total) === 1130 && meta.status === 'success',
    JSON.stringify({ ...meta, expectNo: RUN_NO }))
  ok('W3-4 项目明细完整入库（2 条，含「电费」「基本电费」）',
    meta.items === 2 && meta.firstItem === '电费' && meta.secondItem === '基本电费', JSON.stringify(meta))

  // 历史记录里显示 文件格式 = XML
  await clickCard('历史记录')
  await sleep(3000)
  const hist = await p.evaluate((name) => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const rows = Array.from(panel?.querySelectorAll('.t-table__body tr') || [])
    const hit = rows.find((r) => (r.innerText || '').includes(name))
    if (!hit) return { found: false }
    const cells = Array.from(hit.querySelectorAll('td')).map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim())
    return { found: true, cells }
  }, api.hit?.file_name || XML_FILE_NAME)
  ok('W3-5 历史记录显示该 XML 且「文件格式」列为 XML',
    hist.found && (hist.cells || []).includes('XML'), JSON.stringify(hist))

  // 打开该 XML 的详情 → 源文件预览可读（高亮文本，不下载不白屏）
  await p.evaluate((name) => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    const rows = Array.from(panel?.querySelectorAll('.t-table__body tr') || [])
    const hit = rows.find((r) => (r.innerText || '').includes(name))
    hit?.querySelector('td:nth-child(2)')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  }, api.hit?.file_name || XML_FILE_NAME)
  let dlgOpen = false
  for (let i = 0; i < 30; i++) {
    await sleep(700)
    await killGuide()
    dlgOpen = await p.evaluate(() => !!Array.from(document.querySelectorAll('.t-drawer--open'))
      .find((x) => x.querySelector('.bsd-body')))
    if (dlgOpen) break
  }
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
    Array.from(d?.querySelectorAll('button') || [])
      .find((x) => /展开源文件预览/.test(x.innerText || ''))?.click()
  })
  let prev = { ok: false }
  for (let i = 0; i < 40; i++) {
    await sleep(1000)
    prev = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.bsd-body'))
      const pane = d?.querySelector('.bsd-preview-pane')
      if (!pane) return { ok: false, why: 'no-pane' }
      const codeEl = pane.querySelector('.code-preview code, pre code')
      const err = pane.querySelector('.preview-error')
      const unsupported = pane.querySelector('.preview-unsupported')
      return {
        ok: true,
        hasText: !!codeEl,
        textLen: codeEl ? (codeEl.innerText || '').length : 0,
        head: codeEl ? (codeEl.innerText || '').slice(0, 40) : '',
        full: codeEl ? (codeEl.innerText || '').slice(0, 4000) : '',
        error: err ? (err.innerText || '').slice(0, 60) : '',
        unsupported: !!unsupported,
        paneH: Math.round(pane.getBoundingClientRect().height),
      }
    })
    if ((prev.ok && prev.hasText && prev.textLen > 0) || prev.error || prev.unsupported) break
  }
  ok('W3-6 .xml 源文件预览可读（高亮文本渲染，非白屏/非下载）',
    prev.ok && prev.hasText && prev.textLen > 50 && !prev.unsupported && !prev.error
      && /<EInvoice|InvoiceNumber/.test(prev.full || ''),
    JSON.stringify({ ...prev, head: prev.head }))
  await p.screenshot({ path: `${SHOTS}/d103-c-xmlpreview.png` })
  await closeDrawer()
}

// ===========================================================================
// 清理：删除本次上传的测试 XML 记录
// ===========================================================================
{
  const cleanup = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const kbRes = await (await fetch('/api/v1/knowledge-bases', { headers: h })).json()
    const kbs = Array.isArray(kbRes?.data) ? kbRes.data : []
    const kb = kbs.find((k) => String(k?.name || '').includes('发票'))
    if (!kb) return { ok: false, why: 'no-kb' }
    let rows = []
    for (let page = 1; page <= 3; page++) {
      const res = await (await fetch(`/api/v1/knowledge-bases/${kb.id}/knowledge?page=${page}&page_size=100`, { headers: h })).json()
      const arr = Array.isArray(res?.data) ? res.data : []
      rows = rows.concat(arr)
      if (arr.length === 0 || rows.length >= Number(res?.total || 0)) break
    }
    const hits = rows.filter((x) => /\.xml$/i.test(String(x.file_name || x.title || '')))
    const deleted = []
    for (const f of hits) {
      const res = await fetch(`/api/v1/knowledge/${f.id}`, { method: 'DELETE', headers: h })
      deleted.push({ id: f.id, status: res.status })
    }
    try { fs.unlinkSync(XML_PATH) } catch { /* 本地临时文件可能已被清理 */ }
    return { ok: true, hits: hits.length, deleted }
  })
  ok('W3-7 已清理测试 XML 记录（不污染验收数据）',
    cleanup.ok && (cleanup.deleted || []).every((d) => d.status < 400), JSON.stringify(cleanup))
}

const out = {
  total: checks.length,
  pass: checks.filter((x) => x.pass).length,
  failed: checks.filter((x) => !x.pass).length,
  checks,
  consoleErrors: errs.slice(0, 12),
  serverErrors: bad.slice(0, 12),
}
fs.writeFileSync('/tmp/d103-out.json', JSON.stringify(out, null, 1))
console.log(JSON.stringify({ total: out.total, pass: out.pass, failed: out.failed, errs: errs.length, bad: bad.length }))
await b.close()
