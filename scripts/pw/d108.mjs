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
const clickSave = async () => {
  const clicked = await p.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
      .filter((x) => (x.innerText || '').trim() === '保存')
      .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 0 && r.height > 0 })
    if (!btns.length) return false
    btns[0].click()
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

  // 列对齐：文案列对齐「字段」列、开关列对齐主行启用开关列
  const geo = await p.evaluate((n) => {
    const row = document.querySelector(`[data-sfcf-field="${n}"]`)
    const enumRow = document.querySelector('[data-ics-enum-row]')
    if (!row || !enumRow) return null
    const nameCell = row.querySelector('.sfcf-name-cell')
    const sws = row.querySelectorAll('.sfcf-swcell')
    const label = enumRow.querySelector('.ics-enum-label')
    const sw = enumRow.querySelector('.ics-enum-swcell')
    const del = enumRow.querySelector('.ics-enum-del')
    const mainOp = row.querySelector('.sfcf-op')
    if (!nameCell || !sws.length || !label || !sw || !del || !mainOp) return null
    const L = (el) => Math.round(el.getBoundingClientRect().left)
    const C = (el) => { const r = el.getBoundingClientRect(); return Math.round(r.left + r.width / 2) }
    return {
      nameGap: Math.abs(L(label) - L(nameCell)),
      switchGap: Math.abs(L(sw) - L(sws[sws.length - 1])),
      // 操作列比中心：主行 .sfcf-op 是整列容器，枚举行是列内居中的 24px 图标按钮，
      // 比左缘会差出半个列宽（22px），比中心才是「视觉是否落在同一条竖线上」。
      opGap: Math.abs(C(del) - C(mainOp)),
    }
  }, created.fieldName)
  ok('A4 枚举选项行与主字段行三列像素级对齐（文案 / 开关 / 操作中心 ≤3px）',
    !!geo && geo.nameGap <= 3 && geo.switchGap <= 3 && geo.opGap <= 3,
    JSON.stringify(geo))


  const singleChecked = await p.evaluate(() => {
    const box = document.querySelector('[data-ics-enum-multiple]')
    if (!box) return null
    const inputs = Array.from(box.querySelectorAll('input[type="radio"]'))
    const hit = inputs.find((x) => x.checked || x.closest('.t-is-checked'))
    return hit ? (hit.value || '') : ''
  })
  ok('A6 默认模式为「单选」', singleChecked === 'single', JSON.stringify({ singleChecked }))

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
      found = await p.evaluate((label) => {
        // 只认**真正可见**的面板：页面常驻若干隐藏抽屉外壳（宽高都在、但不可见），
        // 取第一个会把隐藏壳当成详情 → 表单 0 项、标签全空。
        const vis = (el) => {
          if (!el) return false
          const r = el.getBoundingClientRect()
          if (r.width < 400 || r.height < 200 || r.x >= window.innerWidth) return false
          try { return el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) } catch { return true }
        }
        const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body'))
          .filter(vis)
          .sort((a, b) => b.querySelectorAll('.t-form-item').length - a.querySelectorAll('.t-form-item').length)
        if (!panels.length) return null
        const body = panels[0]
        // 字段行是 t-form-item，标签是其中的 .t-form__label
        const item = Array.from(body.querySelectorAll('.t-form-item'))
          .find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === label)
        const sel = item ? item.querySelector('.t-select') : null
        return {
          hasDetail: true,
          hasField: !!item,
          hasSelect: !!sel,
          selectText: sel ? (sel.innerText || '').replace(/\s+/g, ' ').trim() : '',
          // 诊断用：抽屉里实际渲染了哪些字段标签（定位「字段没进来」是分类还是过滤问题）
          labels: Array.from(body.querySelectorAll('.t-form__label')).map((x) => (x.innerText || '').trim()).slice(0, 24),
        }
      }, FIELD_LABEL)
      if (found && found.hasField) break
    }
    return found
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
    const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body'))
      .filter((x) => x.getBoundingClientRect().width > 200)
    const item = Array.from(panels[0]?.querySelectorAll('.t-form-item') || [])
      .find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === label)
    const sel = item?.querySelector('.t-select')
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

  await p.evaluate(() => {
    const opt = Array.from(document.querySelectorAll('.t-select-option'))
      .find((x) => (x.innerText || '').trim() === '大学')
    opt?.click()
  })
  await sleep(800)
  await clickSave()
  await sleep(1200)
  await closeVisibleDrawers()
  await reload()
  await clickCard(CARD)
  await sleep(2000)
  const d2 = await openDetail()
  ok('B3 单选「大学」保存后刷新仍保留',
    !!d2 && (d2.selectText || '').includes('大学'), JSON.stringify(d2))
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
  const d3 = await openDetail()
  ok('B4 切成「多选」后详情下拉为多选控件', multiOn === true && !!d3 && d3.hasSelect === true,
    JSON.stringify({ multiOn, d3 }))

  // 多选 高中 + 大学
  await p.evaluate((label) => {
    const panels = Array.from(document.querySelectorAll('.standard-detail-drawer, .bsd-body'))
      .filter((x) => x.getBoundingClientRect().width > 200)
    const item = Array.from(panels[0]?.querySelectorAll('.t-form-item') || [])
      .find((x) => (x.querySelector('.t-form__label')?.innerText || '').trim() === label)
    const sel = item?.querySelector('.t-select')
    ;(sel?.querySelector('.t-input__wrap') || sel)?.click()
  }, FIELD_LABEL)
  await sleep(900)
  for (const name of ['高中', '大学']) {
    await p.evaluate((n) => {
      const opt = Array.from(document.querySelectorAll('.t-select-option'))
        .find((x) => (x.innerText || '').trim() === n)
      opt?.click()
    }, name)
    await sleep(450)
  }
  await p.keyboard.press('Escape')
  await sleep(500)
  await clickSave()
  await sleep(1400)
  await closeVisibleDrawers()
  await reload()
  await clickCard(CARD)
  await sleep(2200)
  const d4 = await openDetail()
  const multiText = (d4?.selectText || '')
  ok('B5 多选「高中 + 大学」保存后刷新均保留',
    multiText.includes('高中') && multiText.includes('大学'), JSON.stringify({ multiText }))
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
