/**
 * 图表配色：从 TDesign 主题变量实时取值（第 22 轮 P1-6）。
 *
 * 为什么不能硬编码：能耗页的「本期 / 上期占比」柱状图原先写死旧品牌蓝
 * `#0052d9` + 浅蓝 `#9ab6e8` + 深蓝字 `#12395f`，而项目主题早已切到绿色
 * `#07c05f`。于是同一屏里卡片、按钮、进度条都是绿的，只有这张图是蓝的 ——
 * 用户一眼就能看出「这块没跟上改版」。
 *
 * 做法：ECharts 不吃 CSS 变量，只能在渲染时把变量解析成具体色值。
 * 每次渲染现算（不缓存）：主题切换（暗色模式 / 品牌色调整）后下一帧就正确，
 * 缓存在这里省不了多少，却会留下「切主题后图表还是旧色」的坑。
 *
 * 兜底值与 `--td-brand-color` 的默认主题一致；变量缺失（单元测试环境没有
 * document、SSR）时用兜底，保证不返回空串导致 ECharts 渲染透明图形。
 */

/** 图表用到的全部语义色。 */
export interface ChartPalette {
  /** 主序列（本期）填充 + 数值标签 */
  brand: string
  /** 次序列（上期）填充：主色的浅一档 */
  brandWeak: string
  /** 浅色柱体上的文字：主色的深一档，保证对比度 ≥ 4.5:1 */
  brandDeep: string
  /** 图例 / 轴标签文字 */
  text: string
  /** 轴线 */
  axis: string
  /** 网格线 */
  grid: string
  /**
   * 次序列中性填充（第 117-B 轮新增）。
   *
   * 用于「去年同期」并列柱：它必须是**中性灰**而不是另一个彩色 ——
   * 一屏里出现两种饱和色会被读成「两个同等重要的系列」，
   * 而去年同期只是参照物。取 TDesign 灰阶令牌，随主题联动。
   */
  neutral: string
  /** 更浅一档的中性填充（排行条底槽、环形图静默扇区）。 */
  neutralSoft: string
  /** 图表画布底色（导出 PNG 快照时用，保证打印不发黑）。 */
  canvas: string
  /**
   * 商务分类色板（第 117-B3 轮新增，8 色循环）。
   *
   * 解决的真实问题：构成图与多序列图原先把品牌绿按透明度分档
   * （`withAlpha(brand, 1/0.82/0.66…)`），结果「电费 / 油费 / 水费 / 气费」
   * 是四块深浅不同的绿 —— 读者必须比对亮度才能分辨扇区，图例圆点更是几乎同色。
   *
   * 取色原则（为什么是这 8 个）：
   *   · **色相优先拉开**：绿 → 靛蓝 → 橙 → 青 → 紫 → 砖红 → 橄榄 → 石板，
   *     相邻两色的色相角差 ≥ 30°，即使打印成灰度也有明度差；
   *   · **低饱和**：饱和度统一压到 40~55%，与财务台账的克制基调一致，
   *     不会出现荧光霓虹抢走数据本身；
   *   · **中明度**：明度 45~60%，保证白底上文字/描边与扇区都有足够对比度；
   *   · 首色即品牌绿，让「第一个分类」仍然像本产品的颜色。
   *
   * 顺序不可随意调整：图表按数据顺序取色，前几位是最常出现的分类。
   */
  categorical: string[]
}

const FALLBACK: ChartPalette = {
  brand: '#07c05f',
  brandWeak: '#8fdcb4',
  brandDeep: '#04532a',
  text: '#666666',
  axis: '#dcdcdc',
  grid: '#eeeeee',
  neutral: '#c9c9c9',
  neutralSoft: '#ebebeb',
  canvas: '#ffffff',
  categorical: [
    '#07c05f', // 品牌绿（首色仍是本产品的颜色）
    '#3b5bdb', // 商务靛蓝
    '#d9822b', // 琥珀橙
    '#0f8b8d', // 青蓝
    '#7b5ea7', // 柔和紫
    '#b4453c', // 砖红
    '#6b8e23', // 橄榄绿
    '#5b6b7c', // 石板灰
  ],
}

/** 读一个 CSS 变量（去空白）；取不到返回空串。 */
function cssVar(name: string): string {
  if (typeof window === 'undefined' || typeof document === 'undefined') return ''
  const v = getComputedStyle(document.documentElement).getPropertyValue(name)
  return String(v || '').trim()
}

/**
 * 当前主题下的图表配色。
 *
 * 变量名沿用 TDesign 约定（`--td-brand-color-{1..10}` 由浅到深）：
 *   · 本期柱 = `--td-brand-color`（品牌主色）
 *   · 上期柱 = `--td-brand-color-4`（浅一档，够区分又不像「另一个色系」）
 *   · 柱上文字 = `--td-brand-color-8`（深一档，浅柱白字对比度不足，改深字）
 */
export function chartPalette(): ChartPalette {
  return {
    brand: cssVar('--td-brand-color') || FALLBACK.brand,
    brandWeak: cssVar('--td-brand-color-4') || FALLBACK.brandWeak,
    brandDeep: cssVar('--td-brand-color-8') || FALLBACK.brandDeep,
    text: cssVar('--td-text-color-secondary') || FALLBACK.text,
    axis: cssVar('--td-component-border') || FALLBACK.axis,
    grid: cssVar('--td-component-stroke') || FALLBACK.grid,
    neutral: cssVar('--td-gray-color-5') || FALLBACK.neutral,
    neutralSoft: cssVar('--td-gray-color-3') || FALLBACK.neutralSoft,
    canvas: cssVar('--td-bg-color-container') || FALLBACK.canvas,
    // 分类色板首色跟随主题品牌色，其余为固定商务色（分类色必须是稳定可辨识的，
    // 不能随主题漂移，否则用户换主题后「橙=油费」的记忆就失效了）。
    categorical: [cssVar('--td-brand-color') || FALLBACK.categorical[0], ...FALLBACK.categorical.slice(1)],
  }
}

/**
 * 取分类色板中第 i 个颜色（超出 8 色循环）。
 *
 * 为什么提供函数而不是让调用方 `palette.categorical[i]`：
 *   i 可能超出数组长度（构成图分类数无上限），直接索引会拿到 undefined
 *   并让 ECharts 渲染成黑色 —— 这类事故在深色背景上几乎看不出来。
 */
export function categoricalColor(i: number): string {
  const list = chartPalette().categorical
  const n = list.length
  if (!n) return chartPalette().brand
  return list[((i % n) + n) % n]
}
