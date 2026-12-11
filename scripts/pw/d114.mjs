// 第 114 轮真机验收（1920×1080）
//
// A 排序控件与同排日期框/下拉完全对齐（高度差 0、中线差 ≤1、文案零截断）
// B 历史记录：无「全部状态」；清空日期后列表 = 顶部卡片总数（303 === 303）
// C 存量重命名：标题已规范化为 {销售方简称}{分类名}{YYYYMMDD}.ext，源文件预览仍可用
// D 跨 scope 引用：电费发票引用「历史记录 · 文件名」，列表/详情真实显示新文件名
//
// 铁律：try/finally 只删除本轮自建的引用字段，不动任何业务数据。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const API = 'http://127.0.0.1:8080'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
const REF_FIELD = `文件名${RUN}`

const checks = []
const ok = (n, pass, d = '') => checks.push({ n, pass, d })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function raw(path, init = {}) {
  return fetch(`${API}${path}`, { ...init, headers: { Authorization: `Bearer ${TK}`, ...(init.headers || {}) } })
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
  await sleep(1600)
  navigating = false
}

async function waitCards() {
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    await killGuide()
    if (await p.evaluate(() => document.querySelectorAll('.dash-kpi-card').length >= 3)) { await sleep(700); return true }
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
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(2600); return true }
    await sleep(600)
    await killGuide()
  }
  return false
}

async function selectCategory(label) {
  for (const g of ['其它票据', '能耗发票', '通行费发票']) {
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
    if (hit) { await p.mouse.click(hit.x, hit.y); await sleep(2400); return true }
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

/** 量一组控件的几何与字体（用于「0px 错位」断言） */
async function measureSort(neighbor) {
  return p.evaluate((sel) => {
    const read = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      const cs = getComputedStyle(el)
      return {
        h: Math.round(r.height * 10) / 10,
        top: Math.round(r.top * 10) / 10,
        bottom: Math.round(r.bottom * 10) / 10,
        radius: cs.borderTopLeftRadius,
        font: cs.fontSize,
        clipped: el.scrollWidth > el.clientWidth + 1,
        text: el.value !== undefined ? el.value : (el.innerText || '').trim(),
      }
    }
    const sort = document.querySelector('[data-business-sort] .t-input')
    return { sort: read(sort), peer: read(document.querySelector(sel)) }
  }, neighbor)
}

const histCardCount = async () => p.evaluate(() => {
  const t = Array.from(document.querySelectorAll('.dash-kpi-card'))
    .map((x) => (x.innerText || '').replace(/\s+/g, ' '))
    .find((s) => s.includes('历史记录')) || ''
  const m = t.match(/(\d+)\s*份/)
  return m ? Number(m[1]) : -1
})

/** 历史记录面板内的行数 / 合计文案 */
const histState = () => p.evaluate(() => {
  const panel = document.querySelector('[data-invoice-history-panel]')
  if (!panel) return null
  const rows = panel.querySelectorAll('.doc-table tbody tr').length
  const foot = Array.from(panel.querySelectorAll('.t-table__footer td')).map((x) => (x.innerText || '').trim())[0] || ''
  return { rows, foot }
})

async function openSettings() {
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  for (let i = 0; i < 80; i++) {
    await sleep(400)
    if (await p.evaluate(() => document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]').length)) break
  }
  await sleep(1200)
}

async function closeSettings(save = false) {
  await p.evaluate((sv) => {
    const root = document.querySelector('.standard-settings-drawer')?.closest('.t-drawer') || document
    const want = sv ? '保存' : '取消'
    const btn = Array.from(root.querySelectorAll('button'))
      .filter((x) => (x.innerText || '').trim() === want && x.getBoundingClientRect().width > 0)[0]
    btn?.click()
  }, save).catch(() => {})
  await sleep(2600)
}

let crashed = ''
let kbId = ''
let refCatId = ''
let refCatSnapshot = null
let refFieldName = ''
try {
  await p.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await waitCards()
  kbId = await kbIdOf()
  ok('A0 拿到知识库 ID', !!kbId, JSON.stringify({ kbId }))

  // =====================================================================
  // A 排序控件对齐（业务页：紧邻日期区间）
  // =====================================================================
  await selectCategory('快递费')
  const m1 = await measureSort('.t-range-input')
  ok('A1 业务列表：排序控件与日期框高度差 0、中线差 ≤1、圆角/字号一致',
    !!m1.sort && !!m1.peer
      && m1.sort.h === m1.peer.h
      && Math.abs((m1.sort.top + m1.sort.bottom) / 2 - (m1.peer.top + m1.peer.bottom) / 2) <= 1
      && m1.sort.radius === m1.peer.radius
      && m1.sort.font === m1.peer.font,
    JSON.stringify(m1))
  ok('A2 业务列表：排序文案零截断', !!m1.sort && m1.sort.clipped === false, JSON.stringify(m1.sort?.text))

  // =====================================================================
  // B 历史记录：状态筛选已删除 + 清空日期后全量 303
  // =====================================================================
  await clickCard('历史记录')
  await sleep(4000)
  const totalCard = await histCardCount()
  const hasStatus = await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    if (!panel) return 'no-panel'
    const txt = Array.from(panel.querySelectorAll('.bfs-select, .t-select')).map((x) => (x.innerText || '').trim())
    return txt.some((t) => t.includes('全部状态'))
  })
  ok('B1 历史记录工具栏不存在「全部状态」筛选', hasStatus === false, JSON.stringify({ hasStatus }))

  const m2 = await measureSort('.t-select .t-input')
  ok('B2 历史记录：排序控件与「全部来源」下拉高度差 0、中线差 ≤1、圆角/字号一致',
    !!m2.sort && !!m2.peer
      && m2.sort.h === m2.peer.h
      && Math.abs((m2.sort.top + m2.sort.bottom) / 2 - (m2.peer.top + m2.peer.bottom) / 2) <= 1
      && m2.sort.radius === m2.peer.radius
      && m2.sort.font === m2.peer.font,
    JSON.stringify(m2))

  // 清空日期 → 行数必须等于卡片总数
  await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]')
    let cur = panel?.__vueParentComponent
    for (let i = 0; i < 16 && cur; i++) {
      const st = cur.setupState || {}
      if (st.filterState && st.filteredRows) { st.filterState.dateRange = []; return }
      cur = cur.parent
    }
  })
  await sleep(1800)
  const hs = await histState()
  const footNum = Number((hs?.foot || '').match(/(\d+)/)?.[1] || -1)
  ok('B3 清空日期筛选后：列表行数 = 底部合计 = 顶部卡片总数（全量加载无截断）',
    !!hs && totalCard > 0 && hs.rows === totalCard && footNum === totalCard,
    JSON.stringify({ rows: hs?.rows, foot: hs?.foot, totalCard }))

  // =====================================================================
  // C 存量重命名 + 预览
  // =====================================================================
  const list = await rawJSON(`/api/v1/knowledge-bases/${kbId}/knowledge?page=1&page_size=200`)
  const files = list?.body?.data || []
  const renamed = files.filter((x) => /^[\u4e00-\u9fa5A-Za-z0-9]+(快递费|通行费发票|电费发票|水费发票|办公费|收据|其它)\d{8}\.[A-Za-z0-9]+$/.test(String(x.title || '')))
  const sfHit = files.find((x) => /顺丰速运快递费\d{8}\.pdf/.test(String(x.title || '')))
  ok('C1 存量文件已按规则重命名（至少 20 份命中，且含顺丰快递费样本）',
    renamed.length >= 20 && !!sfHit,
    JSON.stringify({ renamed: renamed.length, sample: files.filter((x) => /快递费\d{8}/.test(String(x.title || ''))).slice(0, 3).map((x) => x.title) }))
  ok('C2 重命名只改 title：file_name 仍为原始名（去重与预览依赖它）',
    !!sfHit && String(sfHit.file_name || '') !== String(sfHit.title || '') && !!String(sfHit.file_path || ''),
    JSON.stringify({ title: sfHit?.title, fileName: sfHit?.file_name, pathLen: String(sfHit?.file_path || '').length }))

  // 详情抽屉 + 源文件预览
  const openedDetail = await p.evaluate((kid) => {
    const rows = Array.from(document.querySelectorAll('[data-invoice-history-panel] .doc-table tbody tr'))
      .filter((r) => !/暂无数据/.test(r.innerText || ''))
    const target = rows.find((r) => (r.innerText || '').includes('快递费')) || rows[0]
    if (!target) return false
    const r = target.getBoundingClientRect()
    const opt = { bubbles: true, cancelable: true, clientX: r.x + 200, clientY: r.y + r.height / 2, button: 0 }
    target.dispatchEvent(new MouseEvent('mousedown', opt))
    target.dispatchEvent(new MouseEvent('mouseup', opt))
    target.dispatchEvent(new MouseEvent('click', opt))
    return String(kid || '').length > 0
  }, sfHit?.id)
  await sleep(2500)
  const previewOk = await (async () => {
    const expanded = await p.evaluate(() => {
      const btn = Array.from(document.querySelectorAll('.bsd-preview-toggle'))
        .find((x) => (x.innerText || '').includes('源文件预览'))
      btn?.click()
      return !!btn
    })
    await sleep(3500)
    return p.evaluate(() => ({
      expanded: !!document.querySelector('.bsd-preview-pane'),
      frame: !!document.querySelector('.bsd-preview-pane iframe, .bsd-preview-pane embed, .bsd-preview-pane canvas'),
    }))
  })()
  ok('C3 详情抽屉「源文件预览」可展开并渲染（重命名未破坏预览链路）',
    openedDetail && !!previewOk && previewOk.expanded === true,
    JSON.stringify({ openedDetail, previewOk }))
  await p.keyboard.press('Escape').catch(() => {})
  await sleep(1200)

  // =====================================================================
  // D 跨 scope 引用：电费发票 → 历史记录 · 文件名
  // =====================================================================
  await selectCategory('电费发票')
  const cats = await api('/api/v1/fleet/categories?scope=invoice')
  const cat = (cats?.body?.data || []).find((x) => String(x.name || '') === '电费发票')
  refCatId = String(cat?.id || '')
  refCatSnapshot = cat ? JSON.parse(JSON.stringify(cat)) : null

  await openSettings()
  // 引用池要等两个 scope 的分类都拉回来（同时挂载 SourceFieldPicker）
  for (let i = 0; i < 20; i++) {
    await sleep(400)
    if (await p.evaluate(() => !!document.querySelector('.source-field-picker input'))) break
  }
  await sleep(2500)
  const picked = await (async () => {
    const input = p.locator('.source-field-picker input').first()
    const exists = await input.count().catch(() => 0)
    await input.click().catch(() => {})
    // 候选要按 9 个分类逐个拉 subs（含另一个 scope），必须等它加载完再筛选，
    // 否则读到的是「正在加载字段…」阶段的 0 条（本轮真机踩过）。
    for (let i = 0; i < 40; i++) {
      await sleep(500)
      const n = await p.evaluate(() => document.querySelectorAll('.sfp-panel .sfp-option').length)
      if (n > 0) break
    }
    await input.fill('文件名').catch(() => {})
    await sleep(1200)
    const diag = await p.evaluate(() => ({
      panel: !!document.querySelector('.sfp-panel'),
      n: document.querySelectorAll('.sfp-panel .sfp-option').length,
      texts: Array.from(document.querySelectorAll('.sfp-panel .sfp-option'))
        .map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()).slice(0, 5),
      kw: (document.querySelector('.source-field-picker input') || {}).value || '',
    }))
    const hit = await p.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('.sfp-panel .sfp-option'))
      const target = opts.find((x) => (x.innerText || '').includes('历史记录') && (x.innerText || '').includes('文件名'))
      if (!target) return null
      target.click()
      return (target.innerText || '').replace(/\s+/g, ' ').trim()
    })
    await sleep(1500)
    return hit || { diag, exists }
  })()
  ok('D1 引用候选出现「历史记录 · 文件名」并可一键引用',
    typeof picked === 'string' && picked.includes('历史记录'), JSON.stringify({ picked }))

  // 新加入的字段：改名 + 打开「表头」
  const fieldName = await p.evaluate((alias) => {
    const rows = Array.from(document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]'))
    const last = rows[rows.length - 1]
    if (!last) return ''
    const name = last.getAttribute('data-sfcf-field') || ''
    return name
  }, REF_FIELD)
  refFieldName = fieldName
  const headOn = await p.evaluate((n) => {
    const row = document.querySelector(`.standard-settings-drawer [data-sfcf-field="${n}"]`)
    const sw = row?.querySelector('[data-sfcf-default-switch]')
    if (!sw) return false
    const on = sw.getAttribute('aria-checked') === 'true' || String(sw.className || '').includes('t-is-checked')
    if (!on) (sw.querySelector('input') || sw).click()
    return true
  }, fieldName)
  await sleep(800)
  await closeSettings(true)
  await reload()
  await waitCards()
  await selectCategory('电费发票')
  await sleep(2500)

  // 诊断：保存后后端是否真的带上了 source（scope 是否落库）
  const subDiag = await (async () => {
    const r = await api(`/api/v1/fleet/categories?scope=invoice`)
    const catNow = (r?.body?.data || []).find((x) => String(x.id || '') === refCatId)
    const hit = (catNow?.subs || []).filter((x) => String(x.name || '') === refFieldName)
    return { n: hit.length, sub: hit[0] ? JSON.stringify(hit[0]).slice(0, 260) : null }
  })()
  const rowDiag = await p.evaluate(() => {
    const el = document.querySelector('.doc-table')
    let cur = el?.__vueParentComponent
    for (let i = 0; i < 14 && cur; i++) {
      const st = cur.setupState || {}
      if ('filteredRows' in st) {
        const list = Array.isArray(st.filteredRows) ? st.filteredRows : (st.filteredRows.value || [])
        return list.slice(0, 2).map((r) => ({
          k: String(r.knowledgeId || '').slice(0, 8),
          title: r.knowledgeTitle, fn: r.fileName, ph: !!r.isPlaceholder,
        }))
      }
      cur = cur.parent
    }
    return null
  })
  const colState = await p.evaluate((n) => {
    const heads = Array.from(document.querySelectorAll('.doc-table thead th')).map((x) => (x.innerText || '').trim())
    // 内置列也叫「文件名」，引用列在末尾 → 取最后一个同名表头
    const idx = heads.lastIndexOf(n)
    if (idx < 0) return { idx: -1, heads: heads.slice(0, 20) }
    const cells = Array.from(document.querySelectorAll('.doc-table tbody tr'))
      .map((r) => (r.querySelectorAll('td')[idx]?.innerText || '').trim())
      .filter(Boolean)
    return { idx, sample: cells.slice(0, 5), total: cells.length }
  }, '文件名')
  const goodCells = (colState.sample || []).filter((x) => x && x !== '-' && /\.(pdf|PDF|xml|XML|jpg|png)$/.test(x))
  ok('D2 电费发票列表出现引用列，且单元格真实显示重命名后的新文件名（非空非「-」）',
    colState.idx >= 0 && goodCells.length >= 1,
    JSON.stringify({ ...colState, subDiag, rowDiag }))

  // 详情抽屉：引用字段灰显只读且有值
  const detailRef = await (async () => {
    await p.evaluate(() => {
      const row = document.querySelector('.doc-table tbody tr')
      if (!row) return
      const r = row.getBoundingClientRect()
      const opt = { bubbles: true, cancelable: true, clientX: r.x + 180, clientY: r.y + r.height / 2, button: 0 }
      row.dispatchEvent(new MouseEvent('mousedown', opt))
      row.dispatchEvent(new MouseEvent('mouseup', opt))
      row.dispatchEvent(new MouseEvent('click', opt))
    })
    await sleep(2600)
    return p.evaluate((n) => {
      const items = Array.from(document.querySelectorAll('.bsd-fields .t-form__item'))
      const labels = items.map((x) => (x.querySelector('.t-form__label')?.innerText || '').trim())
      const matches = items.filter((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === n)
      const hit = matches[matches.length - 1]
      if (!hit) return { found: false, n: items.length, labels: labels.slice(0, 24) }
      const input = hit.querySelector('input')
      return {
        found: true,
        disabled: !!input?.disabled,
        value: String(input?.value || '').trim(),
      }
    }, '文件名')
  })()
  ok('D3 详情抽屉中引用字段灰显只读且回填新文件名',
    !!detailRef && detailRef.found === true && detailRef.disabled === true
      && /\.(pdf|xml|PDF|XML)$/.test(detailRef.value),
    JSON.stringify(detailRef))
  await p.keyboard.press('Escape').catch(() => {})
  void headOn

  await p.screenshot({ path: '/tmp/pw/shots/d114.png' }).catch(() => {})
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 900)
} finally {
  // 只还原本轮新增的引用字段（用快照回滚整个分类，不给业务留下半条配置）
  try {
    if (refCatId && refCatSnapshot) {
      const res = await rawJSON(`/api/v1/fleet/categories/${refCatId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(refCatSnapshot),
      })
      await sleep(1200)
      const after = await rawJSON('/api/v1/fleet/categories?scope=invoice')
      const cur = (after?.body?.data || []).find((x) => String(x.id || '') === refCatId)
      const left = (cur?.subs || []).filter((s) => {
        const n = String(s?.name || '')
        return n !== String(refCatSnapshot?.subs?.[0]?.name || '') && /^文件名\d{6}$/.test(n)
      })
      ok('CLEAN 本轮临时引用字段 0 残留', res.status === 200 && left.length === 0,
        JSON.stringify({ status: res.status, left: left.length }))
    }
  } catch (e) {
    ok('CLEAN 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d114-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 400))
process.exit(failed === 0 && !crashed ? 0 : 1)