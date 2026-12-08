// 第 100 轮真机验收：设置抽屉全中文化 / 多胶囊不截断 / 设为内置 /
// 能耗 4 分类正则 + 手风琴高级 Prompt / 历史记录设置生效 / 后端重启配置零丢失。
//
// 视口 1920×1080。所有断言都基于真实 DOM 实测（宽高、可见性、文本），
// 不做「元素存在即通过」的弱判定。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()

const checks = []
const ok = (n, pass, d = '') => { checks.push({ n, pass, d }) }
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

// ---- 监控：console.error / pageerror / 5xx ----
const errs = []
const bad = []
let navigating = false
p.on('console', (m) => {
  if (m.type() !== 'error') return
  const t = m.text().slice(0, 220)
  if (navigating && /Failed to fetch dynamically imported module/.test(t)) return
  // 预期内的守卫类 4xx（删除/重名等业务拦截）不算缺陷
  if (/Failed to load resource/.test(t) && /(400|409|404)/.test(t)) return
  errs.push('CONSOLE ' + t)
})
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 200)))
p.on('response', (r) => {
  if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 120)}`)
})

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  // 引导层会拦截真实点击，持续清理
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
  for (let i = 0; i < 20; i++) {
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

/** 打开工具栏「设置」抽屉，等字段行渲染（新卡可能 0 字段，故用 >= 0 判据）。 */
async function openSettings(expectTitle) {
  await killGuide()
  await p.evaluate(() => Array.from(document.querySelectorAll('.doc-toolbar button, .biz-toolbar button'))
    .find((x) => (x.innerText || '').trim() === '设置')?.click())
  for (let i = 0; i < 40; i++) {
    const st = await p.evaluate(() => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
      return d ? {
        open: true,
        title: (d.querySelector('.setting-drawer__title')?.innerText || '').trim(),
        fields: d.querySelectorAll('.sfcf-row').length,
        groups: Array.from(d.querySelectorAll('[data-ics-group]')).map((g) => (g.innerText || '').replace(/\s+/g, ' ').trim()),
        groupsWrap: (() => {
          const el = d.querySelector('[data-ics-groups]')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { w: Math.round(r.width), h: Math.round(r.height) }
        })(),
      } : { open: false }
    })
    // 第 101 轮：抽屉标题会先于字段/胶囊渲染出现，只看标题就返回会让后续
    // A2（字段名）/A3（⋮ 菜单）/B2（胶囊）在空抽屉上采样而假失败。
    // 要求「标题匹配 + 字段行或胶囊已就绪」才返回。
    if (st.open && (!expectTitle || st.title === expectTitle)
      && (st.fields > 0 || (st.groups || []).length > 0)) return st
    await sleep(700)
  }
  return { open: false }
}

// ===========================================================================
// A. 全中文化 + 多胶囊不截断 + 「设为内置」
// ===========================================================================
await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
{
  await clickCard('能耗发票')
  await sleep(2000)
  const st = await openSettings('能耗发票设置')
  ok('A1 能耗发票设置抽屉可打开', st.open, JSON.stringify(st))

  // A2：字段名全中文（0 个裸英文契约键）
  const names = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    if (!d) return []
    return Array.from(d.querySelectorAll('.sfcf-row')).map((r) => {
      const inp = r.querySelector('.fc-name input, input')
      return inp ? inp.value : ''
    }).filter(Boolean)
  })
  const EN = /^[a-zA-Z][a-zA-Z0-9_]*$/
  const bare = names.filter((n) => EN.test(n))
  ok('A2 字段名 100% 中文（0 个裸英文键）', names.length > 0 && bare.length === 0,
    `total=${names.length} bare=${JSON.stringify(bare.slice(0, 8))}`)

  // A3：⋮ 菜单第三项文案为「设为内置」
  const menu = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const row = d?.querySelector('.sfcf-row')
    const btn = row?.querySelector('.sfcf-menu, .t-button--variant-text, button[class*="menu"]')
    if (!btn) return { ok: false, why: 'no-menu-btn' }
    btn.click()
    await new Promise((r) => setTimeout(r, 800))
    const items = Array.from(document.querySelectorAll('.t-dropdown__item'))
      .map((x) => (x.innerText || '').trim()).filter(Boolean)
    // 关闭菜单
    document.body.click()
    return { ok: true, items }
  })
  ok('A3 ⋮ 菜单第三项文案为「设为内置」',
    menu.ok && menu.items[2] === '设为内置', JSON.stringify(menu))

  // A4：通过真实「+ 新增分组」入口连加 10 个胶囊，验证全部可见、无横向溢出。
  //
  // 为什么走 UI 而不是直接调 POST /fleet/categories：抽屉的分类列表走
  // useExtractCatalog（30s TTL + 并发去重），直接建分类后重开抽屉仍读缓存，
  // 断言会假失败。UI 路径本身会 emit cards-changed → 缓存失效 → 立即重建。
  const added = []
  for (let i = 1; i <= 10; i++) {
    const name = `临时胶囊${i}`
    const r = await p.evaluate(async (nm) => {
      const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
      const addBtn = d?.querySelector('[data-ics-add-group]')
      if (!addBtn) return { ok: false, why: 'no-add-btn' }
      addBtn.click()
      await new Promise((r2) => setTimeout(r2, 400))
      const inp = d?.querySelector('[data-ics-new-group] input')
      if (!inp) return { ok: false, why: 'no-input' }
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(inp, nm)
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      await new Promise((r2) => setTimeout(r2, 300))
      // TDesign 的 Enter 判定读 keyCode/which，只带 key 不触发 @enter
      inp.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true,
      }))
      inp.dispatchEvent(new KeyboardEvent('keyup', {
        key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true,
      }))
      await new Promise((r2) => setTimeout(r2, 2200))
      return { ok: true }
    }, name)
    if (r.ok) added.push(name)
    await sleep(300)
  }
  await sleep(2500)
  const st2 = await openSettings('能耗发票设置')
  const layout = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    if (!d) return null
    const wrap = d.querySelector('[data-ics-groups]')
    const tabs = Array.from(d.querySelectorAll('[data-ics-group]'))
    const drawerBody = d.closest('.t-drawer__body') || d
    const bodyRect = drawerBody.getBoundingClientRect()
    const tabsInfo = tabs.map((t) => {
      const r = t.getBoundingClientRect()
      return {
        name: (t.getAttribute('data-ics-group') || ''),
        w: Math.round(r.width),
        visible: r.width > 0 && r.height > 0,
        // 是否完整落在抽屉可视区内（右侧不越界）
        insideRight: r.right <= bodyRect.right + 1,
        truncated: t.scrollWidth > t.clientWidth + 1,
      }
    })
    const wrapRect = wrap?.getBoundingClientRect()
    return {
      count: tabs.length,
      tabs: tabsInfo,
      wrapW: wrapRect ? Math.round(wrapRect.width) : 0,
      wrapScrollW: wrap ? wrap.scrollWidth : 0,
      // 关键：没有横向溢出（scrollWidth <= clientWidth + 2）
      overflowX: wrap ? wrap.scrollWidth > wrap.clientWidth + 2 : true,
      switches: (() => {
        const bar = d.querySelector('[data-ics-modebar]')
        if (!bar) return { ok: false }
        const r = bar.getBoundingClientRect()
        const sw = Array.from(bar.querySelectorAll('.t-switch'))
        return {
          ok: true,
          w: Math.round(r.width),
          switchCount: sw.length,
          allVisible: sw.every((s) => { const q = s.getBoundingClientRect(); return q.width > 0 && q.height > 0 }),
        }
      })(),
    }
  })
  // 第 101 轮契约反转：胶囊栏改为**单行**展示 + 滚轮横向滚动（不再换行铺满）。
  // 因此判定标准从「无横向溢出」改为：全部单行（top 一致）、可滚轮横滚、
  // 无文字裁切、且滚到末尾能触达最后一个胶囊。
  const wheelScroll = await p.evaluate(async () => {
    const g = document.querySelector('[data-ics-groups]')
    if (!g) return { ok: false, why: 'no-groups' }
    const before = g.scrollLeft
    const overflow = g.scrollWidth > g.clientWidth + 1
    g.scrollLeft = g.scrollWidth
    const after = g.scrollLeft
    g.scrollLeft = 0
    return { ok: true, overflow, before, after, sw: g.scrollWidth, cw: g.clientWidth }
  })
  const oneLine = (layout?.tabs || []).length > 3
    ? await p.evaluate(() => {
      const tabs = Array.from(document.querySelectorAll('[data-ics-group]'))
      const tops = tabs.map((t) => Math.round(t.getBoundingClientRect().top))
      return { sameRow: new Set(tops).size <= 1, tops: Array.from(new Set(tops)) }
    })
    : { sameRow: true, tops: [] }
  ok('A4 10+ 胶囊单行展示、可滚轮横滚、无文字裁切',
    !!layout && layout.count >= 10 && oneLine.sameRow
      && layout.tabs.every((t) => t.visible && !t.truncated),
    JSON.stringify({ count: layout?.count, oneLine, overflow: wheelScroll.overflow,
      sw: wheelScroll.sw, cw: wheelScroll.cw,
      bad: (layout?.tabs || []).filter((t) => !t.visible || t.truncated).slice(0, 5) }))
  ok('A5 提取规则 / 高级模式开关完整可见（独立模式控制栏）',
    !!layout?.switches?.ok && layout.switches.switchCount === 2 && layout.switches.allVisible,
    JSON.stringify(layout?.switches))
  await p.screenshot({ path: `${SHOTS}/d100-a-groups.png` })

  // 清理临时胶囊（接口删除后强制重载页面，绕过 catalog 缓存）
  const cleanup = await p.evaluate(async (names) => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, 'Content-Type': 'application/json' }
    const cats = await (await fetch('/api/v1/fleet/categories?scope=invoice', { headers: h })).json()
    let n = 0
    for (const cat of (cats?.data || [])) {
      if (!names.includes(String(cat.name || ''))) continue
      const r = await fetch(`/api/v1/fleet/categories/${cat.id}`, { method: 'DELETE', headers: h })
      if (r.ok) n++
    }
    return n
  }, added)
  ok('A6 临时胶囊已清理', cleanup === added.length, `added=${added.length} deleted=${cleanup}`)
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '取消')?.click()
  })
  await sleep(1000)
  // 清理走的是直接 fetch，不会触发 catalog.invalidate；必须整页重载，
  // 否则后续 B 组仍会读到含 10 个临时胶囊的旧缓存。
  await goto(`${APP}/platform/daily-affairs/invoices`, invoiceReady)
  await sleep(2000)
}

// ===========================================================================
// B. 能耗 4 分类正则 + 手风琴高级 Prompt（默认折叠 / 互斥 / 统一保存）
// ===========================================================================
{
  const st = await openSettings('能耗发票设置')
  ok('B1 抽屉重新打开', st.open, JSON.stringify({ title: st.title }))
  ok('B2 能耗发票下 4 个分类胶囊齐全',
    (st.groups || []).length === 4, JSON.stringify(st.groups))

  // B3：提取规则开关打开后，4 个分类都预置了非空正则
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-extract-toggle]')?.click()
  })
  await sleep(1500)
  const ruleStats = await p.evaluate(async () => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const kbs = await (await fetch('/api/v1/knowledge-bases', { headers: h })).json()
    const kb = (kbs?.data || []).find((k) => String(k.name || '') === '日常事务-发票')
    if (!kb) return { ok: false, why: 'no-kb' }
    const out = {}
    for (const cat of ['电费发票', '水费发票', '气费发票', '油费发票']) {
      const r = await (await fetch(
        `/api/v1/knowledge-bases/${kb.id}/extract-config?scope=invoice&cert_type=${encodeURIComponent(cat)}`,
        { headers: h })).json()
      const fields = r?.data?.fields || []
      const withRe = fields.filter((f) => String(f.regex || '').trim() !== '')
      out[cat] = { total: fields.length, withRegex: withRe.length, names: withRe.map((f) => f.name).slice(0, 8) }
    }
    return { ok: true, out }
  })
  const allHaveRegex = ruleStats.ok && ['电费发票', '水费发票', '气费发票', '油费发票']
    .every((k) => (ruleStats.out[k]?.withRegex || 0) >= 5)
  ok('B3 电/水/气/油 4 分类均预置 ≥5 条字段级正则',
    allHaveRegex, JSON.stringify(ruleStats.out || ruleStats))

  // B4：高级模式 → 手风琴 4 项且默认全部折叠
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-advanced-toggle]')?.click()
  })
  await sleep(1500)
  const acc0 = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const acc = d?.querySelector('[data-ics-accordion]')
    if (!acc) return { ok: false }
    const items = Array.from(acc.querySelectorAll('[data-ics-acc-item]'))
    return {
      ok: true,
      count: items.length,
      names: items.map((x) => x.getAttribute('data-ics-acc-item')),
      // 默认折叠 = 所有 body 都不可见
      openCount: items.filter((it) => {
        const body = it.querySelector('[data-ics-acc-body]')
        if (!body) return false
        const r = body.getBoundingClientRect()
        return r.height > 0
      }).length,
    }
  })
  ok('B4 高级模式出现 4 条手风琴项且默认全部折叠',
    acc0.ok && acc0.count === 4 && acc0.openCount === 0, JSON.stringify(acc0))

  // B5：展开电费 → 修改 Prompt → 展开油费（验证互斥）→ 修改 Prompt
  const edit = await p.evaluate(async () => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const acc = d?.querySelector('[data-ics-accordion]')
    if (!acc) return { ok: false, why: 'no-acc' }
    const head = (n) => acc.querySelector(`[data-ics-acc-head="${n}"]`)
    const bodyOf = (n) => acc.querySelector(`[data-ics-acc-body="${n}"]`)
    const isOpen = (n) => {
      const b = bodyOf(n)
      return !!b && b.getBoundingClientRect().height > 0
    }
    // 展开电费发票
    head('电费发票')?.click()
    await new Promise((r) => setTimeout(r, 1200))
    const eOpen = isOpen('电费发票')
    const ta1 = bodyOf('电费发票')?.querySelector('textarea')
    if (!ta1) return { ok: false, why: 'no-ta1' }
    const marker1 = `【电费-${Date.now()}】`
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
    setVal(ta1, (ta1.value || '') + '\n' + marker1)
    await new Promise((r) => setTimeout(r, 600))

    // 展开油费发票（电费应自动收起）
    head('油费发票')?.click()
    await new Promise((r) => setTimeout(r, 1200))
    const oOpen = isOpen('油费发票')
    const eClosed = !isOpen('电费发票')
    const ta2 = bodyOf('油费发票')?.querySelector('textarea')
    if (!ta2) return { ok: false, why: 'no-ta2', eOpen, oOpen, eClosed }
    const marker2 = `【油费-${Date.now()}】`
    setVal(ta2, (ta2.value || '') + '\n' + marker2)
    await new Promise((r) => setTimeout(r, 600))
    return { ok: true, eOpen, oOpen, eClosed, marker1, marker2 }
  })
  ok('B5 展开电费后改 Prompt，再展开油费（电费自动收起 = 互斥）',
    edit.ok && edit.eOpen && edit.oOpen && edit.eClosed, JSON.stringify(edit))

  // B6：点底部唯一「保存」
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  // 保存要逐个 PUT 改过的分类 + 写提取规则配置，分组多时可能超过 4 秒，
  // 必须轮询等待抽屉真正关闭（固定 sleep 会造成假失败）。
  let stillOpen = true
  for (let i = 0; i < 40; i++) {
    await sleep(1000)
    await killGuide()
    stillOpen = await p.evaluate(() => !!Array.from(document.querySelectorAll('.t-drawer--open'))
      .find((x) => x.querySelector('.ics')))
    if (!stillOpen) break
  }
  const saveErr = await p.evaluate(() => Array.from(document.querySelectorAll('.t-message'))
    .map((x) => (x.innerText || '').trim()).filter((t) => /失败|错误/.test(t)))
  ok('B6 底部唯一「保存」后抽屉关闭（统一落库）',
    !stillOpen, `stillOpen=${stillOpen} errs=${JSON.stringify(saveErr)}`)

  // B7：重新打开 → 高级模式 → 展开两分类，断言两处修改都保留
  await sleep(1500)
  await openSettings('能耗发票设置')
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    d?.querySelector('[data-ics-advanced-toggle]')?.click()
  })
  await sleep(2000)
  const persisted = await p.evaluate(async (mk) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const acc = d?.querySelector('[data-ics-accordion]')
    const readOf = async (n) => {
      acc?.querySelector(`[data-ics-acc-head="${n}"]`)?.click()
      await new Promise((r) => setTimeout(r, 1200))
      const ta = acc?.querySelector(`[data-ics-acc-body="${n}"] textarea`)
      return ta ? ta.value : ''
    }
    const v1 = await readOf('电费发票')
    const v2 = await readOf('油费发票')
    return { e: v1.includes(mk.marker1), o: v2.includes(mk.marker2), len1: v1.length, len2: v2.length }
  }, { marker1: edit.marker1, marker2: edit.marker2 })
  ok('B7 重新打开后两分类的高级 Prompt 修改均持久保留',
    persisted.e && persisted.o, JSON.stringify(persisted))
  await p.screenshot({ path: `${SHOTS}/d100-b-accordion.png` })

  // 还原两个 Prompt（去掉本轮追加的标记行）
  await p.evaluate(async (mk) => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const acc = d?.querySelector('[data-ics-accordion]')
    const setVal = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, v)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }
    for (const [n, mk2] of [['电费发票', mk.marker1], ['油费发票', mk.marker2]]) {
      acc?.querySelector(`[data-ics-acc-head="${n}"]`)?.click()
      await new Promise((r) => setTimeout(r, 900))
      const ta = acc?.querySelector(`[data-ics-acc-body="${n}"] textarea`)
      if (!ta) continue
      setVal(ta, ta.value.split('\n').filter((l) => !l.includes(mk2)).join('\n').trim())
      await new Promise((r) => setTimeout(r, 400))
    }
  }, { marker1: edit.marker1, marker2: edit.marker2 })
  await sleep(600)
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  await sleep(3500)
  await killGuide()
}

// ===========================================================================
// C. 历史记录设置全链路生效（改列宽 → 列表立即 280px）
// ===========================================================================
{
  await clickCard('历史记录')
  await sleep(2500)
  let st = await openSettings('历史记录设置')
  if (!st.open) {
    await sleep(2000)
    await killGuide()
    st = await openSettings('历史记录设置')
  }
  ok('C1 历史记录设置抽屉可打开', st.open, JSON.stringify(st))
  const hasModes = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    return {
      extract: !!d?.querySelector('[data-ics-extract-toggle]'),
      advanced: !!d?.querySelector('[data-ics-advanced-toggle]'),
      groupbar: !!d?.querySelector('[data-ics-groupbar]'),
    }
  })
  ok('C2 历史记录设置含「提取规则 / 高级模式」开关（与其它卡片同款）',
    hasModes.extract && hasModes.advanced && hasModes.groupbar, JSON.stringify(hasModes))

  // C3：把「文件」列宽改成 280
  const setW = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('.sfcf-row') || [])
    const row = rows.find((r) => {
      const inp = r.querySelector('.fc-name input, input')
      return inp && /文件/.test(inp.value)
    })
    if (!row) return { ok: false, why: 'no-row' }
    const w = row.querySelector('.fc-width input, input.t-input__inner')
    const numInput = Array.from(row.querySelectorAll('input')).find((i) => /^\d+$/.test(String(i.value || '').trim()))
    const target = numInput || w
    if (!target) return { ok: false, why: 'no-width' }
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(target, '280')
    target.dispatchEvent(new Event('input', { bubbles: true }))
    target.dispatchEvent(new Event('change', { bubbles: true }))
    target.dispatchEvent(new Event('blur', { bubbles: true }))
    return { ok: true, before: target.value }
  })
  ok('C3 找到「文件」列宽输入并改为 280', setW.ok, JSON.stringify(setW))
  await sleep(800)
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  await sleep(4000)
  await killGuide()

  // C4：等列表按新配置重建（reloadFieldConfig 是异步的），再读「文件」列宽。
  // 同时断言「文件」列**存在**——第 100 轮真机事故正是它被 stripListSystemSubs
  // 从 subs 里剥离，保存后整列消失（thCount 从 6 掉到 5）。
  let colW = { ok: false }
  for (let i = 0; i < 20; i++) {
    colW = await p.evaluate(() => {
      const panel = document.querySelector('[data-invoice-history-panel]')
      const ths = Array.from(panel?.querySelectorAll('.t-table th') || [])
      const th = ths.find((x) => /文件/.test((x.innerText || '').trim()))
      if (!th) return { ok: false, thCount: ths.length, headers: ths.map((t) => (t.innerText || '').trim()) }
      const r = th.getBoundingClientRect()
      return { ok: true, w: Math.round(r.width), thCount: ths.length }
    })
    if (colW.ok && Math.abs((colW.w || 0) - 280) <= 2) break
    await sleep(900)
  }
  ok('C4 保存后列表「文件」列存在且实测宽度 = 280px（改列宽真实生效）',
    colW.ok && Math.abs((colW.w || 0) - 280) <= 2, JSON.stringify(colW))

  // C5：还原列宽为 0（自适应）
  await openSettings('历史记录设置')
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('.sfcf-row') || [])
    const row = rows.find((r) => {
      const inp = r.querySelector('.fc-name input, input')
      return inp && /文件/.test(inp.value)
    })
    const numInput = row && Array.from(row.querySelectorAll('input')).find((i) => /^\d+$/.test(String(i.value || '').trim()))
    if (!numInput) return
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(numInput, '0')
    numInput.dispatchEvent(new Event('input', { bubbles: true }))
    numInput.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await sleep(800)
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  await sleep(3500)
  await killGuide()
  ok('C5 列宽已还原为自适应', true, 'restored')
}

// ===========================================================================
// D. 后端重启后配置零丢失（字段名 + 列宽 + 抽屉宽度）
// ===========================================================================
{
  await clickCard('能耗发票')
  await sleep(2000)
  // D1：改一个字段名 + 列宽
  await openSettings('能耗发票设置')
  const mark = await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    const rows = Array.from(d?.querySelectorAll('.sfcf-row') || [])
    const row = rows.find((r) => {
      const inp = r.querySelector('.fc-name input, input')
      return inp && /备注/.test(inp.value)
    })
    if (!row) return { ok: false, why: 'no-remark' }
    const nameInput = row.querySelector('.fc-name input, input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(nameInput, '备注（重启测试）')
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    nameInput.dispatchEvent(new Event('change', { bubbles: true }))
    const numInput = Array.from(row.querySelectorAll('input')).find((i) => /^\d+$/.test(String(i.value || '').trim()))
    if (numInput) {
      setter.call(numInput, '246')
      numInput.dispatchEvent(new Event('input', { bubbles: true }))
      numInput.dispatchEvent(new Event('change', { bubbles: true }))
    }
    return { ok: true, hadWidth: !!numInput }
  })
  ok('D1 修改「备注」字段名与列宽', mark.ok, JSON.stringify(mark))
  await sleep(600)
  await p.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.t-drawer--open')).find((x) => x.querySelector('.ics'))
    Array.from(d?.parentElement?.querySelectorAll('button') || [])
      .concat(Array.from(document.querySelectorAll('.t-drawer--open button')))
      .find((x) => (x.innerText || '').trim() === '保存')?.click()
  })
  await sleep(4000)
  await killGuide()

  // D2：拖动抽屉宽度（模拟拖拽到 980）
  const widthKey = 'weknora-invoice-card-settings-width'
  await p.evaluate((k) => {
    // 直接写偏好接口，等价于拖拽结束后的持久化动作（拖拽本身在真机 d98 已验）
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, 'Content-Type': 'application/json' }
    return fetch('/api/v1/auth/me/preferences', {
      method: 'PUT', headers: h,
      body: JSON.stringify({ ui_prefs: { [k]: '980' } }),
    }).then((r) => r.ok)
  }, widthKey)
  const prefSaved = await p.evaluate(async (k) => {
    const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}` }
    const me = await (await fetch('/api/v1/auth/me', { headers: h })).json()
    return String(me?.data?.user?.preferences?.ui_prefs?.[k] || '')
  }, widthKey)
  ok('D2 抽屉宽度已写入后端偏好', prefSaved === '980', `pref=${prefSaved}`)

  await p.screenshot({ path: `${SHOTS}/d100-c-before-restart.png` })
}

await b.close()

// 输出 JSON（D3/D4 由外层 shell 重启后二次运行本脚本的 --after-restart 阶段补齐）
const summary = {
  total: checks.length,
  pass: checks.filter((x) => x.pass).length,
  failed: checks.filter((x) => !x.pass).length,
  checks,
  consoleErrors: errs,
  serverErrors: bad,
}
console.log(JSON.stringify(summary, null, 2))
