<!--
  4 张独立小卡片（第 117-B5 轮：由「一整条扁平框」改为独立卡片）。

  ============================ 为什么推翻 60px 扁平条 ============================

  上一版是一条 60px 高的整条带：4 格等分、1px 竖线分隔、条带底色铺满整宽。
  它的优点是省高度，但真机截图暴露两个问题：

    ① **它不是卡片，而是一条「条带」**。同一屏里主图、联动表、环形图都是有
       描边、有圆角、有 12px 间距的独立卡片，唯独最上面这一条是无圆角、
       通栏、用竖线切分的异类 —— 视觉上像「从别处裁过来的一条」。
    ② **竖线切分在 1920 下显得空洞**。4 个数字之间的竖线长约 36px，
       而两侧留白各 16px，读者看到的是一条细线悬在两个数字中间，
       既没有分组语义，也没有容器的完整感。

  本轮改为 4 张独立小卡片：`repeat(4, 1fr)` + `gap: 12px`，
  白底 + 1px 描边 + 10px 圆角 + 62px 高度。
  卡片间距 12px 与主画布栅格完全一致 —— 上下两组卡片的竖缝落在同一条线上。

  ============================ 高度为什么是 62px ============================

  内部仍是两行（标签行 16 + 间隙 4 + 数值行 24 = 44），加卡片上下内边距 8×2
  = 60，再取 62 给描边与行高留 2px 余量。
-->
<template>
  <section class="ms" data-analytics-metric-strip>
    <!-- ① 总支出 -->
    <div class="ms__card" data-metric-cell="total">
      <div class="ms__row ms__row--top">
        <span class="ms__label">总支出</span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ money(metric.total_amount) }}</span>
        <span v-if="metric.yoy_pct !== null" class="ms__badge" :class="toneClass(metric.yoy_pct)">
          同比 {{ growth(metric.yoy_pct) }}
        </span>
      </div>
    </div>

    <!-- ② 进项税额 -->
    <div class="ms__card" data-metric-cell="tax">
      <div class="ms__row ms__row--top">
        <span class="ms__label">进项税额</span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ money(metric.tax) }}</span>
        <span v-if="metric.effective_tax_rate !== null" class="ms__badge">
          税率 {{ rate(metric.effective_tax_rate) }}
        </span>
      </div>
    </div>

    <!-- ③ 发票张数 -->
    <div class="ms__card" data-metric-cell="count">
      <div class="ms__row ms__row--top">
        <span class="ms__label">发票张数</span>
      </div>
      <div class="ms__row ms__row--value">
        <span class="ms__value">{{ countText }}</span>
        <span v-if="metric.avg_amount !== null" class="ms__badge">
          均 {{ money(metric.avg_amount) }}
        </span>
      </div>
    </div>

    <!-- ④ 异常核查 -->
    <button
      type="button" class="ms__card ms__card--check"
      :class="{ 'is-clean': count === 0, 'is-warn': count > 0 }"
      :disabled="count === 0"
      data-metric-cell="exception" data-analytics-exception-entry
      :title="count === 0 ? '当前视角未发现异常票据' : '查看异常明细'"
      @click="emit('open-exceptions')"
    >
      <div class="ms__row ms__row--top">
        <span class="ms__label">异常核查</span>
      </div>
      <div class="ms__row ms__row--value">
        <template v-if="count === 0">
          <span class="ms__value" data-metric-exception-zero>0 项</span>
          <span class="ms__badge is-ok" data-metric-exception-clean>正常</span>
        </template>
        <template v-else>
          <span class="ms__value ms__value--warn" data-metric-exception-count>
            {{ count }} 项
          </span>
          <span v-if="breakdownText" class="ms__badge is-warn-text">{{ breakdownText }}</span>
          <span class="ms__arrow" aria-hidden="true" />
        </template>
      </div>
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AnalyticsExceptionCounts, AnalyticsMetricStrip } from '@/api/invoice-analytics'

const props = defineProps<{
  metric: AnalyticsMetricStrip
  exceptionCounts: AnalyticsExceptionCounts
}>()

const emit = defineEmits<{ (e: 'open-exceptions'): void }>()

/** 异常总数（以后端计数为准，不信 metric_strip 的冗余字段）。 */
const count = computed(() => Number(props.exceptionCounts?.total) || 0)

/** 异常构成（第 1 行右侧，替代旧版第 3 行的长句）。 */
const breakdownText = computed(() => {
  const c = props.exceptionCounts
  if (!c || count.value === 0) return ''
  const parts: string[] = []
  if (c.extract_failed) parts.push(`提取 ${c.extract_failed}`)
  if (c.duplicate) parts.push(`重复 ${c.duplicate}`)
  if (c.missing_fields) parts.push(`缺失 ${c.missing_fields}`)
  if (c.monthly_spike) parts.push(`突增 ${c.monthly_spike}`)
  return parts.join(' · ')
})

/** 张数：千分位 + 「张」单位。 */
const countText = computed(() => {
  const n = Number(props.metric.invoice_count) || 0
  return `${n.toLocaleString('zh-CN')}张`
})

/** 金额紧凑：≥1 亿用亿、≥1 万用万，其余 2 位小数；缺失写 `--`。 */
function money(v: number | null | undefined): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  const abs = Math.abs(n)
  if (abs >= 1e8) return `¥${(n / 1e8).toFixed(2)}亿`
  if (abs >= 1e4) return `¥${(n / 1e4).toFixed(1)}万`
  return `¥${n.toFixed(2)}`
}

/** 百分比：缺失显示 `--`（不是 0%）。 */
function rate(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  return Number.isFinite(n) ? `${n.toFixed(1)}%` : '--'
}

function growth(v: number | null | undefined): string {
  if (v === null || v === undefined) return '--'
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  // 上下箭头 + 绝对值：`↑ 21.1%` / `↓ 21.1%`。负数不再带前置 '-'，
  // 箭头已经表达方向，两个方向符叠在一起（`↓ -21.1%`）反而噪声。
  const arrow = n > 0 ? '↑' : n < 0 ? '↓' : ''
  return arrow ? `${arrow} ${Math.abs(n).toFixed(1)}%` : `${Math.abs(n).toFixed(1)}%`
}

/**
 * 涨跌语义色：支出上涨＝柔和告警（花得多了），下降＝品牌绿（省下来了）。
 * 旧实现下降用 secondary 灰，与普通说明文字无差别 —— 读者扫一眼分不出
 * 「同比有变化」还是「没有同比数据」。
 */
function toneClass(v: number | null | undefined): string {
  if (v === null || v === undefined) return ''
  return Number(v) > 0 ? 'is-up' : Number(v) < 0 ? 'is-down' : ''
}
</script>

<style scoped>
/*
  4 张独立卡片：`gap: 12px` 与主画布栅格完全一致，
  上下两组卡片的竖缝落在同一条垂直线上。

  左右内边距为 0（第 117-B7 轮）：外层 `.ssa__head` 统一给
  `16px` / `16px + gutter`，卡片区与工具栏共用同一份口径，
  「工具栏比下方卡片偏窄或偏宽」在结构上就不可能发生。
*/
.ms {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  flex-shrink: 0;
  /*
    上下各留 4px 缓冲（第 117-B9 轮）：卡片 hover 上浮 1px + 1px 绿框
    若贴着行盒边缘会被父级裁切。缓冲让四边绿框与阴影完整显示。
  */
  padding: 4px 0;
}

/*
  单张卡片：白底 + 1px 描边 + 10px 圆角 + 56px 高度（第 117-B6 轮 62→56）。

  为什么降到 56：62px 时上下内边距各 8px，而内容只有两行（16+4+24=44），
  多出的 2px 落在视觉上就是「卡片里空了一圈」。56 = 44 + 6×2 刚好贴合，
  同时给三层折叠区又省出 6px。
*/
.ms__card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  height: 60px;
  /*
    border-box 是必须的（第 117-B6 轮真机实测修正）。

    默认 `content-box` 下，`height:56px` 只约束**内容区**，
    再加上 padding 6×2 与 border 1×2，实际渲染高度是 70px ——
    真机上四张卡片比设计稿高出 14px，把三层折叠区整体顶高。
    加上 border-box 后 56px 才是「肉眼看到的高度」。
  */
  box-sizing: border-box;
  padding: 7px 16px;
  background: var(--td-bg-color-container);
  border: 1px solid var(--td-component-stroke);
  border-radius: var(--app-radius-lg);
  text-align: left;
  font: inherit;
  overflow: hidden;
  /*
    悬停 / 聚焦反馈（第 117-B7 轮）：与顶部 5 张业务导航卡（DashboardKpiGroup）
    完全同款 —— 边框转品牌绿 + 上浮 1px + 轻阴影，过渡 0.18s。

    四张卡都给：它们是同一组「指标卡」，如果只有第 4 张有反馈，
    其余三张会显得「像死图片」。第 4 张额外有 cursor:pointer（真的可点）。
  */
  transition: border-color 0.18s ease, box-shadow 0.18s ease, transform 0.18s ease;
}
.ms__card:hover {
  border-color: var(--td-brand-color);
  transform: translateY(-1px);
  box-shadow: var(--td-shadow-1);
}
/* 键盘聚焦：与悬停同款边框，外加 2px 外圈（不改变盒尺寸，避免跳动） */
.ms__card:focus-visible {
  outline: none;
  border-color: var(--td-brand-color);
  box-shadow: 0 0 0 2px var(--td-brand-color-light);
}
/* 第 4 张是可点卡片 */
.ms__card--check { cursor: pointer; }
/* 不可点（0 项）时不给上浮与高亮：它此刻不是操作入口 */
.ms__card--check:disabled { cursor: default; }
.ms__card--check:disabled:hover {
  border-color: var(--td-component-stroke);
  transform: none;
  box-shadow: none;
}
.ms__card--check.is-warn:hover { background: var(--td-bg-color-secondarycontainer); }

/*
  两行都强制单行 + 固定行高。

  第 117-B6 轮：标签行改为 `flex-start`（原 `space-between`）。
  `space-between` 把标签推到最左、徽标推到最右，中间留出一大片空白 ——
  这正是「卡片内部空洞」的成因。现在徽标移到**数值行**与主数值紧邻，
  标签行只放标签本身，两行都从左侧同一基线起排，视觉上聚成一团。
*/
.ms__row {
  display: flex;
  align-items: baseline;
  justify-content: flex-start;
  min-width: 0;
  white-space: nowrap;
  gap: 6px;
}
.ms__row--top { height: 16px; }
.ms__row--value { height: 24px; }

.ms__label {
  flex-shrink: 0;
  font-size: var(--app-text-sm);
  line-height: 16px;
  color: var(--td-text-color-secondary);
}
.ms__badge {
  flex-shrink: 0;
  font-size: var(--app-text-xs);
  line-height: 16px;
  color: var(--td-text-color-secondary);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  /* 与主数值同一基线（父级 align-items: baseline），紧邻数值右侧 */
}
.ms__badge.is-up { color: var(--td-warning-color); font-weight: 500; }
.ms__badge.is-down { color: var(--td-brand-color); font-weight: 500; }
.ms__badge.is-warn-text { color: var(--td-warning-color); }
.ms__badge.is-ok {
  color: var(--td-brand-color);
  font-weight: 500;
  background: var(--td-brand-color-light);
  border-radius: 999px;
  padding: 0 6px;
}

.ms__value {
  font-size: var(--app-text-3xl);
  line-height: 24px;
  font-weight: 600;
  color: var(--td-text-color-primary);
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.ms__value--warn { color: var(--td-warning-color); }

/* 箭头用 1px 描边旋转 45°：图标组件在固定行高里会撑破行盒 */
.ms__arrow {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin-left: 2px;
  border-top: 1px solid var(--td-text-color-placeholder);
  border-right: 1px solid var(--td-text-color-placeholder);
  transform: rotate(45deg);
}

@media (max-width: 1440px) {
  .ms { gap: 10px; }
  .ms__card { padding: 7px 12px; }
  /* 第 117-B9 轮：1280 下仍保留 4 张卡统一模板（20px 主数值 + 徽标），只收间距不缩字号 */
  .ms__badge { font-size: 10px; }
}
</style>
