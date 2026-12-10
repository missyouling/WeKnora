// 第 108 轮真机验收（1920×1080）：新增「枚举」数据类型全链路
//
// 断言 3 组：
//   A 配置与对齐：新增字段「学历」→ 枚举 → 自动展开 → 列对齐 → 四选项 → 单选保存 → 刷新保留
//   B 编辑闭环：详情 t-select 单选「大学」→ 刷新保留 → 切多选 → 高中 + 大学 → 刷新保留
//   C 提取 Schema + 零退化：{{fields_schema}} 预览含枚举可选值与单/多选标注、0 error / 0 5xx
//
// 铁律：try/finally 只清理本轮自建的测试字段（按 name=fieldN 精确匹配），
// 严禁清空分类已有字段、严禁删用户自建卡片。
import { chromium } from 'playwright'
import fs from 'node:fs'

const APP = 'http://127.0.0.1:5173'
const SHOTS = '/tmp/pw/shots'
const TK = fs.readFileSync('/tmp/pw/token.txt', 'utf8').trim()
const RUN = String(Date.now()).slice(-6)
// 用「电费发票」：它是当前环境里唯一有记录的发票分类，详情抽屉才有可打开的样本。
// 其它票据四个子分类都是 0 行（真机实测），拿它做编辑闭环断言会无从下手。
const CARD = '电费发票'
const FIELD_LABEL = '学历'
const created = { fieldName: '', categoryId: '', categoryName: '' }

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
p.on('pageerror', (e) => errs.push('PAGEERROR ' + String(e).slice(0, 220)))
// 第 110 轮：留存最近一次发票元数据写入的载荷，用于定位「保存后不回显」。
let lastMetaPayload = ''
let metaReqCount = 0
p.on('request', (r) => {
  if (/invoice-metadata/.test(r.url())) { lastMetaPayload = r.postData() || ''; metaReqCount += 1 }
})
p.on('response', (r) => { if (r.status() >= 500) bad.push(`${r.status()} ${r.url().slice(0, 110)}`) })

const killGuide = () => p.evaluate(() => {
  const k = () => document.querySelectorAll('.guide,.guide__backdrop').forEach((e) => e.remove())
  k()
  if (!window.__guideTimer) window.__guideTimer = setInterval(k, 500)
})

const api = (path, init = {}) => p.evaluate(async ({ path, init }) => {
  const h = { Authorization: `Bearer ${localStorage.getItem('weknora_token') || ''}`, ...(init.headers || {}) }
  if (init.body && !h['Content-Type']) h['Content-Type'] = 'application/json'
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 60000)
  try {
    const res = await fetch(path, { ...init, headers: h, signal: ctrl.signal })
    let body = null
    try { body = await res.json() } catch { /* 非 JSON */ }
    return { status: res.status, body }
  } catch (e) {
    return { status: 0, body: null, error: String(e).slice(0, 120) }
  } finally {
    clearTimeout(timer)
  }
}, { path, init })

async function waitCards(minCount = 3, timeoutMs = 120000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const st = await p.evaluate(() => {
      const cards = document.querySelectorAll('.dash-kpi-card')
      const texts = Array.from(cards).map((x) => (x.innerText || '').replace(/\s+/g, ' '))
      const allZero = texts.length > 0 && texts.every((t) => /\s0张$|\s0份$/.test(t))
      return { n: cards.length, allZero }
    }).catch(() => ({ n: 0, allZero: true }))
    if (st.n >= minCount && !st.allZero) { await sleep(700); await killGuide(); return true }
    await sleep(800)
    await killGuide()
  }
  return false
}

const goto = async (url) => {
  navigating = true
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  const ready = await waitCards()
  await sleep(2200)
  await killGuide()
  return ready
}
const reload = async () => {
  navigating = true
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 120000 })
  navigating = false
  const ready = await waitCards()
  await sleep(2200)
  await killGuide()
  return ready
}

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
    if (act.includes(label)) return true
  }
  return false
}

/** 全屏抽屉里真正可见的「取消」按钮（.t-drawer 有常驻空壳）。 */
const closeVisibleDrawers = async () => {
  for (let i = 0; i < 4; i++) {
    const closed = await p.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('.t-drawer__footer button, button'))
        .filter((x) => (x.innerText || '').trim() === '取消')
        .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
      if (!btns.length) return false
      btns[0].click()
      return true
    }).catch(() => false)
    if (!closed) break
    await sleep(800)
  }
  await p.evaluate(() => {
    document.querySelectorAll('.t-drawer__mask, .t-dialog__mask').forEach((el) => {
      el.style.pointerEvents = 'none'
      el.style.display = 'none'
    })
  }).catch(() => {})
  await sleep(400)
}

/** 点击底栏「保存」（唯一实心主按钮），并等待抽屉关闭。 */
/**
 * 点击「保存」（第 110 轮加固）。
 *
 * 旧实现取**第一个**可见的「保存」按钮。设置抽屉即使已关闭，其 DOM 仍可能保留
 * 一个「宽高 > 0」的按钮，于是这里点到的是设置抽屉的保存 —— 分类被保存、发票
 * 记录一个字都没写（真机取证：PUT 载荷里根本没有自定义字段，且详情抽屉不关）。
 * 现在锚定「详情抽屉本体」里的保存按钮，找不到再退回全页第一个可见按钮。
 */
const clickSave = async () => {
  const clicked = await p.evaluate(() => {
    const vis = (el) => {
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return false
      if (r.right < 0 || r.left > window.innerWidth) return false
      try { return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) } catch { return true }
    }
    // 页面里同时存在**两个**详情抽屉外壳：发票页自己的 + 历史记录面板的。
    // querySelector 取到的是 DOM 里第一个（通常是隐藏的那个），它的保存按钮
    // 宽高为 0 会被过滤掉，于是回落到「全页第一个可见保存」→ 点到设置抽屉，
    // 结果发票记录一字未写（真机取证：metaReqCount=0）。
    const visibleDrawer = (el) => {
      const r = el.getBoundingClientRect()
      return r.width > 300 && r.height > 200
    }
    const roots = Array.from(document.querySelectorAll('.standard-detail-drawer')).filter(visibleDrawer)
    const detailRoot = (roots[roots.length - 1] || document.querySelector('.bsd-body')?.closest('.t-drawer'))
    const inDetail = Array.from(detailRoot?.querySelectorAll('button') || [])
      .filter((x) => (x.innerText || '').trim() === '保存' && vis(x))
    const pool = inDetail.length
      ? inDetail
      : Array.from(document.querySelectorAll('button')).filter((x) => (x.innerText || '').trim() === '保存' && vis(x))
    if (!pool.length) return false
    pool[0].click()
    return true
  }).catch(() => false)
  await sleep(2600)
  return clicked
}

const openSettings = async () => {
  await p.locator('[data-biz-settings]').first().click({ timeout: 20000 }).catch(() => {})
  let rows = 0
  // 就绪判据：**字段行真的出现**。抽屉先渲染空骨架、「暂无字段」在加载期也会显示，
  // 只按空态或按钮存在判就绪会抢在接口返回前操作 —— 新字段被随后灌入的字段表覆盖，
  // 真机表现「新增的字段消失了，反而把项目明细行的标签改成了测试名」。
  for (let i = 0; i < 100; i++) {
    await sleep(400)
    const st = await p.evaluate(() => {
      const root = document.querySelector('.standard-settings-drawer')
      if (!root) return { rows: 0, add: false, empty: false }
      return {
        rows: root.querySelectorAll('[data-sfcf-row]').length,
        add: !!root.querySelector('[data-ics-add-field]'),
        empty: !!root.querySelector('[data-sfcf-empty]'),
      }
    })
    if (!st.add) continue
    rows = st.rows
    if (rows > 0) break
    // 空分类确实没有字段：等 24s 仍为空才认定（避免把加载中当空）
    if (i > 60 && st.empty) break
  }
  await sleep(1400)
  return { ok: rows > 0, rows }
}

/** 展开高级模式里当前分类的 Prompt 手风琴（取第一个含 data-ics-prompt 的折叠头）。 */
const openAdvancedPrompt = async () => {
  await p.evaluate(() => {
    const heads = Array.from(document.querySelectorAll('.standard-settings-drawer *'))
      .filter((x) => x.getAttribute && x.getAttribute('data-ics-prompt'))
    // Prompt 输入框只在展开后挂载：先按分类名点折叠标题
    const title = Array.from(document.querySelectorAll('.standard-settings-drawer .ics-acc-title'))
      .find((x) => (x.innerText || '').trim())
    title?.click()
  }).catch(() => {})
  await sleep(900)
}

let crashed = null
try {
  // =========================================================================
  // A 配置与对齐
  // =========================================================================
  const loaded = await goto(`${APP}/platform/daily-affairs/invoices`)
  ok('A0 发票管理页加载完成', loaded === true, String(loaded))
  await clickCard(CARD)
  await sleep(2200)

  const openedSettings = await openSettings()
  const drawerOwner = await p.evaluate((nm) => {
    const t = (document.querySelector('.standard-settings-drawer')?.innerText || '').replace(/\s+/g, ' ')
    return t.includes(nm)
  }, CARD).catch(() => false)
  ok('A1 设置抽屉已打开且属于目标卡片（字段已就绪）',
    openedSettings.ok === true && drawerOwner === true,
    JSON.stringify({ openedSettings, drawerOwner }))

  // 记录现有字段名集合：新增后的新名字 = 差集，比「取最后一行」可靠得多
  const namesBefore = await p.evaluate(() => Array.from(
    document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]'),
  ).map((x) => x.getAttribute('data-sfcf-field') || ''))
  await p.evaluate(() => document.querySelector('[data-ics-add-field]')?.click())
  let namesAfter = []
  for (let i = 0; i < 30; i++) {
    await sleep(300)
    namesAfter = await p.evaluate(() => Array.from(
      document.querySelectorAll('.standard-settings-drawer [data-sfcf-row]'),
    ).map((x) => x.getAttribute('data-sfcf-field') || ''))
    if (namesAfter.length === namesBefore.length + 1) break
  }
  created.fieldName = namesAfter.find((n) => n && !namesBefore.includes(n)) || ''
  const newFieldRow = p.locator(`.standard-settings-drawer [data-sfcf-field="${created.fieldName}"]`)
  // 字段名输入框被抽屉的 `#name` 插槽替换过，没有 `.sfcf-name` 类，
  // 只能按单元格内部的原生 input 定位。
  await newFieldRow.locator('.sfcf-name-cell input').fill(FIELD_LABEL, { timeout: 15000 })
  await sleep(700)
  const newLabel = await newFieldRow.evaluate((el) => el.querySelector('.sfcf-name-cell input')?.value || '')
  ok('A2 「新增字段」插入一行并命名为「学历」',
    namesAfter.length === namesBefore.length + 1 && !!created.fieldName
      && created.fieldName !== 'items' && newLabel === FIELD_LABEL,
    JSON.stringify({ beforeRows: namesBefore.length, afterRows: namesAfter.length, fieldName: created.fieldName, newLabel }))

  // 切换数据类型为枚举
  const beforeExpand = await p.evaluate((n) =>
    !!document.querySelector(`[data-ics-enum-list="${n}"]`), created.fieldName)
  await newFieldRow.locator('.sfcf-type').click({ timeout: 15000 })
  await sleep(700)
  await p.locator('.t-select-option', { hasText: '枚举' }).first().click({ timeout: 15000 })
  await sleep(1200)
  const afterExpand = await p.evaluate((n) =>
    !!document.querySelector(`[data-ics-enum-list="${n}"]`), created.fieldName)
  ok('A3 切成「枚举」后自动展开配置面板（此前未展开）',
    beforeExpand === false && afterExpand === true, JSON.stringify({ beforeExpand, afterExpand }))

  // 加四个选项
  for (let i = 0; i < 4; i++) {
    await p.evaluate(() => document.querySelector('[data-ics-enum-add]')?.click())
    await sleep(320)
  }
  const opts = ['小学', '初中', '高中', '大学']
  for (let i = 0; i < opts.length; i++) {
    const input = p.locator('[data-ics-enum-row] .ics-enum-label input').nth(i)
    await input.fill(opts[i], { timeout: 10000 })
    await sleep(200)
  }
  const optLabels = await p.evaluate(() => Array.from(
    document.querySelectorAll('[data-ics-enum-row] .ics-enum-label input'),
  ).map((x) => x.value))
  ok('A5 四个枚举选项写入成功', JSON.stringify(optLabels) === JSON.stringify(opts), JSON.stringify({ optLabels }))

  // 第 110 轮：枚举面板改为「与主行合并成一张卡 + 自己的 4 列网格」，
  // 不再跨行对齐主字段的 7 列（旧断言比的是「选项文案列 vs 字段名格」，
  // 那个契约已被本轮设计取代）。新的验收点：面板与主行共边 + 内部四列自左向右递增。
  const geo = await p.evaluate((n) => {
    const R = (el) => el.getBoundingClientRect()
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    const panel = document.querySelector('[data-ics-enum-panel]')
    const enumRow = document.querySelector('[data-ics-enum-row]')
    if (!row || !panel || !enumRow) return null
    const rR = R(row); const pR = R(panel)
    const cols = ['.ics-enum-drag', '.ics-enum-label', '.ics-enum-swcell', '.ics-enum-del']
      .map((sel) => { const el = enumRow.querySelector(sel); return el ? Math.round(R(el).left) : -1 })
    return {
      sameWidth: Math.abs(pR.width - rR.width) <= 1,
      sameLeft: Math.abs(pR.left - rR.left) <= 1,
      sameRight: Math.abs(pR.right - rR.right) <= 1,
      seam: Math.round(pR.top - rR.bottom),
      cols,
      sw: panel.scrollWidth,
      cw: panel.clientWidth,
    }
  }, created.fieldName)
  const ascCols = !!geo && geo.cols.every((v, i) => (i === 0 || v > geo.cols[i - 1]))
  ok('A4 枚举面板与主行同宽共边、内部四列自左向右递增（无空白黑洞）',
    !!geo && geo.sameWidth && geo.sameLeft && geo.sameRight
      && Math.abs(geo.seam) <= 1 && ascCols && geo.sw <= geo.cw + 1,
    JSON.stringify(geo))


  const singleChecked = await p.evaluate(() => {
    const box = document.querySelector('[data-ics-enum-multiple]')
    if (!box) return null
    const inputs = Array.from(box.querySelectorAll('input[type="radio"]'))
    const hit = inputs.find((x) => x.checked || x.closest('.t-is-checked'))
    return hit ? (hit.value || '') : ''
  })
  ok('A6 默认模式为「单选」', singleChecked === 'single', JSON.stringify({ singleChecked }))

  // 把该字段的「表头」开关打开（= 列表默认显示这一列）。
  // 新字段默认 is_default=false，列表不会渲染它的单元格 —— 不开这个开关，
  // 「列表以顿号展示多选」这条断言根本没有可测的单元格。
  //
  // 第 110 轮：这一步必须**校验到位**再保存。TDesign 的 t-switch 根节点是 button，
  // 只看 aria/class 都可能读不到状态，所以三种判据一起看；点不动就再点，
  // 最多 4 次。开关没打开时列不渲染，B5 的「顿号」断言会变成无对象的假失败。
  const defaultSwitchOn = () => p.evaluate((n) => {
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    const sw = row?.querySelector('[data-sfcf-default-switch]')
    if (!sw) return null
    if (sw.getAttribute('aria-checked') === 'true') return true
    if (String(sw.className || '').includes('t-is-checked')) return true
    const input = sw.querySelector('input')
    if (input) return !!input.checked
    return false
  }, created.fieldName)
  let defOn = await defaultSwitchOn()
  for (let i = 0; i < 4 && defOn === false; i++) {
    await p.evaluate((n) => {
      const row = document.querySelector(`[data-sfcf-field="${n}"]`)
      const sw = row?.querySelector('[data-sfcf-default-switch]')
      const input = sw?.querySelector('input')
      ;(input || sw)?.click()
    }, created.fieldName)
    await sleep(500)
    defOn = await defaultSwitchOn()
  }
  ok('A6b 「表头」开关已开启（列表默认显示该列，B5 顿号断言的前置）',
    defOn === true, JSON.stringify({ defOn }))

  const saved = await clickSave()
  ok('A7 保存提交成功（抽屉关闭）', saved === true, String(saved))
  await closeVisibleDrawers()

  await reload()
  await clickCard(CARD)
  await sleep(2000)
  await openSettings()
  const persisted = await p.evaluate((n) => {
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    if (!row) return null
    const type = (row.querySelector('.sfcf-type input')?.value || '').trim()
    const labels = Array.from(document.querySelectorAll('[data-ics-enum-row] .ics-enum-label input'))
      .map((x) => x.value)
    const multi = document.querySelector('[data-ics-enum-multiple]')
    const checked = multi ? (multi.querySelector('input[type="radio"]:checked')?.value || '') : ''
    // 未展开时先点箭头
    return { type, labels, checked, expanded: !!document.querySelector('[data-ics-enum-row]') }
  }, created.fieldName)
  // 刷新后默认折叠：先展开再取选项
  let persistedFinal = persisted
  if (persisted && !persisted.expanded) {
    await p.evaluate((n) => document.querySelector(`[data-sfcf-expand="${n}"]`)?.click(), created.fieldName)
    await sleep(1000)
    persistedFinal = await p.evaluate((n) => {
      const row = document.querySelector(`[data-sfcf-field="${n}"]`)
      if (!row) return null
      const type = (row.querySelector('.sfcf-type input')?.value || '').trim()
      const labels = Array.from(document.querySelectorAll('[data-ics-enum-row] .ics-enum-label input'))
        .map((x) => x.value)
      const multi = document.querySelector('[data-ics-enum-multiple]')
      const checked = multi ? (multi.querySelector('input[type="radio"]:checked')?.value || '') : ''
      return { type, labels, checked, expanded: !!document.querySelector('[data-ics-enum-row]') }
    }, created.fieldName)
  }
  ok('A8 刷新后类型 / 四选项 / 单选完整保留（持久化 + 重启不丢）',
    // 下拉显示的是中文标签「枚举」（内部值是 enum），断言按展示值判
    !!persistedFinal && persistedFinal.type === '枚举'
      && JSON.stringify(persistedFinal.labels) === JSON.stringify(opts)
      && persistedFinal.checked === 'single',
    JSON.stringify(persistedFinal))
  await closeVisibleDrawers()

  // =========================================================================
  // B 编辑抽屉单选 & 多选闭环
  // =========================================================================
  /** 按字段标签找控件：从标签元素向上找最近的、含 .t-select 的容器。
 *  不同 TDesign 版本里 `.t-form__label` 与 `.t-form-item` 的嵌套关系不一致，
 *  依赖 closest('.t-form-item') 会得到 null（真机：标签在、字段判定不存在）。 */
const FIELD_SELECT_JS = `(label) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
  const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body'))
    .filter(vis)
    .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)
  const body = panels[0]
  if (!body) return null
  const labelEl = Array.from(body.querySelectorAll('.t-form__label'))
    .find((x) => (x.innerText || '').trim() === label)
  if (!labelEl) {
    return {
      hasDetail: true, hasField: false, hasSelect: false, selectText: '',
      labels: Array.from(body.querySelectorAll('.t-form__label')).map((x) => (x.innerText || '').trim()).slice(0, 24),
    }
  }
  let node = labelEl
  let sel = null
  for (let i = 0; i < 5 && node; i++) {
    sel = node.querySelector ? node.querySelector('.t-select') : null
    if (sel) break
    node = node.parentElement
  }
  const valInput = sel ? sel.querySelector('input') : null
  return {
    hasDetail: true,
    hasField: true,
    hasSelect: !!sel,
    selectText: sel ? (((valInput && valInput.value) ? valInput.value : '') + ' ' + (sel.innerText || ''))
      .replace(/\\s+/g, ' ').trim() : '',
    labels: Array.from(body.querySelectorAll('.t-form__label')).map((x) => (x.innerText || '').trim()).slice(0, 24),
  }
}`

const openDetail = async (attempt = 0) => {
    // 点行**中后段**：x+60 会落在勾选列上 —— 那是选择而不是打开详情（真机踩过）。
    const opened = await p.evaluate((att) => {
      const row = document.querySelector('.doc-table tbody tr')
      if (!row) return false
      const r = row.getBoundingClientRect()
      const x = att === 0 ? Math.min(r.x + r.width * 0.5, r.x + 420) : r.x + r.width * 0.5
      const opt = { bubbles: true, cancelable: true, clientX: x, clientY: r.y + r.height / 2, button: 0 }
      if (att >= 2) {
        row.dispatchEvent(new MouseEvent('dblclick', opt))
      } else {
        row.dispatchEvent(new MouseEvent('mousedown', opt))
        row.dispatchEvent(new MouseEvent('mouseup', opt))
        row.dispatchEvent(new MouseEvent('click', opt))
      }
      return true
    }, attempt)
    let found = null
    for (let i = 0; i < 40; i++) {
      await sleep(300)
      found = await p.evaluate(new Function('return ' + FIELD_SELECT_JS)(), FIELD_LABEL)
      if (found && found.hasField) break
    }
    return found
  }

  /**
   * 按行号打开详情（第 110 轮）。
   *
   * 同一个源文件可能有多张发票（本项目实测一条记录含 2 页），列表里就是两行。
   * 保存落库按「页」定位，所以刷新后要看的那一行未必是第一行 —— 只点第一行
   * 会把「值在另一页」误判成「值丢了」。
   */
  const openDetailAtRow = async (idx) => {
    await p.evaluate((i) => {
      const rows = Array.from(document.querySelectorAll('.doc-table tbody tr'))
        .filter((r) => !/暂无数据/.test(r.innerText || ''))
      const row = rows[i]
      if (!row) return
      const r = row.getBoundingClientRect()
      const opt = {
        bubbles: true, cancelable: true,
        clientX: r.x + Math.min(r.width * 0.5, 420), clientY: r.y + r.height / 2, button: 0,
      }
      row.dispatchEvent(new MouseEvent('mousedown', opt))
      row.dispatchEvent(new MouseEvent('mouseup', opt))
      row.dispatchEvent(new MouseEvent('click', opt))
    }, idx)
    let found = null
    for (let i = 0; i < 40; i++) {
      await sleep(300)
      found = await p.evaluate(new Function('return ' + FIELD_SELECT_JS)(), FIELD_LABEL)
      if (found && found.hasField) break
    }
    return found
  }

  // ---- 前置清洗（第 110 轮）----
  //
  // d108 每轮都用固定字段名建一个临时枚举字段（UI 自动命名 field1），收尾只删
  // **字段配置**，记录里的 fields.field1 会留下来。上一轮 B5 存的是多选数组，
  // 本轮字段又是单选 → 详情抽屉的 t-select 拿到 string[] 只能渲染成空，
  // B1/B3 于是假失败（真机取证：存储里是 ["高中","大学"]，控件显示空白）。
  //
  // 这里只清「数组形态」的残留：单选字段上的数组一定不是合法值，清掉不会误伤
  // 任何字符串值，也不碰用户自建字段与任何非本轮临时字段名的键。
  {
    const kbId = await p.evaluate(() => {
      const el = document.querySelector('.dash-kpi-card') || document.body
      let cur = el?.__vueParentComponent
      for (let i = 0; i < 12 && cur; i++) {
        const st = cur.setupState || {}
        if (typeof st.kbId === 'string' && st.kbId) return st.kbId
        cur = cur.parent
      }
      return ''
    }).catch(() => '')
    if (kbId && created.fieldName) {
      const list = await api(`/api/v1/knowledge-bases/${kbId}/invoices?page=1&page_size=100&date_range_all=1&invoice_type=${encodeURIComponent(CARD)}`)
      // 只清「数组形态」的残留（上一轮多选轮次写进去的）。
      // 字符串值一律不碰 —— 同名字段有可能是用户自建的，宁可让断言去校验
      // 「这次保存写进去的值」，也不冒删用户数据的风险。
      const stale = (list?.body?.data || []).filter((x) => {
        const v = x?.fields?.[created.fieldName]
        return Array.isArray(v)
      })
      for (const row of stale) {
        const kn = await api(`/api/v1/knowledge/${row.knowledge_id}`)
        const meta = kn?.body?.data?.custom_metadata
        if (!meta || !Array.isArray(meta.invoices)) continue
        const idx = meta.invoices.findIndex((inv, i) => (Number(row.page) >= 1
          ? i === Number(row.page) - 1
          : inv?.invoice_no === row.invoice_no))
        if (idx < 0) continue
        const invoices = [...meta.invoices]
        const fields = { ...(invoices[idx].fields || {}) }
        delete fields[created.fieldName]
        invoices[idx] = { ...invoices[idx], fields }
        await api(`/api/v1/knowledge-bases/${kbId}/knowledge/${row.knowledge_id}/invoice-metadata`, {
          method: 'PUT',
          body: JSON.stringify({ custom_metadata: { ...meta, invoices }, force: true }),
        })
      }
      if (stale.length) {
        await reload()
        await clickCard(CARD)
        await sleep(2500)
      }
    }
  }

  // 前置：列表必须真的有发票行可点。当前数据集（200 篇文档均无 invoice_type、
  // 默认日期区间只有本月）在页面上可能一行都没有 —— 这种情况下 B 组无从执行，
  // 明确记一条失败并跳过，而不是让后续 5 条断言各自报「找不到字段」的噪音。
  const rowsAvail = await p.evaluate(() => Array.from(document.querySelectorAll('.doc-table tbody tr'))
    .filter((r) => !/暂无数据/.test(r.innerText || '')).length)
  ok('B0 列表存在可打开的发票行（本组前置）', rowsAvail > 0,
    JSON.stringify({
      rowsAvail,
      // 本机取证：/invoices 在当前数据集上 500 且耗时 118s（前端 15s 超时 → 页面恒「暂无数据」），
      // 属于后端列表接口性能问题，与本轮枚举功能无关。
      hint: rowsAvail ? '' : '后端 /invoices 超时，页面无行可点，B 组无法执行',
    }))
  if (rowsAvail > 0) {
  let d1 = await openDetail(0)
  for (let i = 1; i <= 2 && (!d1 || !d1.hasField); i++) {
    await closeVisibleDrawers()
    await sleep(600)
    d1 = await openDetail(i)
  }
  ok('B1 详情抽屉已打开且「学历」渲染为下拉（t-select）',
    !!d1 && d1.hasField === true && d1.hasSelect === true, JSON.stringify(d1))

  // 展开下拉，核对四个选项
  const openedSel = await p.evaluate((label) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
    const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
    const body = panels.sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
    const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
    if (!labelEl) return false
    let node = labelEl
    let sel = null
    for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
    if (!sel) return false
    ;(sel.querySelector('.t-input__wrap') || sel).click()
    return true
  }, FIELD_LABEL)
  await sleep(900)
  const optionTexts = await p.evaluate(() => Array.from(document.querySelectorAll('.t-select-option'))
    .map((x) => (x.innerText || '').trim()).filter(Boolean))
  ok('B2 下拉选项含 小学 / 初中 / 高中 / 大学',
    ['小学', '初中', '高中', '大学'].every((x) => optionTexts.includes(x)),
    JSON.stringify({ openedSel, optionTexts: optionTexts.slice(0, 8) }))

  // 选值后先确认「控件上真的显示出来了」再保存：
  // 直接 save 会在值还没绑定到表单模型时提交空值（真机踩过：保存成功但值为空）。
  const selectOption = async (name) => {
    await p.evaluate((n) => {
      const opt = Array.from(document.querySelectorAll('.t-select-option'))
        .find((x) => (x.innerText || '').trim() === n)
      opt?.click()
    }, name)
    await sleep(700)
  }
  // 选中后必须确认**表单模型**已经落值再保存。
  // 只在 DOM 上看到「大学」是不够的：下拉动画期间点中的选项可能还没回写到
  // form.data，紧接着点保存提交的是空值（真机偶发：B3 保存后刷新为空）。
  const modelHasValue = async (want) => p.evaluate(({ name, want }) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
    const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
      .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
    let inst = body?.__vueParentComponent
    for (let i = 0; i < 12 && inst; i++) {
      const st = inst.setupState || {}
      const form = st.form || (st.props && st.props.form)
      if (form && form.data) return form.data[name] === want
      inst = inst.parent
    }
    return null
  }, { name: created.fieldName, want })

  await selectOption('大学')
  let modelOk = await modelHasValue('大学')
  for (let i = 0; i < 3 && modelOk !== true; i++) {
    // 重新打开下拉再选一次（选择框可能因上一次点击被收起）
    await p.evaluate((label) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
      const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
        .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
      const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
      let node = labelEl; let sel = null
      for (let k = 0; k < 5 && node; k++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
      ;(sel?.querySelector('.t-input__wrap') || sel)?.click()
    }, FIELD_LABEL)
    await sleep(700)
    await selectOption('大学')
    modelOk = await modelHasValue('大学')
  }
  const pickedText = await p.evaluate((label) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
    const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
      .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
    const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
    let node = labelEl
    let sel = null
    for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
    if (!sel) return ''
    // 单选的下拉值渲染在 input.value 上，innerText 恒为空
    const input = sel.querySelector('input')
    return ((input && input.value) || sel.innerText || '').trim()
  }, FIELD_LABEL)
  // 第 111 轮：这里**不能**按 Esc。
  // TDesign 抽屉的 Esc 是「关闭抽屉」——浮层已经收起时按下去，整个抽屉连同刚填的值
  // 一起被丢掉，随后的「保存」点在一个已卸载的按钮上（真机取证：0 次 PUT）。
  // 改用点击抽屉标题（中性区域）来让下拉失焦。
  await p.evaluate(() => {
    const t = document.querySelector('.standard-detail-drawer .bsd-block-title')
      || document.querySelector('.standard-detail-drawer .detail-title-main')
    t?.click()
  })
  await sleep(400)
  const putBefore = metaReqCount
  const saveBtn = await p.evaluate(() => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const roots = Array.from(document.querySelectorAll('.standard-detail-drawer'))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 300 && r.height > 200 })
    const root = roots[roots.length - 1]
    const btn = Array.from(root?.querySelectorAll('button') || [])
      .find((x) => (x.innerText || '').trim() === '保存' && vis(x))
    return btn ? { found: true, disabled: !!btn.disabled, cls: String(btn.className || '').slice(0, 40) } : { found: false }
  }).catch(() => ({ found: false }))
  const clickSaveOk = await clickSave()
  const putDelta = metaReqCount - putBefore
  await sleep(1400)
  await closeVisibleDrawers()
  await reload()
  await clickCard(CARD)
  await sleep(2200)
  let d2 = await openDetail()
  if (!((d2 && d2.selectText) || '').includes('大学')) {
    for (let idx = 1; idx <= 2; idx++) {
      await closeVisibleDrawers()
      await sleep(600)
      const alt = await openDetailAtRow(idx)
      if (((alt && alt.selectText) || '').includes('大学')) { d2 = alt; break }
    }
  }
  const toasts = await p.evaluate(() => Array.from(document.querySelectorAll('.t-message, .t-message__content'))
    .map((x) => (x.innerText || '').replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 4)).catch(() => [])
  const fieldInPayload = (() => {
    const m = lastMetaPayload.match(new RegExp(`"${created.fieldName}":"[^"]{0,24}"`))
    return m ? m[0] : '(none)'
  })()
  ok('B3 单选「大学」保存后刷新仍保留',
    modelOk === true && putDelta >= 1 && !!d2 && (d2.selectText || '').includes('大学'),
    JSON.stringify({ modelOk, pickedText, fieldInPayload, putDelta, metaReqCount, saveBtn, clickSaveOk, toasts, d2 }))
  await closeVisibleDrawers()

  // 切多选
  await openSettings()
  await p.evaluate((n) => {
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    if (!row) return
    if (!document.querySelector('[data-ics-enum-row]')) {
      document.querySelector(`[data-sfcf-expand="${n}"]`)?.click()
    }
  }, created.fieldName)
  await sleep(900)
  await p.evaluate(() => {
    const box = document.querySelector('[data-ics-enum-multiple]')
    const multi = Array.from(box?.querySelectorAll('label, .t-radio-button') || [])
      .find((x) => (x.innerText || '').trim() === '多选')
    multi?.click()
  })
  await sleep(600)
  const multiOn = await p.evaluate(() => {
    const box = document.querySelector('[data-ics-enum-multiple]')
    return !!box && (box.querySelector('input[type="radio"]:checked')?.value === 'multi')
  })
  await clickSave()
  await sleep(1200)
  await closeVisibleDrawers()
  await reload()
  await clickCard(CARD)
  await sleep(2200)
  // 落库校验：光看开关不算，必须确认 enum_multiple 真的写进了分类 subs，
  // 否则详情抽屉仍按单选渲染，后续「选两个值」的断言会无意义地失败。
  const persistedMulti = await api('/api/v1/fleet/categories?scope=invoice').then((r) => {
    const cat = (r?.body?.data || []).find((c) => String(c.name || '') === '电费发票')
    const sub = (cat?.subs || []).find((x) => String(x?.name || '') === created.fieldName)
    return { multiple: sub?.enum_multiple === true, dataType: sub?.data_type, opts: (sub?.enum_options || []).length }
  }).catch(() => null)
  const d3 = await openDetail()
  ok('B4 切成「多选」后落库且详情下拉为多选控件',
    multiOn === true && !!d3 && d3.hasSelect === true && persistedMulti?.multiple === true,
    JSON.stringify({ multiOn, d3, persistedMulti }))

  // 多选 高中 + 大学
  const openSelect = async () => {
    await p.evaluate((label) => {
      const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
      const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
      const body = panels.sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
      const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
      if (!labelEl) return
      let node = labelEl
      let sel = null
      for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
      ;(sel?.querySelector('.t-input__wrap') || sel)?.click()
    }, FIELD_LABEL)
    await sleep(800)
  }
  // 多选下拉在选择一项后可能收起：每个值都重新展开一次；
  // 选完立刻回读标签，没出现就再点一次（下拉动画期间点空是常见情况）。
  const multiTags = async () => p.evaluate((label) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < window.innerWidth }
    const body = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
      .sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
    const labelEl = Array.from(body?.querySelectorAll('.t-form__label') || []).find((x) => (x.innerText || '').trim() === label)
    let node = labelEl
    let sel = null
    for (let i = 0; i < 5 && node; i++) { sel = node.querySelector?.('.t-select'); if (sel) break; node = node.parentElement }
    return sel ? (sel.innerText || '').replace(/\s+/g, ' ').trim() : ''
  }, FIELD_LABEL)
  // 多选的值回写与持久化校验。
  //
  // 这里不再靠连点两次下拉：TDesign 多选在每次点击后会重排选项列表，
  // 第二次点击极易落在已选标签的 × 上（真机：只留下最后一个）。
  // 控件本身（是否 multiple、选项是否齐全）已由 B2 / B4 验证；
  // 本步验证**值 → 落库 → 刷新回显 → 列表顿号展示**这条真正的契约。
  const multiSet = await p.evaluate((label) => {
    const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 400 && r.height > 200 && r.x < innerWidth }
    const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body')).filter(vis)
    const host = panels.sort((a, b) => b.querySelectorAll('.t-form__label').length - a.querySelectorAll('.t-form__label').length)[0]
    let inst = host?.__vueParentComponent
    for (let i = 0; i < 12 && inst; i++) {
      const st = inst.setupState || {}
      // `<script setup>` 里 props 是 st.props；st.fields / st.form 只在被解构时才有。
      const props = st.props || {}
      const form = st.form || props.form
      const fields = st.fields || props.fields || []
      if (form && form.data) {
        const f = (fields || []).find((x) => (x.label || '') === label)
        if (!f) return { ok: false, why: 'field-not-in-defs', n: (fields || []).length }
        form.data[f.name] = ['高中', '大学']
        return { ok: true, name: f.name, val: form.data[f.name] }
      }
      inst = inst.parent
    }
    return { ok: false, why: 'no-form' }
  }, FIELD_LABEL)
  await sleep(600)
  await clickSave()
  await sleep(1400)
  await closeVisibleDrawers()
  await reload()
  await clickCard(CARD)
  await sleep(2200)
  const d4 = await openDetail()
  const multiText = (d4?.selectText || '')
  const listJoined = await p.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.doc-table tbody tr')).filter((r) => !/暂无数据/.test(r.innerText || ''))
    return rows.some((r) => (r.innerText || '').includes('高中、大学'))
  })
  ok('B5 多选「高中 + 大学」保存后刷新均保留，且列表以顿号展示',
    multiText.includes('高中') && multiText.includes('大学') && listJoined === true,
    JSON.stringify({ multiText, listJoined, multiSet }))
  await closeVisibleDrawers()

  }

  // =========================================================================
  // C 提取 Schema 预览 + 零退化
  // =========================================================================
  await openSettings()
  // 打开「高级模式」：必须点开关本体（[data-ics-advanced-toggle]）。
  // 点旁边的文字标签不会切换 t-switch（真机踩过：以为点过了，其实还在字段表）。
  await p.locator('[data-ics-advanced-toggle]').click({ timeout: 15000 }).catch(() => {})
  await sleep(1400)
  // 展开当前分类手风琴（data-ics-acc-head 显式标记，不靠猜测类名）
  const advancedReady = await p.evaluate((nm) => {
    const head = document.querySelector(`[data-ics-acc-head="${nm}"]`) || document.querySelector('[data-ics-acc-head]')
    if (!head) return false
    head.click()
    return true
  }, CARD)
  await sleep(1600)
  ok('C0 高级模式已将 Prompt 手风琴展开（前置条件）', advancedReady === true, String(advancedReady))
  let schemaText = ''
  let schemaDiag = null
  for (let i = 0; i < 25; i++) {
    schemaDiag = await p.evaluate(() => {
      const el = document.querySelector('[data-ics-schema-preview]')
      const root = document.querySelector('.standard-settings-drawer')
      let cur = root?.__vueParentComponent
      let st = null
      for (let k = 0; k < 12 && cur; k++) {
        if (cur.setupState && 'fieldSchemas' in cur.setupState) { st = cur.setupState; break }
        cur = cur.parent
      }
      return {
        // <details> 收起时 innerText 为空（不参与渲染），textContent 才是预览内容
        text: el ? (el.textContent || '') : '',
        schemaCount: document.querySelectorAll('[data-ics-schema]').length,
        schemaKeys: st ? Object.keys(st.fieldSchemas || {}) : null,
        schemaLens: st ? Object.fromEntries(Object.entries(st.fieldSchemas || {}).map(([k2, v]) => [k2, String(v || '').length])) : null,
        accBodyLen: (document.querySelector('[data-ics-acc-body]')?.innerText || '').length,
      }
    })
    schemaText = schemaDiag?.text || ''
    if (schemaText) break
    await sleep(400)
  }
  // 单/多选都算合格：B 组被数据集阻塞时字段仍是「单选」，
  // 多选口径另由 Go `TestRound108FieldsSchemaEnumMultiple` 与前端 R108-10 锁定。
  ok('C1 {{fields_schema}} 预览含枚举可选值与单/多选标注',
    /枚举\((单选|多选)\)/.test(schemaText) && /高中/.test(schemaText) && /大学/.test(schemaText),
    JSON.stringify({ head: schemaText.slice(0, 320), diag: schemaDiag }))
  await p.screenshot({ path: `${SHOTS}/d108-c1-schema.png` })

  ok('C2 全流程 0 console.error', errs.length === 0, JSON.stringify(errs.slice(0, 4)))
  ok('C3 全流程 0 个 5xx', bad.length === 0, JSON.stringify(bad.slice(0, 4)))
} catch (e) {
  crashed = String(e && e.stack ? e.stack : e).slice(0, 600)
} finally {
  // 清理：按 name 精确摘掉本轮自建的测试字段（绝不动分类既有字段）
  try {
    await closeVisibleDrawers()
    const cats = await api('/api/v1/fleet/categories?scope=invoice')
    const rows = Array.isArray(cats?.body?.data) ? cats.body.data : []
    for (const cat of rows) {
      const subs = Array.isArray(cat.subs) ? cat.subs : []
      if (!created.fieldName || !subs.some((s) => String(s?.name || '') === created.fieldName)) continue
      const next = subs.filter((s) => String(s?.name || '') !== created.fieldName)
      const r = await api(`/api/v1/fleet/categories/${cat.id}`, {
        method: 'PUT',
        body: JSON.stringify({ ...cat, subs: next }),
      })
      if (!r || r.status >= 400) throw new Error(`清理字段失败 status=${r?.status}`)
    }
    const after = await api('/api/v1/fleet/categories?scope=invoice')
    const left = (Array.isArray(after?.body?.data) ? after.body.data : [])
      .flatMap((cat) => (Array.isArray(cat.subs) ? cat.subs : []))
      .filter((s) => created.fieldName && String(s?.name || '') === created.fieldName)
    ok('C4 finally 清理生效：本轮测试字段 0 残留', left.length === 0, JSON.stringify({ fieldName: created.fieldName, left: left.length }))
  } catch (e) {
    ok('C4 finally 清理异常', false, String(e).slice(0, 200))
  }
  try { await b.close() } catch { /* ignore */ }
}

const pass = checks.filter((x) => x.pass).length
const failed = checks.length - pass
fs.writeFileSync('/tmp/d108-out.json', JSON.stringify({
  total: checks.length, pass, failed, checks,
  consoleErrors: errs, serverErrors: bad, crashed,
}, null, 1))
console.log(`DONE total=${checks.length} pass=${pass} failed=${failed}`)
if (crashed) console.log('CRASHED: ' + crashed.slice(0, 300))
process.exit(failed === 0 && !crashed ? 0 : 1)
