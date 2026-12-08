// 第 101 轮真机验收（1920×1080）：P0 通行费恢复 / 滚动最近一个月 / 加载态 /
// 卡片滚轮 / 3 秒悬停添加卡 / 设置抽屉两层与列隐藏 / 高级模式无闪烁与拦截 /
// 历史记录列宽实时预览 / 详情抽屉无废弃必填红条。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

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
      return d ? { open: true, title: (d.querySelector('.setting-drawer__title')?.innerText || '').trim() } : { open: false }
    })
    if (st.open && (!expectTitle || st.title === expectTitle)) return st
    await sleep(700)
  }
  return { open: false }
}

// ===========================================================================
// 断言 1：通行费恢复正常 + 日期默认滚动最近一个月
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
{
  const cards = await p.evaluate(() => Array.from(document.querySelectorAll('.dash-kpi-card'))
    .map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()))
  const toll = cards.find((t) => t.startsWith('通行费发票')) || ''
  const misc = cards.find((t) => t.startsWith('其它票据')) || ''
  const tollN = Number((toll.match(/(\d+)\s*张/) || [])[1] || 0)
  ok('X1-1 通行费发票卡片计数 > 0（P0 已恢复）', tollN > 0, JSON.stringify({ toll, tollN }))
  ok('X1-2 其它票据回归正常规模（不再 1700+）',
    Number((misc.match(/(\d+)\s*张/) || [])[1] || 0) < 1000, JSON.stringify({ misc }))

  // 日期默认值 = today-1month ~ today
  const dates = await p.evaluate(() => {
    const box = document.querySelector('.bfs-date-range')
    const ins = Array.from(box?.querySelectorAll('input') || [])
    return {
      vals: ins.map((i) => i.value),
      w: box ? Math.round(box.getBoundingClientRect().width) : 0,
      clipped: ins.some((i) => i.scrollWidth > i.clientWidth + 1),
    }
  })
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate()
  const fromY = m === 0 ? y - 1 : y
  const fromM = m === 0 ? 11 : m - 1
  const daysInFrom = new Date(fromY, fromM + 1, 0).getDate()
  const wantFrom = `${fromY}-${pad(fromM + 1)}-${pad(Math.min(d, daysInFrom))}`
  const wantTo = `${y}-${pad(m + 1)}-${pad(d)}`
  ok('X1-3 日期默认 = 滚动最近一个月（today-1月 ~ today）',
    dates.vals[0] === wantFrom && dates.vals[1] === wantTo,
    JSON.stringify({ got: dates.vals, want: [wantFrom, wantTo] }))
  ok('X1-4 日期区间框完整无截断', !dates.clipped && dates.w > 0, JSON.stringify(dates))
  await p.screenshot({ path: `${SHOTS}/d101-a-default.png` })
}

// ===========================================================================
// 断言 2：加载态骨架 + 卡片滚轮 + 3 秒悬停渐显添加卡
// ===========================================================================
{
  // 2a：加载骨架与真实卡片同尺寸。
  // 数据存在本地缓存时页面几乎瞬时到位，骨架一闪而过抓不到；
  // 这里对知识库接口注入 2.5s 延迟，并在**不等 ready** 的情况下轮询采样骨架。
  // 在页面 JS 层 hook fetch 制造首屏延迟（比 CDP latency 更可靠：
  // HTTP 连接复用后 CDP latency 对后续请求可能不再生效，骨架抓不到）。
  await p.addInitScript(() => {
    const orig = window.fetch
    window.fetch = async (...args) => {
      const url = String((args[0] && args[0].url) || args[0] || '')
      if (/\/api\/v1\/(knowledge-bases|fleet)/.test(url)) {
        await new Promise((r) => setTimeout(r, 2500))
      }
      return orig.apply(window, args)
    }
  })
  navigating = true
  await p.goto(`${APP}/platform/daily-affairs/invoices`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  // 精确等待骨架节点出现（限速 2s 下它必然存在一段可见时间）
  const skelAppeared = await p.waitForSelector('.dash-kpi-skeleton__card', { timeout: 25000 })
    .then(() => true).catch(() => false)
  let skel = { ok: false, appeared: skelAppeared }
  if (skelAppeared) {
    skel = await p.evaluate(() => {
      const s = document.querySelector('.dash-kpi-skeleton__card')
      const cs = getComputedStyle(s)
      const sr = s.getBoundingClientRect()
      return {
        ok: true, appeared: true,
        w: Math.round(sr.width), h: Math.round(sr.height),
        bg: cs.backgroundColor, opacity: Number(cs.opacity), anim: cs.animationName,
      }
    })
  }
  navigating = false
  ok('X2-1 加载骨架 220×96（与真实卡同尺寸）、半透明呼吸、非纯灰砖块',
    skel.ok === true && skel.w === 220 && skel.h === 96 && skel.opacity < 1
      && skel.anim !== 'none' && !/rgb\(\d+, \d+, \d+\)/.test(skel.bg || '') === false,
    JSON.stringify(skel))
  // 等页面真正就绪，后续断言才有卡片可点
  for (let i = 0; i < 60; i++) {
    await sleep(1000)
    await killGuide()
    if (await invoiceReady().catch(() => false)) break
  }
  await sleep(1200)
  await killGuide()

  // 2b：第 102 轮契约反转 —— 添加卡是历史记录右侧 36×96 触发条（常驻可发现），
  // 不再是「默认完全隐藏、悬停 3 秒才冒出」。
  const before = await p.evaluate(() => {
    const el = document.querySelector('[data-card-add-slot]')
    if (!el) return { exists: false }
    const r = el.getBoundingClientRect()
    return {
      exists: true, w: Math.round(r.width), h: Math.round(r.height),
      expanded: el.getAttribute('data-card-add-expanded'),
    }
  })
  ok('X2-2 添加卡默认是 36×96 窄触发条（不占业务卡位置）',
    before.exists && before.w === 36 && before.h === 96 && before.expanded === '0',
    JSON.stringify(before))

  // 2c：轻移 200ms 后展开
  await p.evaluate(() => {
    document.querySelector('[data-card-add-slot]')
      ?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
  })
  await sleep(900)
  const after = await p.evaluate(() => {
    const el = document.querySelector('[data-card-add-slot]')
    if (!el) return { exists: false }
    const r = el.getBoundingClientRect()
    return {
      exists: true, w: Math.round(r.width), h: Math.round(r.height),
      expanded: el.getAttribute('data-card-add-expanded'),
      text: (el.innerText || '').replace(/\s+/g, ' ').trim(),
    }
  })
  ok('X2-3 轻移后展开为 220×96「添加卡片」',
    after.exists && after.w === 220 && after.h === 96 && after.expanded === '1'
      && after.text.includes('添加卡片'), JSON.stringify(after))

  // 2d：添加卡在历史记录**右侧**（历史记录恒为最后一张业务卡）
  const order = await p.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('.dash-kpi-card'))
    const add = document.querySelector('[data-card-add-slot]')
    if (!add || !cards.length) return { ok: false }
    const addRect = add.getBoundingClientRect()
    const hist = cards.find((x) => (x.getAttribute('data-kpi-key') || '') === 'history')
    const histRect = hist?.getBoundingClientRect()
    return {
      ok: !!histRect,
      addLeft: Math.round(addRect.left),
      histLeft: histRect ? Math.round(histRect.left) : -1,
      histRight: histRect ? Math.round(histRect.right) : -1,
    }
  })
  ok('X2-4 添加卡在历史记录右侧（历史记录仍为最后一张业务卡）',
    order.ok && order.addLeft >= order.histRight, JSON.stringify(order))
  await p.screenshot({ path: `${SHOTS}/d101-b-addcard.png` })

  // 2e：卡片栏滚轮横向平移
  const wheelResult = await p.evaluate(async () => {
    const el = document.querySelector('.dash-kpi-group')
    if (!el) return { ok: false, why: 'no-group' }
    const overflow = el.scrollWidth > el.clientWidth + 1
    el.scrollLeft = 0
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 200, bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 300))
    return { ok: true, overflow, left: el.scrollLeft, sw: el.scrollWidth, cw: el.clientWidth }
  })
  // 不溢出的数据规模下，滚轮不该拦截页面滚动（left 保持 0 也算正确行为）
  ok('X2-5 卡片栏滚轮行为正确（溢出时平移 / 未溢出不拦截）',
    wheelResult.ok && (wheelResult.overflow ? wheelResult.left > 0 : wheelResult.left === 0),
    JSON.stringify(wheelResult))
}

// ===========================================================================
// 断言 3：设置抽屉顺序 / 胶囊单行滚轮 / 表头更名 / 规则列隐藏 / items 表头开关
// ===========================================================================
{
  await clickCard('能耗发票')
  await sleep(1500)
  const st = await openSettings('能耗发票设置')
  ok('X3-1 能耗发票设置抽屉可打开', st.open, JSON.stringify(st))

  const layout = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    if (!d) return { ok: false }
    const group = d.querySelector('[data-ics-groupbar]')?.getBoundingClientRect()
    const mode = d.querySelector('[data-ics-modebar]')?.getBoundingClientRect()
    const g = d.querySelector('[data-ics-groups]')
    const heads = Array.from(d.querySelectorAll('.sfcf-head span')).map((x) => (x.innerText || '').trim())
    return {
      ok: true,
      groupTop: group ? Math.round(group.top) : -1,
      modeTop: mode ? Math.round(mode.top) : -1,
      wrap: g ? getComputedStyle(g).flexWrap : '',
      overflowX: g ? g.scrollWidth > g.clientWidth + 1 : false,
      scrollbarHidden: g ? getComputedStyle(g).scrollbarWidth === 'none' : false,
      heads,
    }
  })
  ok('X3-2 胶囊栏位于开关栏上方（两层对调）',
    layout.ok && layout.groupTop >= 0 && layout.groupTop < layout.modeTop, JSON.stringify(layout))
  ok('X3-3 胶囊栏单行展示（nowrap）且隐藏原生滚动条',
    layout.wrap === 'nowrap' && layout.scrollbarHidden, JSON.stringify({ wrap: layout.wrap, sb: layout.scrollbarHidden }))
  ok('X3-4 表头文案为「表头 / 字段」（已去掉「默认」「启用」）',
    layout.heads.includes('表头') && layout.heads.includes('字段')
      && !layout.heads.some((h) => h.includes('默认表头') || h === '启用字段'),
    JSON.stringify(layout.heads))

  // 开启提取规则 → 三列隐藏 + 列头为「正则表达式」+ 输入框变宽
  const beforeRule = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const input = d?.querySelector('[data-sfcf-rule] input, .sfcf-rule input')
    return { ruleW: input ? Math.round(input.getBoundingClientRect().width) : 0 }
  })
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-extract-toggle]')?.click()
  })
  await sleep(1500)
  const ruleState = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const heads = Array.from(d?.querySelectorAll('.sfcf-head span') || []).map((x) => (x.innerText || '').trim())
    const input = d?.querySelector('[data-sfcf-rule] input, .sfcf-rule input')
    return {
      heads,
      hasWidthCol: heads.some((h) => h.includes('列宽')),
      hasRule: heads.includes('正则表达式'),
      ruleW: input ? Math.round(input.getBoundingClientRect().width) : 0,
    }
  })
  ok('X3-5 开启提取规则后隐藏 列宽/表头/字段 三列',
    ruleState.hasRule && !ruleState.hasWidthCol
      && !ruleState.heads.includes('表头') && !ruleState.heads.includes('字段'),
    JSON.stringify(ruleState.heads))
  ok('X3-6 正则输入框显著拓宽（拿到省出的三列空间）',
    ruleState.ruleW > beforeRule.ruleW, JSON.stringify({ before: beforeRule.ruleW, after: ruleState.ruleW }))
  await p.screenshot({ path: `${SHOTS}/d101-c-rules.png` })

  // items 行的表头开关
  const itemsState = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-extract-toggle]')?.click() // 关闭，恢复六列
    return true
  })
  await sleep(1200)
  const itemsSwitch = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('[data-sfcf-row]') || [])
    const itemsRow = rows.find((r) => (r.getAttribute('data-sfcf-field') || '') === 'items')
    if (!itemsRow) return { ok: false, why: 'no-items-row' }
    const sw = itemsRow.querySelector('[data-sfcf-default-switch]')
    return {
      ok: !!sw,
      visible: !!sw && sw.getBoundingClientRect().width > 0,
      cells: itemsRow.querySelectorAll('.sfcf-swcell').length,
    }
  })
  ok('X3-7 「项目明细」行存在可切换的「表头」开关', itemsSwitch.ok && itemsSwitch.visible, JSON.stringify(itemsSwitch))
}

// ===========================================================================
// 断言 4：高级模式去口语 + 无闪烁 + 缺变量拦截
// ===========================================================================
{
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-advanced-toggle]')?.click()
  })
  await sleep(1500)
  const adv = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const text = (d?.querySelector('[data-ics-advanced]')?.innerText || '')
    return { hasFiller: /按分类配置|默认折叠/.test(text), hasTitle: /高级 Prompt 模板/.test(text) }
  })
  ok('X4-1 高级模式不含「按分类配置 / 默认折叠」口语文案', !adv.hasFiller && adv.hasTitle, JSON.stringify(adv))

  // 展开某分类：加载过程中警示条出现次数必须为 0
  const flash = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const acc = d?.querySelector('[data-ics-accordion]')
    if (!acc) return { ok: false, why: 'no-acc' }
    const heads = Array.from(acc.querySelectorAll('[data-ics-acc-head]'))
    if (!heads.length) return { ok: false, why: 'no-head' }
    let seen = 0
    const obs = new MutationObserver(() => {
      if (acc.querySelector('[data-ics-prompt-warn]')) seen++
    })
    obs.observe(acc, { childList: true, subtree: true, attributes: true })
    heads[0].click()
    await new Promise((r) => setTimeout(r, 2500))
    obs.disconnect()
    return { ok: true, seen, warns: acc.querySelectorAll('[data-ics-prompt-warn]').length }
  })
  ok('X4-2 展开手风琴过程中「缺少必需变量」警示出现次数 = 0',
    flash.ok && flash.seen === 0, JSON.stringify(flash))

  // 清空 fields_schema 后保存 → 被拦截
  const blocked = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const body = d?.querySelector('[data-ics-acc-body]')
    const ta = body?.querySelector('textarea')
    if (!ta) return { ok: false, why: 'no-ta' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '缺少插槽的模板')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    ta.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 600))
    // 点保存
    const btns = Array.from(document.querySelectorAll('.t-drawer--open button'))
    btns.find((x) => (x.innerText || '').trim() === '保存')?.click()
    await new Promise((r) => setTimeout(r, 1800))
    const stillOpen = !!Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const msgs = Array.from(document.querySelectorAll('.t-message')).map((m) => (m.innerText || '').trim())
    return { ok: true, stillOpen, msgs }
  })
  ok('X4-3 缺必需变量时保存被拦截且给出提示',
    blocked.ok && blocked.stillOpen && blocked.msgs.some((m) => /缺少必需变量/.test(m)),
    JSON.stringify(blocked))

  // 还原模板并保存关闭
  await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const body = d?.querySelector('[data-ics-acc-body]')
    const ta = body?.querySelector('textarea')
    if (!ta) return
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(ta, '{{document_text}}\n{{fields_schema}}')
    ta.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 400))
    Array.from(document.querySelectorAll('.t-drawer--open button'))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  await sleep(4000)
  await killGuide()
}

// ===========================================================================
// 断言 5：历史记录列宽实时预览 + 详情抽屉无废弃必填红条
// ===========================================================================
{
  await clickCard('历史记录')
  await sleep(2500)
  const st = await openSettings('历史记录设置')
  ok('X5-1 历史记录设置可打开', st.open, JSON.stringify(st))

  // 先读取库中「文件」列的权威宽度，作为「取消应回滚到」的基线
  const baseline = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const res = await (await fetch('/api/v1/fleet/categories?scope=invoice-history', { headers: h })).json()
    const list = Array.isArray(res?.data) ? res.data : []
    const cat = list.find((c) => String(c?.builtin_key || '') === 'invoice-history-fields') || list[0]
    const subs = Array.isArray(cat?.subs) ? cat.subs : []
    const f = subs.find((x) => String(x?.name || '') === 'fileName')
    return Number(f?.width) || 0
  })
  // 改「文件」列宽为 320（刻意与库值不同，才能验证「预览生效」与「取消回滚」）
  const TARGET_W = 320
  const setW = await p.evaluate(async (target) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('[data-sfcf-row]') || [])
    const row = rows.find((r) => (r.getAttribute('data-sfcf-field') || '') === 'fileName')
    if (!row) return { ok: false, why: 'no-row' }
    const numInput = Array.from(row.querySelectorAll('input')).find((i) => /^\d+$/.test(String(i.value || '').trim()))
    if (!numInput) return { ok: false, why: 'no-width' }
    const before = 0
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(numInput, String(target))
    numInput.dispatchEvent(new Event('input', { bubbles: true }))
    numInput.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 900))
    const panel = document.querySelector('[data-invoice-history-panel]') || document
    const th = Array.from(panel.querySelectorAll('.t-table th'))
      .find((x) => /文件/.test((x.innerText || '').trim()))
    return { ok: true, before, w: th ? Math.round(th.getBoundingClientRect().width) : 0 }
  }, TARGET_W)
  ok('X5-2 改列宽后背景列表立即实时预览（未点保存）',
    setW.ok && Math.abs((setW.w || 0) - TARGET_W) <= 2, JSON.stringify({ setW, TARGET_W }))

  // 取消 → 回滚
  await p.evaluate(() => {
    Array.from(document.querySelectorAll('.t-drawer--open button'))
      .find((x) => (x.innerText || '').trim() === '取消')?.click()
  })
  await sleep(2500)
  await killGuide()
  const rollback = await p.evaluate(() => {
    const panel = document.querySelector('[data-invoice-history-panel]') || document
    const th = Array.from(panel.querySelectorAll('.t-table th'))
      .find((x) => /文件/.test((x.innerText || '').trim()))
    return { w: th ? Math.round(th.getBoundingClientRect().width) : 0 }
  })
  // 回滚到库值：库宽 0 时列表按 fileName 的 260px 兜底，库宽 >0 时应等于库宽
  const expectW = baseline > 0 ? baseline : 260
  ok('X5-3 取消后列宽回滚到库值（草稿不落库）',
    Math.abs((rollback.w || 0) - expectW) <= 2,
    JSON.stringify({ rollback, baseline, expectW }))

  // 详情抽屉无废弃必填红条
  await clickCard('能耗发票')
  await sleep(2000)
  await p.evaluate(() => {
    Array.from(document.querySelectorAll('[data-invoice-subtab]')).find((x) => (x.innerText || '').trim() === '电费发票')?.click()
  })
  await sleep(3000)
  await killGuide()
  const opened = await p.evaluate(() => {
    const tr = document.querySelector('.doc-list-view .t-table__body tr')
    if (!tr) return false
    const td = tr.querySelector('td:nth-child(3), td')
    td?.click()
    return true
  })
  await sleep(3500)
  await killGuide()
  const detail = await p.evaluate(() => {
    const dlg = document.querySelector('.bsd-body') || document.querySelector('[data-detail-drawer], .t-drawer--open')
    const txt = (dlg?.innerText || '').slice(0, 3000)
    return {
      hasBanner: /字段校验未通过/.test(txt),
      hasBody: !!dlg,
    }
  })
  ok('X5-4 发票详情不再弹「字段校验未通过」废弃红条',
    detail.hasBody && !detail.hasBanner, JSON.stringify(detail))
  await p.screenshot({ path: `${SHOTS}/d101-d-detail.png` })
}

await b.close()

const summary = {
  total: checks.length,
  pass: checks.filter((x) => x.pass).length,
  failed: checks.filter((x) => !x.pass).length,
  checks,
  consoleErrors: errs,
  serverErrors: bad,
}
console.log(JSON.stringify(summary, null, 2))
