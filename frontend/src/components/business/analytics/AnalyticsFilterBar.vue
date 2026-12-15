<!--
  一体化工具栏（第 117-B7 轮：视角选择并入工具栏，顶部只剩两层）。

  ============================ 这一轮的结构变化 ============================

  第 117-B5/B6 的顶部是三层：视角胶囊行 → 4 张小卡 → 筛选栏。
  真机反馈的三条问题都指向同一件事：**顶部太厚**。

    · 「视角胶囊」与「筛选控件」本来就是同一类东西（都在决定「看什么」），
      分成两行后中间还隔着 4 张卡，用户改视角要先往上找；
    · 胶囊条占 32px 高度却只放 4 个一级 + 若干子分类，横排一多就要横向滚动；
    · 右侧 4 个按钮里「AI 规划」「导出」是与「读图」无关的动作，
      却与筛选控件挤在一起，视觉重心被拉向右侧。

  现在合并为**两层**：
    · 第 1 层：4 张指标小卡（AnalyticsMetricStrip）
    · 第 2 层：本文件 —— 左「视角分组下拉 + 粒度 + 年份 + 同比 + 口径」，
      右「打印 + 生成报告」

  ============================ 视角为什么用「分组下拉」 ============================

  视角是一棵**两级树**（一级业务卡 → 子分类）。胶囊条把树摊平，
  子分类一多就溢出；下拉天生能表达层级，且选中态只有一个（胶囊条会出现
  「一级高亮 + 二级高亮」两处同时亮，语义模糊）。

  三条硬约束：
    ① `clearable: false` —— 没有「不选视角」这个状态，清空只会让整页无数据；
    ② 严格保留后端 `scopes` 顺序，前端绝不按金额重排；
    ③ 单子分类卡片（如「通行费发票」）只出现一个选项，点它即落到该子分类 ——
       否则会出现「卡片 → 唯一子分类」两层同名选项，选了没变化，像坏了。

  ============================ §10 唯一实心绿底 ============================

  `生成报告` 承担唯一主按钮（`theme="primary"`），`打印` 为描边按钮。
  `AI 规划` 与 `导出` 已下线：前者依赖 AI 规划链路（问数条已移除），
  后者与「打印 / 生成报告」共用同一份对比表数据，三个出口并存只会让用户犹豫。
-->
<template>
  <div class="fb" data-analytics-filter-bar>
    <div class="fb__left">
      <!--
        视角分组下拉（第 117-B7 轮）。

        `isAnalyticCard`：`历史记录` 是业务操作卡（上传历史 + 失败重试），
        没有任何可分析数据（实测 invoice_count = 0）。放进视角下拉会让人
        选进去看到一屏空图，所以在这里过滤掉。
      -->
      <!--
        视角分组下拉（第 117-B7 轮）。

        用 `:options` 数组而不是 `<t-option>` 插槽：TDesign 内部收集插槽时
        会**先收 OptionGroup 再收 Option**，插槽写法下「全局总览」会掉到
        列表最末尾（与「全局在最前」的阅读顺序相反）。options 数组保序，
        可以把「全局总览」放第一位、后面按后端顺序跟分组。
      -->
      <t-select
        :value="activeScopeKey" :options="scopeOptions" :loading="scopesLoading"
        size="small" class="fb__scope" :clearable="false"
        data-analytics-scope-select
        @change="onScope"
      />

      <span class="fb__divider" aria-hidden="true" />

      <t-radio-group
        :value="granularity" variant="default-filled" size="small"
        data-analytics-granularity @change="onGranularity"
      >
        <t-radio-button value="month">按月</t-radio-button>
        <t-radio-button value="quarter">按季</t-radio-button>
        <t-radio-button value="half_year">半年</t-radio-button>
        <t-radio-button value="year">按年</t-radio-button>
      </t-radio-group>

      <t-select
        :value="year" :options="yearSelectOptions" size="small" class="fb__year"
        :clearable="false" data-analytics-year @change="onYear"
      />

      <label class="fb__switch" title="叠加去年同期数据">
        <t-switch :value="comparePrevYear" size="small" data-analytics-compare @change="onCompare" />
        <span class="fb__switch-label">同比</span>
      </label>

      <t-radio-group
        :value="basis" variant="default-filled" size="small"
        data-analytics-basis @change="onBasis"
      >
        <t-radio-button value="total">价税合计</t-radio-button>
        <t-radio-button value="amount">不含税</t-radio-button>
      </t-radio-group>
    </div>

    <div class="fb__right">
      <t-button size="small" variant="outline" data-analytics-print @click="emit('print')">
        <template #icon><t-icon name="print" size="14px" /></template>
        打印
      </t-button>
      <t-button
        size="small" theme="primary" variant="base" :loading="reporting"
        data-analytics-report @click="emit('report')"
      >
        <template #icon><t-icon name="file" size="14px" /></template>
        生成报告
      </t-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type {
  AnalyticsBasis,
  AnalyticsGranularity,
  AnalyticsScopeNode,
} from '@/api/invoice-analytics'

const props = withDefaults(defineProps<{
  /** 视角树根节点（后端 `scopes[0]`）；其 children 即一级业务卡。 */
  scopeRoot?: AnalyticsScopeNode | null
  activeScopeKey: string
  scopesLoading?: boolean
  granularity: AnalyticsGranularity
  year: number
  yearOptions: number[]
  basis: AnalyticsBasis
  comparePrevYear: boolean
  reporting?: boolean
}>(), {
  scopeRoot: null,
  scopesLoading: false,
  reporting: false,
})

const emit = defineEmits<{
  (e: 'select-scope', key: string): void
  (e: 'change-granularity', value: AnalyticsGranularity): void
  (e: 'change-year', value: number): void
  (e: 'change-basis', value: AnalyticsBasis): void
  (e: 'change-compare', value: boolean): void
  (e: 'print'): void
  (e: 'report'): void
}>()

/**
 * 非分析卡片（不进视角下拉）。
 *
 * 与旧 `AnalyticsScopeBar` 同一份判据：`历史记录` 是业务操作卡
 * （上传历史 + 失败重试），没有任何可分析数据（实测 invoice_count = 0）。
 */
const NON_ANALYTIC_KEYS = new Set(['history', 'card:invoice-card-history', 'module:history'])

function isAnalyticCard(node: AnalyticsScopeNode): boolean {
  if (NON_ANALYTIC_KEYS.has(node.key)) return false
  if (/历史记录/.test(node.label || '')) return false
  return true
}

interface ScopeOption { label: string; value: string }
interface ScopeOptionGroup { group: string; children: ScopeOption[] }

/**
 * 视角选项（严格保序，第一项恒为「全局总览」）。
 *
 * 规则：
 *   · 子分类 ≥ 2 的一级卡 → 一个分组，组名 = 卡名；组内第一项是「整卡」，
 *     标签写成 `全部{卡名}`（下拉收起时显示的就是它，必须自解释 ——
 *     只写「全部」看不出全的是哪个）；
 *   · 子分类 ≤ 1 的一级卡 → 直接出一个选项（用子分类自己的 key 与名字），
 *     不建分组：单子分类卡片若「组名 + 同名选项」会出现两层同名条目。
 */
const scopeOptions = computed<(ScopeOption | ScopeOptionGroup)[]>(() => {
  const out: (ScopeOption | ScopeOptionGroup)[] = [{ label: '全局总览', value: 'module:all' }]
  const root = props.scopeRoot
  if (!root) return out
  const cards = (root.children || []).filter(isAnalyticCard)
  for (const card of cards) {
    const kids = (card.children || []).filter(isAnalyticCard)
    if (kids.length <= 1) {
      // 单子分类：直接落到子分类（与 useAnalyticsWorkspace 的直通规则一致）
      const only = kids[0]
      out.push({ label: only?.label || card.label, value: only?.key || card.key })
      continue
    }
    out.push({
      group: card.label,
      children: [
        { label: `全部${card.label}`, value: card.key },
        ...kids.map((k) => ({ label: k.label, value: k.key })),
      ],
    })
  }
  return out
})

const yearSelectOptions = computed(() =>
  props.yearOptions.map((y) => ({ label: `${y} 年`, value: y })),
)

function onScope(v: any) {
  const key = String(v ?? '').trim()
  if (key) emit('select-scope', key)
}

function onGranularity(v: any) {
  emit('change-granularity', String(v) as AnalyticsGranularity)
}

function onYear(v: any) {
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) emit('change-year', n)
}

function onBasis(v: any) {
  emit('change-basis', (String(v) === 'amount' ? 'amount' : 'total') as AnalyticsBasis)
}

function onCompare(v: any) {
  emit('change-compare', !!v)
}
</script>

<style scoped>
.fb {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 36px;
  min-height: 36px;
  min-width: 0;
}

.fb__left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.fb__scope { width: 136px; flex-shrink: 0; }
.fb__year { width: 92px; flex-shrink: 0; }
/* 视角与筛选之间的 1px 竖线：两组控件语义不同，靠线分组而不是靠间距 */
.fb__divider {
  flex-shrink: 0;
  width: 1px;
  height: 16px;
  background: var(--td-component-stroke);
}
.fb__switch {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
  cursor: pointer;
}
.fb__switch-label {
  font-size: var(--app-text-sm);
  line-height: 1;
  color: var(--td-text-color-secondary);
  white-space: nowrap;
}
.fb__right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

/* 1280 窄屏：收紧间距，保证不溢出 */
@media (max-width: 1320px) {
  .fb__left { gap: 6px; }
  .fb__right { gap: 6px; }
  .fb__scope { width: 124px; }
}
</style>
