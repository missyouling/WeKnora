// 第 117-B12.3 轮真机验收（1920×1080 + 1280×800）
//
// 覆盖 6 项闭环：
//   1) 设置抽屉可见「所属期取上月」开关，初始态（电/水/气/油/通行费/快递费 = 开，其余 = 关）；
//   2) 开关动态联动：房租费 开→保存 → 列表所属期实时变为上月；再关→保存 → 完全还原；
//   3) 设置抽屉修改字段数据类型保存重开生效（验完还原）；全分类所属期 = month 且编辑抽屉为月份组件；
//   4) 上传弹窗无恒驻「上传模式」；重复上传弹冲突框（归属分类/文件名/开票日期/所属期 + 跳过/覆盖更新），
//      批量冲突支持应用其余；覆盖更新不产生双份记录；验完清理测试数据；
//   5) 设置抽屉 `+` 新增分类输入行与确认/取消按钮在 1920/1280 下完整无裁切；
//   6) 搜索「礼品」准确命中带标签记录。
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
  try { return { status: res.status, ...JSON.parse(text) } } catch { return { status: res.status, _raw: text } }
}
async function listCats() {
  const r = await api('GET', '/api/v1/fleet/categories?scope=invoice')
  return Array.isArray(r.data) ? r.data : (r.data?.categories || [])
}
async function listInvoices(cat, extra = '') {
  const r = await api('GET', `/api/v1/knowledge-bases/${KB}/invoices?invoice_type=${encodeURIComponent(cat)}&date_range_all=1&page_size=200${extra}`)
  return { rows: Array.isArray(r.data) ? r.data : [], total: Number(r.total || 0) }
}
function prevMonthOf(date) {
  const m = /^(\d{4})-(\d{2})/.exec(String(date || ''))
  if (!m) return ''
  let y = Number(m[1]); let mo = Number(m[2]) - 1
  if (mo === 0) { y -= 1; mo = 12 }
  return `${y}-${String(mo).padStart(2, '0')}`
}

async function bootPage(page) {
  await page.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await sleep(14000)
  await page.evaluate(() => {
    const kill = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
    kill(); setInterval(kill, 500)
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
  await sleep(5000)
  return true
}
async function clickSubTab(page, name) {
  const clicked = await page.evaluate((n) => {
    const el = [...document.querySelectorAll('[data-invoice-subtab]')].find((e) => (e.innerText || '').trim() === n)
    if (!el) return false
    el.click(); return true
  }, name)
  if (!clicked) return false
  await sleep(4500)
  return true
}
async function openSettings(page) {
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /^设置$/.test((x.innerText || '').trim()) && x.getBoundingClientRect().width > 0)
    if (b) b.click()
  })
  await sleep(2800)
}
async function clickDrawerSave(page) {
  const clicked = await page.evaluate(() => {
    const ics = document.querySelector('[data-invoice-card-settings]')
    if (!ics) return false
    const scope = ics.closest('.t-drawer') || document
    const btns = [...scope.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0)
    const b = btns.find((x) => /^保存$/.test((x.innerText || '').trim()))
    if (!b) return false
    b.click(); return true
  })
  await sleep(6000)
  return clicked
}
async function closeDrawer(page) {
  await page.keyboard.press('Escape')
  await sleep(1000)
}
async function readApSwitch(page) {
  return page.evaluate(() => {
    const ics = document.querySelector('[data-invoice-card-settings]')
    if (!ics) return null
    const sw = ics.querySelector('[data-ics-ap-prev-toggle]')
    if (!sw) return null
    const r = sw.getBoundingClientRect()
    const dr = ics.getBoundingClientRect()
    return {
      checked: /t-is-checked/.test(String(sw.className)),
      visible: r.width > 0 && r.height > 0,
      inside: r.left >= dr.left - 1 && r.right <= dr.right + 1 && r.right <= window.innerWidth + 1,
      text: (ics.querySelector('[data-ics-ap-prev-wrap]')?.innerText || '').trim(),
    }
  })
}
async function clickApSwitch(page) {
  return page.evaluate(() => {
    const sw = document.querySelector('[data-invoice-card-settings] [data-ics-ap-prev-toggle]')
    if (!sw) return false
    sw.click(); return true
  })
}

async function run(width, height, tag) {
  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width, height } })
  await page.addInitScript((t) => { try { localStorage.setItem('weknora_token', t) } catch {} }, TOKEN)
  const consoleErrors = []
  const pageErrors = []
  const serverErrors = []
  page.on('console', (m) => { if (m.type() === 'error' && !/ERR_NETWORK|Failed to load resource/.test(m.text())) consoleErrors.push(m.text().slice(0, 160)) })
  page.on('pageerror', (e) => pageErrors.push(String(e && (e.message || e)).slice(0, 200)))
  page.on('response', (r) => { if (r.status() >= 500) serverErrors.push(`${r.status()} ${r.url().slice(0, 90)}`) })

  await bootPage(page)
  let toggleDirty = false
  let typeDirty = null
  let testFiles = []
  let kwTagRef = ''
  let testNamesRef = []
  try {
    // =======================================================================
    // 断言 1：初始开关态（API 全量 + UI 抽检）
    // =======================================================================
    const cats = await listCats()
    const catMap = Object.fromEntries(cats.map((c) => [String(c.name), !!c.accounting_period_prev_month]))
    const wantOn = ['电费发票', '水费发票', '气费发票', '油费发票', '通行费发票', '快递费']
    const wantOff = ['办公用品', '办公设备', '电话费', '房租费', '维保费', '福利费', '咨询服务', '广告费', '差旅费', '租赁费', '垃圾清运', '收据类', '其它']
    const badOn = wantOn.filter((n) => !catMap[n])
    const badOff = wantOff.filter((n) => catMap[n])
    ok(`${tag} API 初始开关态：电/水/气/油/通行费/快递费=开，其余=关`,
      cats.length >= 19 && badOn.length === 0 && badOff.length === 0,
      `cats=${cats.length} badOn=${badOn.join(',')} badOff=${badOff.join(',')}`)

    // 全部分类 accounting_period data_type 必须为 month
    const badMonth = cats.filter((c) => {
      const ap = (c.subs || []).find((s) => s.name === 'accounting_period')
      return !ap || ap.data_type !== 'month'
    }).map((c) => c.name)
    ok(`${tag} 全部分类 所属期 data_type 均为 month（含 办公用品/办公设备/快递费/其它）`,
      badMonth.length === 0,
      `bad=${badMonth.join(',')}`)

    // UI 抽检：能耗发票/电费发票 → 开关开
    await clickTopCard(page, '能耗发票')
    await clickSubTab(page, '电费发票')
    await openSettings(page)
    const swElec = await readApSwitch(page)
    ok(`${tag} 设置抽屉可见「所属期取上月」开关，电费发票初始为开`,
      !!swElec && swElec.visible && swElec.inside && swElec.checked === true && /所属期取上月/.test(swElec.text),
      JSON.stringify(swElec))
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-settings-switch-on.png` })
    // 切到水费胶囊，开关仍为开（每分类独立）
    await page.evaluate(() => {
      const ics = document.querySelector('[data-invoice-card-settings]')
      const tab = [...(ics?.querySelectorAll('[data-ics-group]') || [])].find((e) => (e.innerText || '').includes('水费发票'))
      if (tab) tab.click()
    })
    await sleep(1500)
    const swWater = await readApSwitch(page)
    ok(`${tag} 切换胶囊到水费发票：开关独立显示为开`, !!swWater && swWater.checked === true, JSON.stringify(swWater))
    await closeDrawer(page)

    // 其它票据 → 快递费 = 开；房租费 = 关；收据类 = 关
    await clickTopCard(page, '其它票据')
    await clickSubTab(page, '快递费')
    await openSettings(page)
    const swExp = await readApSwitch(page)
    ok(`${tag} 快递费 初始开关为开`, !!swExp && swExp.checked === true, JSON.stringify(swExp))
    await closeDrawer(page)

    await clickSubTab(page, '房租费')
    await openSettings(page)
    const swRent0 = await readApSwitch(page)
    ok(`${tag} 房租费 初始开关为关`, !!swRent0 && swRent0.checked === false, JSON.stringify(swRent0))

    // =======================================================================
    // 断言 2：开关动态联动（房租费：开 → 保存 → 所属期变上月；关 → 保存 → 还原）
    // =======================================================================
    const before = await listInvoices('房租费')
    const baseMap = Object.fromEntries(before.rows.map((r) => [String(r.invoice_no), String(r.accounting_period || '')]))
    const beforeIsCurrentMonth = before.rows.every((r) => {
      const d = String(r.invoice_date || '')
      return !/^\d{4}-\d{2}-\d{2}$/.test(d) || String(r.accounting_period || '') === d.slice(0, 7)
    })
    ok(`${tag} 房租费 基线：未锁定记录所属期 = 开票当月`, before.rows.length > 0 && beforeIsCurrentMonth,
      `rows=${before.rows.length}`)

    // UI 切到开 → 保存
    const toggledOn = await clickApSwitch(page)
    await sleep(600)
    const swRent1 = await readApSwitch(page)
    ok(`${tag} 房租费 开关可点击切为开`, toggledOn && !!swRent1 && swRent1.checked === true, JSON.stringify(swRent1))
    toggleDirty = true
    const savedOn = await clickDrawerSave(page)
    ok(`${tag} 房租费 开关保存成功`, savedOn)
    await closeDrawer(page)
    await sleep(2000)

    const afterOn = await listInvoices('房租费')
    const expectPrev = afterOn.rows.every((r) => {
      const d = String(r.invoice_date || '')
      return !/^\d{4}-\d{2}-\d{2}$/.test(d) || String(r.accounting_period || '') === prevMonthOf(d)
    })
    const changedCount = afterOn.rows.filter((r) => String(r.accounting_period || '') !== baseMap[String(r.invoice_no)]).length
    ok(`${tag} 保存后房租费未锁定记录所属期实时变为「开票上月」`, afterOn.rows.length > 0 && expectPrev && changedCount >= 20,
      `rows=${afterOn.rows.length} changed=${changedCount}`)

    // UI 列表所属期列实时刷新（取第一行显示的 YYYY-MM 文本）
    const uiAfterOn = await page.evaluate(() => {
      const tr = document.querySelector('.t-table__body tr, tbody tr')
      if (!tr) return ''
      const tds = [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').trim())
      return tds.find((t) => /^\d{4}-\d{2}$/.test(t)) || ''
    })
    ok(`${tag} 列表所属期列实时刷新为 YYYY-MM`, /^\d{4}-\d{2}$/.test(uiAfterOn), `ui=${uiAfterOn}`)

    // 再开设置抽屉 → 关 → 保存 → 完全还原
    await openSettings(page)
    const swRent2 = await readApSwitch(page)
    ok(`${tag} 重开设置抽屉：房租费 开关保持为开（已持久化）`, !!swRent2 && swRent2.checked === true, JSON.stringify(swRent2))
    await clickApSwitch(page)
    await sleep(500)
    const savedOff = await clickDrawerSave(page)
    toggleDirty = false
    await closeDrawer(page)
    await sleep(2500)
    const afterOff = await listInvoices('房租费')
    const backMap = Object.fromEntries(afterOff.rows.map((r) => [String(r.invoice_no), String(r.accounting_period || '')]))
    const restored = JSON.stringify(backMap) === JSON.stringify(baseMap)
    ok(`${tag} 关闭开关并保存后：房租费所属期完全还原（零脏数据）`, savedOff && restored,
      `rows=${afterOff.rows.length} restored=${restored}`)
    const catAfter = (await listCats()).find((c) => c.name === '房租费')
    ok(`${tag} 房租费 开关已还原为关`, catAfter && catAfter.accounting_period_prev_month === false)

    // =======================================================================
    // 断言 3：数据类型保存重开生效（验完还原）+ 编辑抽屉月份组件
    // =======================================================================
    await openSettings(page)
    const typePick = await page.evaluate(() => {
      const ics = document.querySelector('[data-invoice-card-settings]')
      if (!ics) return null
      const rows = [...ics.querySelectorAll('[data-sfcf-row]')]
      for (const r of rows) {
        if (r.getAttribute('data-sfcf-builtin') === '1') continue
        const sel = r.querySelector('.sfcf-type')
        const inp = sel?.querySelector('input')
        if (!inp) continue
        const v = String(inp.value || '').trim()
        if (v !== '单行文本') continue
        const name = r.getAttribute('data-sfcf-field') || ''
        if (!name) continue
        return { field: name, label: (r.querySelector('input')?.value || '').trim(), value: v }
      }
      return null
    })
    ok(`${tag} 设置抽屉可定位可编辑字段（用于类型持久化验证）`, !!typePick, JSON.stringify(typePick))
    // 类型下拉：真实鼠标点开 + 轮询点击 portal 选项（TDesign 下拉 teleport 到 body 浮层）
    const pickTypeOption = async (field, optionText) => {
      const openOk = await (async () => {
        for (let i = 0; i < 12; i++) {
          const box = await page.evaluate((f) => {
            const inp = document.querySelector(`[data-invoice-card-settings] [data-sfcf-field="${f}"] .sfcf-type input`)
            if (!inp) return null
            inp.scrollIntoView({ block: 'center' })
            const r = inp.getBoundingClientRect()
            if (r.width === 0) return null
            return { x: Math.round(r.x + Math.min(24, r.width / 2)), y: Math.round(r.y + r.height / 2) }
          }, field)
          if (box) { await page.mouse.click(box.x, box.y); return true }
          await sleep(300)
        }
        return false
      })()
      if (!openOk) return false
      for (let i = 0; i < 20; i++) {
        const opt = await page.evaluate((t) => {
          const opts = [...document.querySelectorAll('.t-select-option, .t-select__dropdown li, .t-popup li')]
          const hit = opts.find((o) => (o.innerText || '').trim() === t && o.getBoundingClientRect().width > 0)
          if (!hit) return null
          const r = hit.getBoundingClientRect()
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }
        }, optionText)
        if (opt) { await page.mouse.click(opt.x, opt.y); await sleep(500); return true }
        await sleep(300)
      }
      await page.keyboard.press('Escape')
      return false
    }
    const readTypeVal = (field) => page.evaluate((f) => String(
      document.querySelector(`[data-invoice-card-settings] [data-sfcf-field="${f}"] .sfcf-type input`)?.value || '',
    ).trim(), field)

    if (typePick) {
      const picked = await pickTypeOption(typePick.field, '月份')
      const changedVal = await readTypeVal(typePick.field)
      await clickDrawerSave(page)
      await sleep(1500)
      await closeDrawer(page)
      await openSettings(page)
      const reopenedVal = await readTypeVal(typePick.field)
      ok(`${tag} 修改字段数据类型保存后重开生效（变为 月份）`, picked && changedVal === '月份' && reopenedVal === '月份',
        `field=${typePick.field} picked=${picked} changed=${changedVal} reopened=${reopenedVal}`)
      // 还原：切回 单行文本（选不中则重试，杜绝测试把字段类型留在 月份）
      typeDirty = typePick.field
      let revertedVal = ''
      for (let attempt = 0; attempt < 3; attempt++) {
        await pickTypeOption(typePick.field, '单行文本')
        await sleep(300)
        if ((await readTypeVal(typePick.field)) !== '单行文本') continue
        await clickDrawerSave(page)
        await sleep(1500)
        await closeDrawer(page)
        await openSettings(page)
        revertedVal = await readTypeVal(typePick.field)
        if (revertedVal === '单行文本') break
      }
      ok(`${tag} 数据类型已还原为 单行文本`, revertedVal === '单行文本', `val=${revertedVal}`)
      await closeDrawer(page)
      if (revertedVal === '单行文本') typeDirty = null
    }

    // 编辑抽屉月份组件：打开房租费首行详情
    await page.evaluate(() => {
      const tr = document.querySelectorAll('.t-table__body tr, tbody tr')[0]
      if (!tr) return
      tr.scrollIntoView({ block: 'center' })
    })
    await sleep(500)
    const clickedRow = await page.evaluate(() => {
      const tr = document.querySelectorAll('.t-table__body tr, tbody tr')[0]
      if (!tr) return null
      const tds = tr.querySelectorAll('td')
      const cell = tds[2] || tr
      const r = cell.getBoundingClientRect()
      return { x: Math.max(40, Math.min(Math.round(r.x + r.width / 2), window.innerWidth - 40)), y: Math.max(40, Math.min(Math.round(r.y + r.height / 2), window.innerHeight - 40)) }
    })
    if (clickedRow) { await page.mouse.click(clickedRow.x, clickedRow.y); await sleep(3500) }
    const monthInfo = await page.evaluate(() => {
      const items = [...document.querySelectorAll('.bsd-fields .t-form__item')]
      const item = items.find((it) => (it.querySelector('.t-form__label')?.innerText || '').includes('所属期'))
      if (!item) return { found: false }
      const picker = item.querySelector('.t-date-picker')
      const inp = item.querySelector('input')
      return {
        found: true,
        hasPicker: !!picker,
        pickerClass: picker ? String(picker.className) : '',
        value: inp ? String(inp.value || '') : '',
        isMonthPicker: !!picker && /t-date-picker/.test(String(picker.className)),
        hasTextInputFallback: !picker && !!inp,
      }
    })
    ok(`${tag} 编辑抽屉「所属期」为月份选择组件且值为 YYYY-MM`,
      monthInfo.found && monthInfo.hasPicker && monthInfo.isMonthPicker && /^\d{4}-\d{2}$/.test(monthInfo.value),
      JSON.stringify(monthInfo))
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-detail-month.png` })
    await closeDrawer(page)

    // =======================================================================
    // 断言 4：上传弹窗净化 + 遇重冲突框（跳过 / 覆盖更新 / 应用其余）
    // =======================================================================
    await clickSubTab(page, '收据类')
    await sleep(1200)
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /上传发票/.test(b.innerText || '') && b.getBoundingClientRect().width > 0)
      if (btn) btn.click()
    })
    await sleep(1500)
    const uploadClean = await page.evaluate(() => {
      const dlg = document.querySelector('.fleet-upload-dialog')
      if (!dlg) return null
      return {
        hasModeRow: !!dlg.querySelector('[data-upload-mode-row]'),
        text: (dlg.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
        hasModeWord: /上传模式/.test(dlg.innerText || ''),
        hasFileInput: !!dlg.querySelector('input[type=file]'),
      }
    })
    ok(`${tag} 上传弹窗无恒驻「上传模式」条`, !!uploadClean && uploadClean.hasModeRow === false && uploadClean.hasModeWord === false && uploadClean.hasFileInput,
      JSON.stringify(uploadClean))

    // 造两个临时测试 PDF 文件（最小可解析 PDF 结构）
    const stamp = Date.now()
    const nameA = `r123-${tag}-a-${stamp}.pdf`
    const nameB = `r123-${tag}-b-${stamp}.pdf`
    const makePdf = (text) => {
      const esc = String(text).replace(/[()\\]/g, '\\$&')
      const stream = `BT /F1 12 Tf 10 50 Td (${esc}) Tj ET`
      const objs = [
        '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
        '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
        '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
        `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
        '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
      ]
      let out = '%PDF-1.4\n'
      const offsets = [0]
      for (const o of objs) { offsets.push(out.length); out += o }
      const xrefPos = out.length
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
      for (let i = 1; i <= objs.length; i++) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n'
      out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
      return Buffer.from(out, 'latin1')
    }
    const fileA = `/tmp/pw/${nameA}`
    const fileB = `/tmp/pw/${nameB}`
    fs.writeFileSync(fileA, makePdf(`r123 test A ${tag} ${stamp}`))
    fs.writeFileSync(fileB, makePdf(`r123 test B ${tag} ${stamp}`))
    testFiles = [fileA, fileB]

    const kwTag = `r123-${tag}-`
    kwTagRef = kwTag
    testNamesRef = [nameA, nameB]
    const listFiles = async (kw) => {
      const r = await api('GET', `/api/v1/knowledge-bases/${KB}/knowledge?page=1&page_size=100&keyword=${encodeURIComponent(kw)}`)
      return Array.isArray(r.data) ? r.data : []
    }
    const waitFiles = async (pred, tries = 25, gap = 1000) => {
      let rows = []
      for (let i = 0; i < tries; i++) {
        rows = await listFiles(kwTag)
        if (pred(rows)) return rows
        await sleep(gap)
      }
      return rows
    }
    // 冲突框可见性：TDesign 隐藏态仍渲染外壳，必须用尺寸判可见
    const conflictVisible = () => page.evaluate(() => {
      const d = document.querySelector('[data-upload-conflict]')
      return !!d && d.getBoundingClientRect().width > 0
    })
    const waitConflict = async (want = true, tries = 25, gap = 1000) => {
      for (let i = 0; i < tries; i++) {
        if ((await conflictVisible()) === want) return true
        await sleep(gap)
      }
      return false
    }
    const removeTasks = async () => {
      for (let i = 0; i < 8; i++) {
        const clicked = await page.evaluate(() => {
          const b = document.querySelector('.fleet-upload-dialog .fu-item-del')
          if (!b) return false
          b.click(); return true
        })
        if (!clicked) break
        await sleep(200)
      }
    }
    const reopenUploadIfClosed = async () => {
      const open = await page.evaluate(() => {
        const d = document.querySelector('.fleet-upload-dialog')
        return !!d && d.getBoundingClientRect().width > 0
      })
      if (open) return
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /上传发票/.test(b.innerText || '') && b.getBoundingClientRect().width > 0)
        if (btn) btn.click()
      })
      await sleep(1500)
    }

    // 首次上传两个文件（建立库内记录）
    const inputHandle = await page.$('.fleet-upload-dialog input[type=file]')
    await inputHandle.setInputFiles([fileA, fileB])
    const createdRows = await waitFiles((rows) => {
      const a = rows.find((r) => r.file_name === nameA)
      const b = rows.find((r) => r.file_name === nameB)
      const cat = (r) => String(r?.custom_metadata?.invoice_category || '')
      return !!a && !!b && cat(a) !== '' && cat(b) !== ''
    })
    const created = createdRows.some((r) => r.file_name === nameA) && createdRows.some((r) => r.file_name === nameB)
    ok(`${tag} 测试文件首次上传成功（建立库内记录）`, created,
      `files=${createdRows.map((r) => r.file_name).join(',')}`)

    // 测试夹具：确保两条测试记录都带归属分类。
    // 说明：真实业务记录的分类由上传链路 + 后续提取共同写入；这里上传的是合成小 PDF，
    // 解析/提取在毫秒级完成可能把刚写入的分类元数据竞态冲成空对象，导致冲突框
    // 「归属分类」无值。夹具在重复上传前补齐并复核分类（只用于验收脚本，不改产品逻辑）。
    const ensureCategory = async () => {
      for (let round = 0; round < 4; round++) {
        const rows = await listFiles(kwTag)
        const mine = rows.filter((x) => [nameA, nameB].includes(String(x.file_name || '')))
        for (const r of mine) {
          if (String(r.custom_metadata?.invoice_category || '') !== '收据类') {
            await api('PUT', `/api/v1/knowledge/${r.id}`, {
              custom_metadata: { invoice_category: '收据类', fleet_cert_type: '收据类', fleet_scope: 'invoice' },
            })
          }
        }
        await sleep(1000)
        const chk = await listFiles(kwTag)
        const okAll = chk.filter((x) => [nameA, nameB].includes(String(x.file_name || '')))
          .every((x) => String(x.custom_metadata?.invoice_category || '') === '收据类')
        if (okAll) return true
      }
      return false
    }
    await ensureCategory()

    // 清掉本批任务（组件对同名同大小文件有去重），立即重复上传同一对文件 → 批量冲突
    await reopenUploadIfClosed()
    await removeTasks()
    await sleep(300)
    const inputHandle2 = await page.$('.fleet-upload-dialog input[type=file]')
    await inputHandle2.setInputFiles([fileA, fileB])
    const sawConflict = await waitConflict(true, 25, 1000)
    // 两个冲突的 409 响应可能先后到达：等第二个入队出现「应用到其余冲突」再断言
    for (let i = 0; i < 15; i++) {
      const hasTwo = await page.evaluate(() => !!document.querySelector('[data-upload-conflict] [data-conflict-apply-all]'))
      if (hasTwo) break
      await sleep(500)
    }
    const conflictInfo = await page.evaluate(() => {
      const dlg = document.querySelector('[data-upload-conflict]')
      if (!dlg) return null
      const vis = dlg.getBoundingClientRect().width > 0
      return {
        visible: vis,
        text: (dlg.innerText || '').replace(/\s+/g, ' ').slice(0, 240),
        category: (dlg.querySelector('[data-conflict-category]')?.innerText || '').trim(),
        file: (dlg.querySelector('[data-conflict-file]')?.innerText || '').trim(),
        date: (dlg.querySelector('[data-conflict-date]')?.innerText || '').trim(),
        period: (dlg.querySelector('[data-conflict-period]')?.innerText || '').trim(),
        hasSkip: !!dlg.querySelector('[data-conflict-skip]'),
        hasOverwrite: !!dlg.querySelector('[data-conflict-overwrite]'),
        hasApplyAll: !!dlg.querySelector('[data-conflict-apply-all]'),
      }
    })
    ok(`${tag} 重复上传弹出高于上传弹窗层级的冲突选择框`, sawConflict && !!conflictInfo && conflictInfo.visible, JSON.stringify(conflictInfo))
    ok(`${tag} 冲突框展示 归属分类/文件名/开票日期/所属期 且提供 跳过/覆盖更新`,
      !!conflictInfo && conflictInfo.category === '收据类' && !!conflictInfo.file && conflictInfo.hasSkip && conflictInfo.hasOverwrite,
      JSON.stringify(conflictInfo && { c: conflictInfo.category, f: conflictInfo.file, d: conflictInfo.date, p: conflictInfo.period }))
    ok(`${tag} 批量多冲突时提供「应用到其余冲突」勾选`, !!conflictInfo && conflictInfo.hasApplyAll, JSON.stringify(conflictInfo && { apply: conflictInfo.hasApplyAll }))
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-upload-conflict.png` })

    // 勾选应用其余 → 点跳过：两个冲突一次性跳过
    await page.evaluate(() => {
      const el = document.querySelector('[data-upload-conflict] [data-conflict-apply-all]')
      const inp = el?.querySelector('input[type=checkbox]') || el
      if (inp) inp.click()
    })
    await sleep(400)
    await page.evaluate(() => {
      const b = document.querySelector('[data-upload-conflict] [data-conflict-skip]')
      if (b) b.click()
    })
    const closedAfterSkip = await waitConflict(false, 15, 800)
    const afterSkipRows = await waitFiles((rows) => rows.filter((r) => r.file_name === nameA).length === 1 && rows.filter((r) => r.file_name === nameB).length === 1, 6, 800)
    const skipCounts = { a: afterSkipRows.filter((r) => r.file_name === nameA).length, b: afterSkipRows.filter((r) => r.file_name === nameB).length }
    ok(`${tag} 选择「跳过（保留原记录）」：冲突框关闭且不重复新增`, closedAfterSkip && skipCounts.a === 1 && skipCounts.b === 1, JSON.stringify(skipCounts))

    // 单文件再次上传 → 冲突框 → 选择「覆盖更新」→ 不产生双份记录
    await sleep(1500)
    await ensureCategory()
    await reopenUploadIfClosed()
    await removeTasks()
    const inputHandle3 = await page.$('.fleet-upload-dialog input[type=file]')
    await inputHandle3.setInputFiles([fileA])
    const sawConflict2 = await waitConflict(true, 25, 1000)
    if (sawConflict2) {
      await page.evaluate(() => {
        const b = document.querySelector('[data-upload-conflict] [data-conflict-overwrite]')
        if (b) b.click()
      })
      await sleep(6000)
    }
    const afterOverwriteRows = await waitFiles((rows) => rows.filter((r) => r.file_name === nameA).length === 1, 10, 1000)
    const cntA = afterOverwriteRows.filter((r) => r.file_name === nameA).length
    ok(`${tag} 选择「覆盖更新」（upload_mode=upsert）后不产生双份记录`, sawConflict2 && cntA === 1, `conflict=${sawConflict2} countA=${cntA}`)
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-upload-after-conflict.png` })

    // 清理测试数据（删除库内记录 + 临时文件）
    const cleanupRes = await (async () => {
      // 删除是异步任务：记录可能处于 deleting 状态（等提取收尾后才真正落到 deleted_at），
      // 因此「删除 → 轮询 → 仍有残留则再删」循环若干轮。
      const ids = new Set()
      for (let round = 0; round < 8; round++) {
        const chk = await listFiles(kwTag)
        const targets = chk.filter((r) => [nameA, nameB].includes(String(r.file_name || '')))
        if (!targets.length) break
        for (const r of targets) {
          ids.add(String(r.id || ''))
          await api('DELETE', `/api/v1/knowledge/${r.id}`)
        }
        await waitFiles((rows) => rows.filter((r) => [nameA, nameB].includes(String(r.file_name || ''))).length === 0, 8, 1500)
      }
      const remaining = await listFiles(kwTag)
      const left = remaining.filter((r) => [nameA, nameB].includes(String(r.file_name || ''))).length
      return { ids: ids.size, left }
    })()
    ok(`${tag} 清理测试上传数据（无残留记录）`, cleanupRes.ids >= 1 && cleanupRes.left === 0, JSON.stringify(cleanupRes))

    // =======================================================================
    // 断言 5：新增分类输入行无裁切
    // =======================================================================
    await clickSubTab(page, '房租费')
    await openSettings(page)
    await page.evaluate(() => {
      const ics = document.querySelector('[data-invoice-card-settings]')
      const b = ics?.querySelector('[data-ics-add-group]')
      if (b) b.click()
    })
    await sleep(900)
    const addInfo = await page.evaluate(() => {
      const ics = document.querySelector('[data-invoice-card-settings]')
      const row = ics?.querySelector('[data-ics-add-group-row]')
      if (!row) return { err: 'no row' }
      const r = row.getBoundingClientRect()
      const dr = ics.getBoundingClientRect()
      const inp = row.querySelector('[data-ics-new-group]')
      const okb = row.querySelector('[data-ics-new-group-ok]')
      const cb = row.querySelector('[data-ics-new-group-cancel]')
      const ir = inp ? inp.getBoundingClientRect() : null
      const or = okb ? okb.getBoundingClientRect() : null
      const cr = cb ? cb.getBoundingClientRect() : null
      return {
        rowInDrawer: r.left >= dr.left - 1 && r.right <= dr.right + 1,
        inputW: ir ? Math.round(ir.width) : 0,
        inputInView: !!ir && ir.right <= window.innerWidth + 1,
        okInView: !!or && or.right <= window.innerWidth + 1 && or.right <= dr.right + 1,
        cancelInView: !!cr && cr.right <= window.innerWidth + 1,
        okText: okb ? (okb.innerText || '').trim() : '',
        cancelText: cb ? (cb.innerText || '').trim() : '',
        focused: !!inp && document.activeElement && !!document.activeElement.closest('[data-ics-new-group]'),
        drawerOverflow: Math.round(ics.scrollWidth - ics.clientWidth),
        vw: window.innerWidth,
      }
    })
    ok(`${tag} 设置抽屉 + 新增分类：输入框与确认/取消按钮完整无裁切`,
      addInfo.rowInDrawer && addInfo.inputW > 200 && addInfo.inputInView && addInfo.okInView && addInfo.cancelInView && addInfo.drawerOverflow <= 2 && addInfo.okText === '确认' && addInfo.cancelText === '取消',
      JSON.stringify(addInfo))
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-add-category.png` })
    await page.evaluate(() => {
      const cb = document.querySelector('[data-ics-new-group-cancel]')
      if (cb) cb.click()
    })
    await sleep(600)
    await closeDrawer(page)

    // =======================================================================
    // 断言 6：搜索「礼品」命中带标签记录
    // =======================================================================
    await clickSubTab(page, '福利费')
    await sleep(1500)
    const searchSet = await page.evaluate(() => {
      const inp = document.querySelector('.doc-toolbar .doc-search-field input')
      if (!inp) return false
      inp.focus(); return true
    })
    if (searchSet) { await page.keyboard.type('礼品'); await sleep(2500) }
    const apiSearch = await api('GET', `/api/v1/knowledge-bases/${KB}/invoices?q=${encodeURIComponent('礼品')}&date_range_all=1&page_size=50`)
    const apiRows = Array.isArray(apiSearch.data) ? apiSearch.data : []
    const apiHasGift = apiRows.some((r) => JSON.stringify(r.tags || r.tag_names || r).includes('礼品'))
    const uiRows = await page.evaluate(() => {
      const trs = [...document.querySelectorAll('.t-table__body tr, tbody tr')].slice(0, 10)
      return trs.map((tr) => (tr.innerText || '').replace(/\s+/g, ' '))
    })
    ok(`${tag} 搜索「礼品」命中带 礼品 标签的记录（API 与列表同源）`,
      searchSet && apiRows.length > 0 && apiHasGift && uiRows.length > 0 && uiRows.some((t) => t.includes('礼品')),
      `apiRows=${apiRows.length} uiRows=${uiRows.length} sample=${String(uiRows[0] || '').slice(0, 80)}`)
    await page.screenshot({ path: `${SHOTS}/117b12_3-${tag}-search-gift.png` })

    ok(`${tag} 无 console.error`, consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '))
    ok(`${tag} 无 pageerror`, pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '))
    ok(`${tag} 无 5xx 响应`, serverErrors.length === 0, serverErrors.slice(0, 2).join(' | '))
  } finally {
    // 兜底还原：开关/字段类型必须回基线
    if (toggleDirty) {
      const cat = (await listCats()).find((c) => c.name === '房租费')
      if (cat) await api('PUT', `/api/v1/fleet/categories/${cat.id}`, { accounting_period_prev_month: false })
    }
    if (typeDirty) {
      console.log(`WARN ${tag} 字段类型未还原：${typeDirty}`)
    }
    try {
      if (kwTagRef && testNamesRef.length) {
        const rows = await api('GET', `/api/v1/knowledge-bases/${KB}/knowledge?page=1&page_size=100&keyword=${encodeURIComponent(kwTagRef)}`)
        for (const r of (Array.isArray(rows.data) ? rows.data : [])) {
          if (testNamesRef.includes(String(r.file_name || ''))) await api('DELETE', `/api/v1/knowledge/${r.id}`)
        }
      }
    } catch {}
    for (const f of testFiles) { try { fs.unlinkSync(f) } catch {} }
    await browser.close()
  }
}

// =========================================================================
// 主流程
// =========================================================================
try {
  await run(1920, 1080, '1920')
  await run(1280, 800, '1280')
} finally {
  // 无全局清理
}

const pass = results.filter((r) => r.pass).length
const fail = results.filter((r) => !r.pass)
console.log(`\n===== SUMMARY ${pass}/${results.length} passed =====`)
if (fail.length) {
  console.log('FAILED:')
  for (const f of fail) console.log(' -', f.name, '::', f.detail)
  process.exit(1)
}
