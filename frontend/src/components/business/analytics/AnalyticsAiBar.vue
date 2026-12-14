<!--
  AI 问数探索条 + 临时分析卡片（第 117-C 轮）。

  形态定版：**40px 单行白底问数条 + 可展开的临时分析卡**。

  三条设计决定：
    ① 问数条只有 40px，压在指标条正下方：它不是页面主角，而是「一条问题入口」。
       旧设想做成大搜索框会再吃掉 80px，主图又要滚出首屏。
    ② 推荐胶囊直接取后端 `recommended_questions`，随视角实时切换 ——
       这样「能问什么」由数据本身决定，不靠运营预置话术。
    ③ 临时卡片**不打断下方蓝图画布**：它在问数条下方就地展开，
       关掉即消失；觉得有用再「固定到当前视角」沉淀进看板。

  铁律：本组件不画图、不算钱。图表由 `AnalyticsWidgetHost` 渲染，
  数字与结论全部来自后端（AI 定方案、SQL 算真账）。
-->
<template>
  <div class="aib">
    <!-- 问数条 -->
    <div class="aib__bar" data-analytics-ai-bar>
      <t-icon name="chat" size="16px" class="aib__icon" />
      <input
        v-model="draft" class="aib__input" type="text" data-ai-input
        placeholder="输入问题分析数据，如：对比今年各季度费用走势"
        aria-label="输入问题分析数据" @keydown.enter.prevent="submit"
      />
      <t-button
        size="small" variant="text" :loading="asking" data-ai-submit
        :disabled="!draft.trim()" @click="submit"
      >分析</t-button>
      <span class="aib__divider" aria-hidden="true" />
      <button
        v-for="(q, i) in visibleQuestions" :key="q" type="button"
        class="aib__chip" :data-ai-chip="i" :title="q" @click="askQuestion(q)"
      >{{ chipText(q) }}</button>
    </div>

    <!--
      拦截态（第 117-B4 轮）：问题与发票分析无关时后端返回 supported=false，
      且 widget_spec / widget_data 都是 null。此时**绝不画图** ——
      画一个空图表框等于告诉用户「有数据但没画出来」，而事实是「这个问题不该问」。
      改为一条引导：说明能问什么，并把推荐问句顶到最前面。
    -->
    <section v-if="result && result.supported === false" class="aib__guard" data-ask-guard>
      <t-icon name="info-circle" size="16px" class="aib__guard-icon" />
      <div class="aib__guard-body">
        <p class="aib__guard-text" data-ask-guard-text>{{ result.answer_summary }}</p>
        <div v-if="guardHints.length" class="aib__guard-hints">
          <button
            v-for="(q, i) in guardHints" :key="q" type="button"
            class="aib__chip" :data-ai-guard-chip="i" :title="q" @click="askQuestion(q)"
          >{{ chipText(q) }}</button>
        </div>
      </div>
      <t-button size="small" variant="text" data-ask-guard-close @click="emit('close')">
        关闭
      </t-button>
    </section>

    <!-- 临时分析卡片：淡绿细描边表示「临时的」，与蓝图卡片区分 -->
    <section v-else-if="result && canRenderCard" class="aib__card" data-ask-card>
      <header class="aib__card-head">
        <h4 class="aib__card-title" data-ask-title>{{ result.suggested_title }}</h4>
        <span class="aib__badge" :class="{ 'is-ai': result.source === 'ai' }" data-ask-source>
          {{ result.source === 'ai' ? 'AI 生成' : '规则生成' }}
        </span>
        <span class="aib__card-question" :title="result.question">{{ result.question }}</span>
        <div class="aib__card-actions">
          <!--
            第 117-B5 轮：只保留「关闭」。
            移除「固定到当前视角」与「导出」的理由：
              · 固定：主画布已经有完整的蓝图 + 联动表，再钉一张临时卡
                会让画布底部多出一块来源不明的图；而且固定的卡片
                无法跟随问句语义（「4月和5月」钉成常驻卡没有意义）。
              · 导出：问数的结论只有一两句话 + 一张小图，
                导出价值远低于主画布的「导出对比表」；两个出口并存
                反而让用户犹豫「该用哪个」。
          -->
          <t-button size="small" variant="text" data-ask-close @click="emit('close')">关闭</t-button>
        </div>
      </header>

      <p class="aib__summary" data-ask-summary>{{ result.answer_summary }}</p>

      <!--
        按 display_mode 自适应渲染（第 117-B5 轮）：
          · text  —— 只给结论，不画图（问「4月和5月总税额」时用户要的是数字）；
          · table —— 结论 + 紧凑对比表（问「明细/清单」时）；
          · chart —— 结论 + 图表（问「走势/占比/排行」时）。
      -->
      <div v-if="displayMode === 'chart'" class="aib__chart" data-ask-chart>
        <AnalyticsWidgetHost
          :widget="result.widget_spec" :data="result.widget_data"
          :show-prev-year="showPrevYear" :hover-index="hoverIndex"
          :right-metric="rightMetric"
          @hover="(i: number) => emit('hover', i)" @leave="emit('leave')"
        />
      </div>

      <div v-else-if="displayMode === 'table' && result.table_data" class="aib__table" data-ask-table>
        <table class="aib__tbl">
          <thead>
            <tr>
              <th v-for="(c, i) in result.table_data.columns" :key="`h-${i}`"
                :class="{ 'is-num': i > 0 }">{{ c }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(row, ri) in result.table_data.rows" :key="`r-${ri}`">
              <td v-for="(cell, ci) in row" :key="`c-${ri}-${ci}`"
                :class="{ 'is-num': ci > 0 }">{{ cell }}</td>
            </tr>
          </tbody>
          <tfoot v-if="result.table_data.total_row?.length">
            <tr>
              <td v-for="(cell, ci) in result.table_data.total_row" :key="`t-${ci}`"
                :class="{ 'is-num': ci > 0 }">{{ cell }}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>

    <!-- 问数失败：一句可执行的说明，不弹 toast 打断阅读 -->
    <p v-else-if="error" class="aib__error" data-ask-error>{{ error }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AnalyticsAskResult } from '@/api/invoice-analytics'
import AnalyticsWidgetHost from './AnalyticsWidgetHost.vue'

const props = withDefaults(defineProps<{
  /** 当前视角的推荐问句（后端 recommended_questions）。 */
  questions: string[]
  result: AnalyticsAskResult | null
  asking?: boolean
  error?: string
  showPrevYear?: boolean
  hoverIndex?: number
}>(), {
  asking: false,
  error: '',
  showPrevYear: true,
  hoverIndex: -1,
})

const emit = defineEmits<{
  (e: 'ask', question: string): void
  (e: 'close'): void
  (e: 'hover', index: number): void
  (e: 'leave'): void
}>()

const draft = ref('')

/** 胶囊最多 3 条：多于此会把输入框挤到只剩一半宽。 */
const visibleQuestions = computed(() => (props.questions || []).slice(0, 3))

/** 拦截态里的引导问句：最多 3 条，与顶部胶囊同源（都来自后端 recommended_questions）。 */
const guardHints = computed(() => (props.questions || []).slice(0, 3))

/** 右轴指标（双轴积木用）：有量价按用量，只有单价按均价。 */
const rightMetric = computed<'quantity' | 'avg_unit_price'>(() => {
  const spec = props.result?.widget_spec
  if (!spec?.dual_axis) return 'quantity'
  return spec.dual_axis.right_metric === 'avg_unit_price' ? 'avg_unit_price' : 'quantity'
})

/**
 * 回答形态（第 117-B5 轮）。
 *
 * 后端 `display_mode` 决定渲染哪一块：
 *   · text  —— 只有结论（问数值）；
 *   · table —— 结论 + 明细表（问清单）；
 *   · chart —— 结论 + 图表（问走势/占比/排行）。
 * 缺省回落 chart：老响应没有该字段时保持旧行为（有图就画）。
 */
const displayMode = computed<'text' | 'table' | 'chart'>(() => {
  const m = props.result?.display_mode
  if (m === 'text' || m === 'table') return m
  return 'chart'
})

/**
 * 是否能渲染临时卡片。
 *
 * 三个条件缺一不可：有结果、未被门禁拦截、且声明与数据都在。
 * 拦截态走独立的引导区块（`.aib__guard`），绝不落进卡片分支 ——
 * 否则卡片头会显示一个标题、下面是一块空白图区，比不显示更让人困惑。
 *
 * 第 117-B5 轮：text / table 形态**不需要** widget_spec 与 widget_data
 * （用户问的是数字或清单，本来就没有图），因此判据按形态分支。
 */
const canRenderCard = computed(() => {
  const r = props.result
  if (!r) return false
  if (r.supported === false) return false
  const mode = r.display_mode
  if (mode === 'text') return true
  if (mode === 'table') return !!r.table_data
  return !!r.widget_spec && !!r.widget_data
})

/** 胶囊文本：去掉句末问号并截断，完整问句放 title。 */
function chipText(q: string): string {
  const clean = String(q || '').replace(/[？?。]+$/, '').trim()
  if (clean.length <= 14) return clean
  return `${clean.slice(0, 14)}…`
}

function submit() {
  const q = draft.value.trim()
  if (!q) return
  emit('ask', q)
}

function askQuestion(q: string) {
  emit('ask', q)
}
</script>

<style scoped>
.aib { display: flex; flex-direction: column; gap: 12px; }

/* 40px 单行：图标 / 输入 / 提交 / 分隔 / 胶囊 */
.aib__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 40px;
  min-height: 40px;
  padding: 0 12px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--td-radius-medium, 10px);
}
.aib__icon { flex-shrink: 0; color: var(--td-text-color-placeholder); }
.aib__input {
  flex: 1;
  min-width: 0;
  height: 28px;
  padding: 0 4px;
  font-size: 13px;
  color: var(--td-text-color-primary);
  background: transparent;
  border: 0;
  outline: none;
}
.aib__input::placeholder { color: var(--td-text-color-placeholder); }
.aib__input:focus-visible {
  outline: 2px solid var(--td-brand-color-3);
  outline-offset: 2px;
  border-radius: 4px;
}
.aib__divider {
  width: 1px;
  height: 16px;
  flex-shrink: 0;
  background: var(--td-component-stroke);
}
.aib__chip {
  flex-shrink: 0;
  max-width: 180px;
  padding: 2px 8px;
  font-size: 11px;
  line-height: 20px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid transparent;
  border-radius: 4px;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 0.2s, border-color 0.2s, background-color 0.2s;
}
.aib__chip:hover { color: var(--td-brand-color); border-color: var(--td-brand-color-3); }

/* 临时卡片：淡绿细描边，与主蓝图卡片区分「临时的」这层语义 */
.aib__card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 16px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-brand-color-3);
  border-radius: var(--td-radius-medium, 10px);
}
/* 单行 28px 卡片头：标题 / 来源徽标 / 原问题 / 三个操作 */
.aib__card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  min-height: 28px;
  min-width: 0;
}
.aib__card-title {
  margin: 0;
  flex-shrink: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 320px;
}
.aib__badge {
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}
.aib__badge.is-ai { color: var(--td-brand-color); background: var(--td-brand-color-light); }
.aib__card-question {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--td-text-color-placeholder);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aib__card-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; margin-left: auto; }
.aib__summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--td-text-color-secondary);
}
.aib__chart { height: 220px; min-height: 220px; }

/* 明细表（display_mode=table）：紧凑三线表，不引入 t-table 的整套联动 */
.aib__table { max-height: 260px; overflow: auto; }
.aib__tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--app-text-sm);
  font-variant-numeric: tabular-nums;
}
.aib__tbl th,
.aib__tbl td {
  height: 30px;
  padding: 0 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--td-component-stroke);
}
.aib__tbl th {
  position: sticky;
  top: 0;
  z-index: 1;
  font-weight: 500;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-container);
}
.aib__tbl td { color: var(--td-text-color-primary); }
.aib__tbl .is-num { text-align: right; }
.aib__tbl tfoot td {
  font-weight: 600;
  color: var(--td-text-color-primary);
  background: var(--td-bg-color-secondarycontainer);
  border-bottom: 0;
}
.aib__error {
  margin: 0;
  font-size: 12px;
  color: var(--td-error-color);
}

/* 拦截态：中性灰底 + 信息图标，刻意不用错误红 —— 用户没有做错事，只是问偏了 */
.aib__guard {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 16px;
  background: var(--td-bg-color-secondarycontainer);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--app-radius-lg);
}
.aib__guard-icon {
  flex-shrink: 0;
  margin-top: 1px;
  color: var(--td-text-color-placeholder);
}
.aib__guard-body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aib__guard-text {
  margin: 0;
  font-size: var(--app-text-sm);
  line-height: 1.6;
  color: var(--td-text-color-secondary);
}
.aib__guard-hints {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

@media (max-width: 1320px) {
  .aib__chip:nth-of-type(n + 3) { display: none; }
  .aib__card-title { max-width: 200px; }
}
</style>