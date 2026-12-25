// 第 117-B12.1 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖 4 项真机闭环：
//   1) 所属期全分类前一月（电费/油费/通行费/电话费/快递费）
//   2) 全分类抽屉「所属期」均为月份选择组件（可弹出月份面板）
//   3) 编辑态保存无「发票号码重复」弹窗（重复票号场景）+ 弹窗层级高于抽屉
//   4) 删除边界闭环（临时测试数据）：多页删单页保留源文件 / 末页删除级联删源文件 /
//      历史记录删源文件二次确认级联删除且无孤儿
import { chromium } from 'playwright'
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import crypto from 'node:crypto'

const APP = 'http://127.0.0.1:5173'
const API_BASE = 'http://127.0.0.1:8080'
const KB = '3919e8d5-190e-4e1f-adca-77af7f117cfc'
const TENANT = 10000
const SHOTS = '/tmp/pw/shots'
const TOKEN = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
function ok(name, pass, detail = '') {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---- psql helper（临时测试数据准备/清理/DB 校验） ----
function psql(sql) {
  const f = `/tmp/b121_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.sql`
  fs.writeFileSync(f, sql)
  const out = execSync(
    `bash -lc 'cd /opt/weknora-dev && set -a && . ./.env && set +a && PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "\${DB_PORT:-5432}" -U "$DB_USER" -d "$DB_NAME" -tA -f ${f}'`,
    { encoding: 'utf8' },
  )
  try { fs.unlinkSync(f) } catch { /* ignore */ }
  return out.trim()
}

async function api(method, path, body) {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  try { return { status: res.status, ...JSON.parse(text) } } catch { return { status: res.status, _raw: text } }
}

function invoiceMeta(category, invoices) {
  return JSON.stringify({
    kind: 'invoice', extract_status: 'success',
    invoice_category: category, fleet_cert_type: category,
    invoices,
  })
}
function inv(no, date, page, amount) {
  return {
    invoice_no: no, invoice_date: date, invoice_type: '办公用品', category: '办公用品',
    total_amount: amount, amount, tax: 0, page,
  }
}

function insertTestFile(id, name, category, invoices) {
  const meta = invoiceMeta(category, invoices).replace(/'/g, "''")
  psql(`INSERT INTO knowledges (id, tenant_id, knowledge_base_id, type, title, file_name, file_type, file_size, parse_status, source, custom_metadata, created_at, updated_at)
VALUES ('${id}', ${TENANT}, '${KB}', 'file', '${name}', '${name}.pdf', 'pdf', 1024, 'completed', '', '${meta}'::jsonb, now(), now());`)
}

// 临时测试数据
const IDS = {
  multi: crypto.randomUUID(),
  dupA: crypto.randomUUID(),
  dupB: crypto.randomUUID(),
  hist: crypto.randomUUID(),
}
const DUP_NO = 'TEST-B121-DUP-0001'
const DUP_NO2 = 'TEST-B121-DUP-0002'

function setupTempData() {
  psql(`DELETE FROM knowledges WHERE id IN ('${IDS.multi}','${IDS.dupA}','${IDS.dupB}','${IDS.hist}');`)
  insertTestFile(IDS.multi, 'TEST_B121_MULTI', '办公用品', [
    inv('TEST-B121-M-001', '2026-12-01', 1, 100),
    inv('TEST-B121-M-002', '2026-12-01', 2, 200),
  ])
  insertTestFile(IDS.dupA, 'TEST_B121_DUP_A', '办公用品', [inv(DUP_NO, '2026-12-02', 1, 10)])
  insertTestFile(IDS.dupB, 'TEST_B121_DUP_B', '办公用品', [inv(DUP_NO2, '2026-12-02', 1, 10)])
  insertTestFile(IDS.hist, 'TEST_B121_HIST', '办公用品', [inv('TEST-B121-H-001', '2026-12-03', 1, 50)])
}
function cleanupTempData() {
  psql(`DELETE FROM knowledges WHERE id IN ('${IDS.multi}','${IDS.dupA}','${IDS.dupB}','${IDS.hist}');`)
}
function countKnowledge(id) {
  const out = psql(`SELECT count(*) FROM knowledges WHERE id = '${id}' AND deleted_at IS NULL;`)
  return Number(out.split('\n').pop().trim()) || 0
}
function invoiceCountInDB(id) {
  const out = psql(`SELECT COALESCE(jsonb_array_length(custom_metadata->'invoices'), -1) FROM knowledges WHERE id = '${id}';`)
  return Number(out.split('\n').pop().trim())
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

async function clickSubTab(page, name) {
  const okClick = await page.evaluate((n) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === n)
    if (!el) return false
    el.click()
    return true
  }, name)
  if (!okClick) return false
  await sleep(5000)
  return true
}

async function waitRows(page, min = 1) {
  for (let i = 0; i < 20; i++) {
    const n = await page.evaluate(() => document.querySelectorAll('.t-table__body tr, tbody tr').length)
    if (n >= min) return n
    await sleep(1000)
  }
  return 0
}

/** 打开首行详情抽屉并等表单有内容。 */
async function openFirstRowDetail(page) {
  const pt = await page.evaluate(() => {
    const tr = document.querySelector('.t-table__body tr, tbody tr')
    if (!tr) return null
    tr.scrollIntoView({ block: 'center' })
    return true
  })
  if (!pt) return false
  await sleep(500)
  const box = await page.evaluate(() => {
    const tr = document.querySelector('.t-table__body tr, tbody tr')
    if (!tr) return null
    const tds = tr.querySelectorAll('td')
    const cell = tds[2] || tr
    const r = cell.getBoundingClientRect()
    return {
      x: Math.max(40, Math.min(Math.round(r.x + r.width / 2), window.innerWidth - 40)),
      y: Math.max(40, Math.min(Math.round(r.y + r.height / 2), window.innerHeight - 40)),
    }
  })
  if (!box) return false
  await page.mouse.click(box.x, box.y)
  for (let i = 0; i < 25; i++) {
    // 必须命中「可见抽屉」里的有内容字段（隐藏空壳抽屉的 .bsd-fields 是空的）
    const ready = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.t-drawer')].find((x) => x.getBoundingClientRect().width > 200 && /发票详情|详情/.test(x.innerText || ''))
      return !!(d && [...d.querySelectorAll('.t-form__item')].some((it) => (it.innerText || '').trim().length > 0 && it.querySelector('input')))
    })
    if (ready) { await sleep(1200); return true }
    await sleep(700)
  }
  return false
}

async function closeDrawer(page) {
  await page.keyboard.press('Escape')
  await sleep(900)
  const still = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.t-drawer')].find((x) => x.getBoundingClientRect().width > 200 && /发票详情|详情/.test(x.innerText || ''))
    return !!(d && d.querySelector('input'))
  })
  if (still) {
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /^取消$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
      if (b) b.click()
    })
    await sleep(800)
  }
}

/** 读抽屉「所属期」控件信息：是否月份选择器 + 点击能否弹出月份面板。 */
async function checkDrawerPeriodPicker(page) {
  const info = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.t-drawer')].find((x) => x.getBoundingClientRect().width > 200 && /发票详情|详情/.test(x.innerText || ''))
    if (!d) return null
    const it = [...d.querySelectorAll('.t-form__item')].find((x) => (x.innerText || '').includes('所属期'))
    if (!it) return null
    const inp = it.querySelector('input')
    if (!inp) return null
    const r = inp.getBoundingClientRect()
    return {
      value: inp.value,
      hasDatePicker: !!it.querySelector('.t-date-picker'),
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
    }
  })
  if (!info) return null
  await page.mouse.click(info.x, info.y)
  await sleep(900)
  const panel = await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.t-date-picker__cell')].filter((c) => c.getBoundingClientRect().width > 0)
    return { cells: cells.length, months: cells.slice(0, 12).map((c) => (c.innerText || '').trim()).join(',') }
  })
  await page.keyboard.press('Escape')
  await sleep(500)
  return { ...info, panel }
}

// =========================================================================
// 阶段 A：API + DB 层（仅跑一次）
// =========================================================================
async function phaseA() {
  // A1：全分类所属期 = 开票前一月（API 全量抽样）
  const rows = []
  for (let page = 1; page <= 20; page++) {
    const res = await api('GET', `/api/v1/knowledge-bases/${KB}/invoices?date_range_all=1&page_size=200&page=${page}`)
    const arr = res?.data || []
    rows.push(...arr)
    if (arr.length < 200) break
  }
  const prevMonth = (d) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return ''
    const [y, m] = d.split('-').map(Number)
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    return `${py}-${String(pm).padStart(2, '0')}`
  }
  // 第 117-B12.3 轮更新断言：所属期改为「每分类可配置开关」——
  // 开启（prev_month=true）→ 开票上月；关闭（默认）→ 开票当月。期望值按分类配置动态计算。
  const catCfgRes = await api('GET', '/api/v1/fleet/categories?scope=invoice')
  const catCfg = Object.fromEntries((Array.isArray(catCfgRes?.data) ? catCfgRes.data : []).map((c) => [String(c.name), !!c.accounting_period_prev_month]))
  const wantCats = ['电费发票', '油费发票', '通行费发票', '办公用品', '快递费']
  const bad = []
  const sampled = {}
  for (const cat of wantCats) {
    const hit = rows.find((r) => (r.invoice_type === cat || r.category === cat) && /^\d{4}-\d{2}-\d{2}$/.test(r.invoice_date || '') && !r.accounting_period_locked)
    if (!hit) { bad.push(`${cat}: 无样本`); continue }
    const prevOn = !!catCfg[cat]
    const want = prevOn ? prevMonth(hit.invoice_date) : hit.invoice_date.slice(0, 7)
    sampled[cat] = `${hit.invoice_date}->${hit.accounting_period}(prev=${prevOn})`
    if (hit.accounting_period !== want) bad.push(`${cat}: ${hit.invoice_date} -> ${hit.accounting_period} (期望 ${want})`)
  }
  ok('A1 所属期按分类开关（开=开票上月 / 关=开票当月；电费/油费/通行费/办公用品/快递费）', bad.length === 0, bad.length ? bad.join('; ') : JSON.stringify(sampled))

  // A2：重复票号编辑保存不 409（临时 DUP 数据）
  const dupDetail = await api('GET', `/api/v1/knowledge/${IDS.dupA}`)
  const dupMeta = dupDetail?.data?.custom_metadata || dupDetail?.custom_metadata
  if (dupMeta) {
    const put = await api('PUT', `/api/v1/knowledge-bases/${KB}/knowledge/${IDS.dupA}/invoice-metadata`, { custom_metadata: dupMeta })
    ok('A2 编辑已有发票（同票号重复记录存在）保存不返回 409', put.status === 200 && put.success !== false, `status=${put.status} msg=${String(put.message || '').slice(0, 60)}`)
  } else {
    ok('A2 编辑已有发票保存不返回 409', false, '读取临时 DUP 详情失败')
  }

  // A3：多页删单页 → 保留源文件与其余页
  const del1 = await api('POST', `/api/v1/knowledge-bases/${KB}/knowledge/${IDS.multi}/delete-invoice-page`, { page: 1 })
  const remain = invoiceCountInDB(IDS.multi)
  ok('A3 多页文件删单页：保留源文件且剩余 1 页', del1.status === 200 && del1?.deleted_file === false && remain === 1 && countKnowledge(IDS.multi) === 1,
    `status=${del1.status} deleted_file=${del1?.deleted_file} remain=${remain} file=${countKnowledge(IDS.multi)}`)

  // A4：删最后 1 页 → 级联删源文件（零孤儿）
  const del2 = await api('POST', `/api/v1/knowledge-bases/${KB}/knowledge/${IDS.multi}/delete-invoice-page`, { page: 1 })
  ok('A4 删除最后 1 页：级联删除源文件（零孤儿）', del2.status === 200 && del2?.deleted_file === true && countKnowledge(IDS.multi) === 0,
    `status=${del2.status} deleted_file=${del2?.deleted_file} file=${countKnowledge(IDS.multi)}`)
}

// =========================================================================
// 阶段 B：UI 真机（1920 + 1280）
// =========================================================================
async function runUI(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 })
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => pageErrors.push(String(e && (e.message || e)).slice(0, 200)))

  // 重建临时多页文件（阶段 A 已把它删掉；B4 需要 2 页）
  psql(`DELETE FROM knowledges WHERE id = '${IDS.multi}';`)
  insertTestFile(IDS.multi, 'TEST_B121_MULTI', '办公用品', [
    inv('TEST-B121-M-001', '2026-12-01', 1, 100),
    inv('TEST-B121-M-002', '2026-12-01', 2, 200),
  ])
  await bootPage(page)

  // ---- B1：全分类抽屉「所属期」均为月份选择组件 ----
  const combos = [
    { card: '能耗发票', tab: '电费发票' },
    { card: '能耗发票', tab: '油费发票' },
    { card: '通行费发票', tab: '' },
    { card: '其它票据', tab: '电话费' },
    { card: '其它票据', tab: '快递费' },
  ]
  const compBad = []
  for (const c of combos) {
    await clickTopCard(page, c.card)
    if (c.tab) await clickSubTab(page, c.tab)
    let rowsN = await waitRows(page, 1)
    if (rowsN === 0 && c.tab) { await clickSubTab(page, c.tab); rowsN = await waitRows(page, 1) }
    await sleep(1500)
    let opened = await openFirstRowDetail(page)
    if (!opened) { await sleep(2500); opened = await openFirstRowDetail(page) }
    if (!opened) { compBad.push(`${c.tab || c.card}: 打不开抽屉(rows=${rowsN})`); continue }
    const info = await checkDrawerPeriodPicker(page)
    if (!info) { compBad.push(`${c.tab || c.card}: 无所属期字段`) }
    else if (!info.hasDatePicker) compBad.push(`${c.tab || c.card}: 非月份选择器(value=${info.value})`)
    else if (!info.panel || info.panel.cells < 12) compBad.push(`${c.tab || c.card}: 月份面板未弹出(${JSON.stringify(info.panel)})`)
    if (c.tab === '油费发票') await page.screenshot({ path: `${SHOTS}/117b121-${tag}-oil-drawer.png` })
    if (c.card === '通行费发票') await page.screenshot({ path: `${SHOTS}/117b121-${tag}-toll-drawer.png` })
    await closeDrawer(page)
  }
  ok(`${tag} 5 个分类抽屉「所属期」全部为月份选择组件且可弹出月份面板`, compBad.length === 0, compBad.join('; '))

  // ---- B2：编辑态保存无「发票号码重复」弹窗（改开票人 → 保存 → 改回） ----
  await clickTopCard(page, '能耗发票')
  await clickSubTab(page, '电费发票')
  await waitRows(page, 1)
  await sleep(1200)
  let savedOk = false
  let noDupDialog = true
  if (await openFirstRowDetail(page)) {
    const issuerBox = await page.evaluate(() => {
      const it = [...document.querySelectorAll('.bsd-fields .t-form__item')].find((x) => (x.innerText || '').includes('开票人'))
      if (!it) return null
      const inp = it.querySelector('input')
      if (!inp) return null
      const r = inp.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), val: inp.value || '' }
    })
    if (issuerBox) {
      await page.mouse.click(issuerBox.x, issuerBox.y)
      await sleep(300)
      await page.keyboard.press('Control+A')
      await page.keyboard.type(issuerBox.val + 'X')
      await sleep(300)
      // 点保存
      const btn = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /^保存$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      if (btn) {
        await page.mouse.click(btn.x, btn.y)
        await sleep(4500)
        const state = await page.evaluate(() => {
          const dialogVisible = [...document.querySelectorAll('.t-dialog')].some((d) => {
            const r = d.getBoundingClientRect()
            return r.width > 0 && /发票号码重复/.test(d.innerText || '')
          })
          const d = [...document.querySelectorAll('.t-drawer')].find((x) => x.getBoundingClientRect().width > 200 && /发票详情|详情/.test(x.innerText || ''))
          const drawerOpen = !!(d && [...d.querySelectorAll('.t-form__item')].some((it) => (it.innerText || '').trim().length > 0 && it.querySelector('input')))
          return { dialogVisible, drawerOpen }
        })
        noDupDialog = !state.dialogVisible
        savedOk = !state.drawerOpen
      }
    }
  }
  // 还原开票人（测试只改这一个字段：改回原值再保存，避免把改动留在真实票上）
  if (savedOk) {
    await waitRows(page, 1)
    await sleep(800)
    if (await openFirstRowDetail(page)) {
      const restore = await page.evaluate(() => {
        const it = [...document.querySelectorAll('.bsd-fields .t-form__item')].find((x) => (x.innerText || '').includes('开票人'))
        if (!it) return null
        const inp = it.querySelector('input')
        if (!inp) return null
        const r = inp.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), val: inp.value || '' }
      })
      if (restore && /X+$/.test(restore.val)) {
        await page.mouse.click(restore.x, restore.y)
        await sleep(300)
        await page.keyboard.press('Control+A')
        await page.keyboard.type(restore.val.replace(/X+$/, ''))
        await sleep(300)
        const btn2 = await page.evaluate(() => {
          const b = [...document.querySelectorAll('button')].find((x) => /^保存$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
          if (!b) return null
          const r = b.getBoundingClientRect()
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        })
        if (btn2) { await page.mouse.click(btn2.x, btn2.y); await sleep(3500) }
      }
      await closeDrawer(page)
    }
  }

  ok(`${tag} 编辑已有发票保存成功且无「发票号码重复」弹窗`, savedOk && noDupDialog, `saved=${savedOk} noDupDialog=${noDupDialog}`)

  // ---- B3：重复校验弹窗 z-index 高于抽屉（编辑时改票号为库内已有新票号触发 409） ----
  // 打开临时 DUP_A 文件（票号 DUP_NO），把它改成 DUP_NO2（DUP_B 已占用）→ 409 弹窗。
  await clickTopCard(page, '其它票据')
  await clickSubTab(page, '办公用品')
  await sleep(1500)
  await page.evaluate(() => {
    const inp = document.querySelector('input[placeholder="搜索全部字段"]')
    if (inp) {
      inp.focus()
      inp.value = 'TEST_B121_DUP_A'
      inp.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await sleep(4000)
  let zOk = false
  let zDetail = ''
  if (await openFirstRowDetail(page)) {
    const noBox = await page.evaluate(() => {
      const it = [...document.querySelectorAll('.bsd-fields .t-form__item')].find((x) => (x.innerText || '').includes('发票号码'))
      if (!it) return null
      const inp = it.querySelector('input')
      if (!inp) return null
      const r = inp.getBoundingClientRect()
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), val: inp.value || '' }
    })
    if (noBox) {
      await page.mouse.click(noBox.x, noBox.y)
      await sleep(300)
      await page.keyboard.press('Control+A')
      await page.keyboard.type(DUP_NO2)
      await sleep(300)
      const btn = await page.evaluate(() => {
        const b = [...document.querySelectorAll('button')].find((x) => /^保存$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
        if (!b) return null
        const r = b.getBoundingClientRect()
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
      })
      if (btn) {
        await page.mouse.click(btn.x, btn.y)
        await sleep(4000)
        const z = await page.evaluate(() => {
          const pickZ = (el) => {
            if (!el) return 0
            const cs = getComputedStyle(el)
            return Number(cs.zIndex) || 0
          }
          const drawers = [...document.querySelectorAll('.t-drawer')].filter((d) => d.getBoundingClientRect().width > 100)
          const drawerZ = Math.max(0, ...drawers.map(pickZ))
          const dialogs = [...document.querySelectorAll('.t-dialog')].filter((d) => /发票号码重复/.test(d.innerText || '') && d.getBoundingClientRect().width > 0)
          // TDesign 的层级在 .t-dialog__ctx（fixed 容器）上，不在 .t-dialog 内容框
          const ctx = dialogs.length ? (dialogs[0].closest('.t-dialog__ctx') || dialogs[0]) : null
          const dialogZ = ctx ? pickZ(ctx) : 0
          return { drawerZ, dialogZ, hasDialog: dialogs.length > 0 }
        })
        zOk = z.hasDialog && z.dialogZ > z.drawerZ
        zDetail = JSON.stringify(z)
        await page.screenshot({ path: `${SHOTS}/117b121-${tag}-dup-dialog.png` })
        // 取消弹窗（不强制保存）
        await page.evaluate(() => {
          const b = [...document.querySelectorAll('.t-dialog button')].find((x) => /^取消$/.test((x.innerText || '').trim()))
          if (b) b.click()
        })
        await sleep(800)
      }
    }
    await closeDrawer(page)
  }
  ok(`${tag} 重复校验弹窗 z-index 高于抽屉`, zOk, zDetail)

  // ---- B4：列表删除确认气泡「级联删源文件」提醒（单页临时文件：删后无剩余） ----
  await clickTopCard(page, '其它票据')
  await clickSubTab(page, '办公用品')
  await sleep(2000)
  // 搜索单页临时文件（文件名 TEST_B121_HIST）
  await page.evaluate(() => {
    const inp = document.querySelector('input[placeholder="搜索全部字段"]')
    if (inp) {
      inp.focus()
      inp.value = 'TEST_B121_HIST'
      inp.dispatchEvent(new Event('input', { bubbles: true }))
    }
  })
  await sleep(4000)
  const multiRows = await page.evaluate(() => document.querySelectorAll('.t-table__body tr, tbody tr').length)
  let tipOk = false
  let tipText = ''
  if (multiRows >= 1) {
    // 勾选该单页文件的行（行文本显示发票号码 TEST-B121-H-001）
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.doc-table tbody tr, .t-table__body tr, tbody tr')].filter((r) => /TEST-B121-H-00/.test(r.innerText || ''))
      for (const r of rows) {
        const cb = r.querySelector('input[type="checkbox"]')
        if (cb) cb.click()
      }
    })
    await sleep(1200)
    // 点浮动栏「删除」（容器 .doc-batch-bar-fixed）
    await page.evaluate(() => {
      const bar = document.querySelector('.doc-batch-bar-fixed')
      const b = Array.from(bar?.querySelectorAll('button') || []).find((x) => (x.innerText || '').trim() === '删除')
      if (b) b.click()
    })
    await sleep(1500)
    const tip = await page.evaluate(() => {
      const el = document.querySelector('[data-del-cascade-tip]')
      const pop = [...document.querySelectorAll('.t-popconfirm')].filter((x) => x.getBoundingClientRect().width > 0).map((e) => (e.innerText || '').replace(/\n/g, '|')).join(' | ')
      return { has: !!el, text: el ? (el.innerText || '').trim() : '', pop: pop.slice(0, 160) }
    })
    tipOk = tip.has && /连同源文件一并删除/.test(tip.text)
    tipText = JSON.stringify(tip)
    // 关闭确认（取消）不删
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.t-popconfirm button, .del-pop-actions button')].find((x) => /^取消$/.test((x.innerText || '').trim()))
      if (b) b.click()
    })
    await sleep(600)
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => /清除|取消选择/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
      if (b) b.click()
    })
    await sleep(800)
  }
  ok(`${tag} 列表删除确认气泡含「将连同源文件一并删除」提醒`, tipOk, `rows=${multiRows} ${tipText}`)

  // ---- B5：历史记录删除确认文案（级联删除提示） ----
  // 历史页 hide-search（无关键词搜索框）；临时文件 created_at=now() 排最新 → 勾选第一行。
  await clickTopCard(page, '历史记录')
  await sleep(3500)
  let histOk = false
  let histText = ''
  const histRows = await page.evaluate(() => document.querySelectorAll('.doc-table tbody tr, .t-table__body tr, tbody tr').length)
  if (histRows >= 1) {
    await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.doc-table tbody tr, .t-table__body tr, tbody tr')].filter((r) => !/暂无数据/.test(r.innerText || ''))
      // 严格匹配临时文件：找不到就什么都不勾（绝不 fallback rows[0]，防误删用户数据）
      const target = rows.find((r) => /TEST_B121_HIST/.test(r.innerText || ''))
      const cb = target ? target.querySelector('input[type="checkbox"]') : null
      if (cb) cb.click()
    })
    await sleep(1200)
    await page.evaluate(() => {
      const b = document.querySelector('[data-hist-batch-delete]')
      if (b) b.click()
    })
    await sleep(1200)
    const pop = await page.evaluate(() => {
      const pops = [...document.querySelectorAll('.t-popconfirm__content, .t-popup__content')].filter((e) => e.getBoundingClientRect().width > 0)
      const txt = pops.map((e) => (e.innerText || '').trim()).join(' | ')
      return { txt }
    })
    histOk = /同时删除其解析关联的全部 1 条发票记录/.test(pop.txt)
    histText = pop.txt.slice(0, 120)
    // 取消（不删）
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.t-popconfirm button, .t-popup button')].find((x) => /^取消$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
      if (b) b.click()
    })
    await sleep(600)
  }
  ok(`${tag} 历史记录删除确认文案含「同时删除其解析关联的全部 N 条发票记录」`, histOk, `rows=${histRows} ${histText}`)

  await page.screenshot({ path: `${SHOTS}/117b121-${tag}-history.png` })
  ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
  ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))

  await browser.close()
}

// =========================================================================
// 阶段 C：历史记录真实级联删除（临时文件，验证后端删除 + 无孤儿）
// =========================================================================
async function phaseC() {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  await bootPage(page)
  await clickTopCard(page, '历史记录')
  await sleep(3500)
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.doc-table tbody tr, .t-table__body tr, tbody tr')].filter((r) => !/暂无数据/.test(r.innerText || ''))
    const target = rows.find((r) => /TEST_B121_HIST/.test(r.innerText || ''))
    const cb = target ? target.querySelector('input[type="checkbox"]') : null
    if (cb) cb.click()
  })
  await sleep(1000)
  await page.evaluate(() => {
    const bar = document.querySelector('.doc-batch-bar-fixed')
    const b = bar ? bar.querySelector('[data-hist-batch-delete]') : document.querySelector('[data-hist-batch-delete]')
    if (b) b.click()
  })
  await sleep(1500)
  // 点确认「删除」（CompactConfirm 的 popconfirm 确认按钮）
  await page.evaluate(() => {
    const pops = [...document.querySelectorAll('.t-popconfirm')].filter((x) => x.getBoundingClientRect().width > 0)
    const scope = pops.length ? pops[pops.length - 1] : document
    const b = [...scope.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === '删除')
    if (b) b.click()
  })
  for (let i = 0; i < 15; i++) {
    if (countKnowledge(IDS.hist) === 0) break
    await sleep(1000)
  }
  ok('C1 历史记录删除源文件：级联删除该文件及其全部发票记录（无孤儿）', countKnowledge(IDS.hist) === 0, `file=${countKnowledge(IDS.hist)}`)
  await browser.close()
}

// =========================================================================
// 主流程
// =========================================================================
try {
  setupTempData()
  await phaseA()
  await runUI(1920, 1080, '1920')
  await runUI(1280, 800, '1280')
  // 重置 hist 数据（runUI 只取消未删，仍在），跑阶段 C 真删
  await phaseC()
} finally {
  cleanupTempData()
}

const pass = results.filter((r) => r.pass).length
const fail = results.filter((r) => !r.pass)
console.log(`\n===== SUMMARY ${pass}/${results.length} passed =====`)
if (fail.length) {
  console.log('FAILED:')
  for (const f of fail) console.log(' -', f.name, '::', f.detail)
  process.exit(1)
}
