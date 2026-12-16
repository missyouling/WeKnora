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
    · 第 2 层：本文件 —— 左「粒度 + 年份 + 视角分组下拉 + 同比」，
      右「打印 + 生成报告」

  第 117-B9 轮：本工具栏已上提到顶部 5 张大卡正下方、灰底容器外部，
  左右边距与页面内容区齐平，不再占用灰底容器内部高度。

  ============================ 第 117-B10 轮：再瘦两格 ============================

    · 粒度切换从「灰底胶囊」改为**连体方框**（TDesign radio-button outline），
      与业务页二级子分类标签（`电费发票 | 水费发票 | …`）完全同款：
      未选中白底 + 1px 描边 + 深色文字，选中实心品牌绿 + 白字。
      灰底胶囊在本页是「唯一一处灰色块」，和满屏白卡放一起显脏。
    · `同比` 开关**移到「月度支出走势」卡片右上角**（与 `数值` 并排）——
      它只影响走势图灰柱与对比表同期列，属于「这张图怎么读」，不是「查哪些数据」。
    · `打印` 按钮删除：工具栏只留 `生成报告` 一个主按钮（§10）。
      打印入口仍在报告弹窗内（先看报告，再决定打印或导出）。

  ============================ 第 117-B8 轮：移除口径切换 ============================

  `价税合计 / 不含税` 分段控件已删除：查询口径固定为 `basis: 'total'`（价税合计）。
  同一份数据用两套口径并列比较会给财务核对制造歧义，且工具栏已有 4 组控件，
  再留一组口径切换会让左侧过密。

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

  `生成报告` 是工具栏**唯一**按钮，也是全页唯一实心绿底。
  `AI 规划` / `导出`（第 117-B7 轮）与 `打印`（第 117-B10 轮）均已下线：
  打印与导出都是「报告生成之后」的动作，放在报告弹窗里更合顺序 ——
  用户在弹窗里已经看到成品，再决定打印还是导出。
-->
<template>
  <div class="fb" data-analytics-filter-bar>
    <div class="fb__left">
      <!--
        筛选控件顺序（第 117-B9 轮，严格按指令）：
          按月|按季|半年|按年 → 年份 → 视角分组下拉 → 同比开关
        从左到右先定「怎么切」「看哪年」「看什么范围」「要不要对比」，
        与业务列表页「先筛选后动作」的阅读顺序一致。
      -->
      <!--
        粒度切换（第 117-B10 轮）：`variant="outline"` 与业务页二级子分类标签同款。
        `default-filled` 会渲染成灰底胶囊，在本页是唯一一块灰 —— 与满屏白卡不协调。
      -->
      <t-radio-group
        :value="granularity" variant="outline" size="small"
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

      <span class="fb__divider" aria-hidden="true" />

      <!--
        视角分组下拉（第 117-B7 轮）。

        用 `:options` 数组而不是 `<t-option>` 插槽：TDesign 内部收集插槽时
        会**先收 OptionGroup 再收 Option**，插槽写法下「全局总览」会掉到
        列表最末尾（与「全局在最前」的阅读顺序相反）。options 数组保序，
        可以把「全局总览」放第一位、后面按后端顺序跟分组。

        `isAnalyticCard`：`历史记录` 是业务操作卡（上传历史 + 失败重试），
        没有任何可分析数据（实测 invoice_count = 0）。放进视角下拉会让人
        选进去看到一屏空图，所以在这里过滤掉。
      -->
      <t-select
        :value="activeScopeKey" :options="scopeOptions" :loading="scopesLoading"
        size="small" class="fb__scope" :clearable="false"
        data-analytics-scope-select
        @change="onScope"
      />

    </div>

    <div class="fb__right">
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
