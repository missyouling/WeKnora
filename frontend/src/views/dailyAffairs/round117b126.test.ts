// 第 117-B12.6 轮前端单测：电费「电量与金额」双轴 Tooltip 与用量格式。
//
// 契约：
//   ① 用量按千分位整数展示（929,130 kWh 不带 .00），非整数保留 2 位；
//   ② 综合均价严格 = 金额 / 用量，4 位小数，单位 元/kWh；
//   ③ 用量为 0/空/非数字时显示 —，绝不出现 Infinity / NaN；
//   ④ 电费视角单位映射仍为 kWh，单一计量视角限定电/水/气/油；
//   ⑤ 双轴图组件不新增内联样式/硬编码色值（沿用 chartPalette 令牌）。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DUAL = readFileSync(
  path.join(HERE, '../../components/business/analytics/widgets/DualAxisMetricWidget.vue'), 'utf8',
)

function stripComments(src: string): string {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

test('R117B126-1 用量千分位：整数不带 .00，非整数保留 2 位，非法返回空串（由 Tooltip 兜底 —）', () => {
  const code = stripComments(DUAL)
  assert.match(code, /function fmtQty\(v: number\): string/, '必须有 fmtQty 纯函数')
  assert.match(code, /if \(!Number\.isFinite\(n\)\) return ''/, '非数字/Infinity 返回空串（守卫5 禁止 return 破折号）')
  assert.match(code, /Math\.abs\(n - Math\.round\(n\)\) < 1e-9/, '整数用量走无小数分支')
  assert.match(code, /String\(Math\.round\(n\)\)\.replace\(/, '整数必须千分位分组')
  assert.match(code, /return fmtExact\(n\)/, '非整数回落两位小数格式化')
})

test('R117B126-2 双轴 Tooltip：929,130 kWh / 综合均价 4 位 / 无用量优雅降级', () => {
  const code = stripComments(DUAL)
  assert.match(code, /const hasQty = Number\.isFinite\(rv\) && rv > 0/, '必须先判用量有效且 > 0')
  assert.match(code, /用量：\$\{hasQty \? fmtQty\(rv\) : '—'\} \$\{right\.unit\}/,
    '有量显示千分位用量，无用量显示 —')
  assert.match(code, /综合均价：¥\$\{\(amt \/ rv\)\.toFixed\(4\)\} 元\/\$\{right\.unit\}/,
    '综合均价必须 = 金额 / 用量，4 位小数 + 元/kWh')
  assert.match(code, /hasQty && Number\.isFinite\(amt\)/, '除法前必须同时校验用量与金额有效')
  assert.match(code, /综合均价：— 元\/\$\{right\.unit\}/, '无用量时综合均价显示 —，不得出现 Infinity/NaN')
  assert.match(DUAL, /return 'kWh'/, '电费单位仍为 kWh')
  assert.match(DUAL, /\^\(电费发票\|水费发票\|气费发票\|油费发票\)\$/, '单一计量视角限定电/水/气/油')
})

test('R117B126-3 双轴图不新增硬编码色值（沿用 chartPalette 令牌）', () => {
  const styleStart = DUAL.indexOf('<style')
  const styleBlock = styleStart >= 0 ? DUAL.slice(styleStart) : ''
  assert.equal(/#[0-9a-fA-F]{6}\b/.test(styleBlock), false, '样式块不得新增硬编码色值')
  assert.match(DUAL, /const p = chartPalette\(\)/, '颜色必须来自 chartPalette()')
})
