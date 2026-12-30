<!--
  AI 蓝图抽屉（第 117-B 轮）。

  形态定版：**420px 右侧滑出：数据画像 → 蓝图清单 → 来源徽标 → AI 重新规划**。

  为什么要让用户能看到「AI 规划了什么」：
    页面布局不是固定的，而是按视角动态生成的。如果用户不知道为什么
    「电费」有量价双轴、「电话费」没有环形图，就会怀疑数据丢了。
    抽屉把决策依据摊开：当前视角的规模、蓝图来源（AI / 规则）、
    每个积木负责回答什么问题，以及一条「AI 重新规划」的手动修复入口。
-->
<template>
  <StandardDetailDrawer
    :visible="visible" title="分析蓝图" mode="form" width="420px" :min-width="320"
    hide-footer storage-key="weknora-analytics-blueprint-drawer-width"
    data-analytics-blueprint-drawer
    @update:visible="emit('update:visible', $event)"
  >
    <div class="bp-drawer">
      <!-- 数据画像：规模 + 结构 -->
      <section class="bp-sec" data-blueprint-profile>
        <h4 class="bp-sec__title">当前视角</h4>
        <div class="bp-profile">
          <div class="bp-profile__item">
            <span class="bp-profile__label">视角</span>
            <span class="bp-profile__value">{{ scopeLabel }}</span>
          </div>
          <div class="bp-profile__item">
            <span class="bp-profile__label">本期支出</span>
            <span class="bp-profile__value bp-profile__value--num">{{ money(scopeTotal) }}</span>
          </div>
          <div class="bp-profile__item">
            <span class="bp-profile__label">有效票据</span>
            <span class="bp-profile__value bp-profile__value--num">{{ scopeCount }} 张</span>
          </div>
          <div class="bp-profile__item">
            <span class="bp-profile__label">占全局</span>
            <span class="bp-profile__value bp-profile__value--num">{{ ratioText }}</span>
          </div>
        </div>
      </section>

      <!-- 蓝图清单 -->
      <section class="bp-sec">
        <h4 class="bp-sec__title">
          蓝图积木
          <span v-if="blueprint" class="bp-badge" :class="`is-${blueprint.source}`"
            data-blueprint-source>{{ sourceLabel }}</span>
        </h4>
        <div v-if="widgets.length" class="bp-list">
          <div v-for="(w, i) in widgets" :key="w.id || i" class="bp-item" :data-blueprint-item="i">
            <span class="bp-item__slot">{{ slotLabel(w.slot) }}</span>
            <div class="bp-item__main">
              <span class="bp-item__title">{{ w.title || typeLabel(w.type) }}</span>
              <span class="bp-item__meta">{{ typeLabel(w.type) }}<template v-if="w.dimension"> · 维度 {{ w.dimension }}</template></span>
            </div>
          </div>
        </div>
        <p v-else class="bp-hint">{{ loading ? '正在读取蓝图…' : '该视角尚未生成蓝图' }}</p>
        <p v-if="blueprint?.insight_prompt_hint" class="bp-hint">{{ blueprint.insight_prompt_hint }}</p>
      </section>

      <!-- 推荐问句（第 117-C 轮 AI 问数入口的数据源） -->
      <section v-if="questions.length" class="bp-sec">
        <h4 class="bp-sec__title">推荐分析问句</h4>
        <ul class="bp-questions">
          <li v-for="(q, i) in questions" :key="i">{{ q }}</li>
        </ul>
      </section>

      <!-- 已固定分析卡（第 117-C 轮）：支持一键移除 -->
      <section v-if="pinned.length" class="bp-sec" data-blueprint-pinned>
        <h4 class="bp-sec__title">已固定分析（{{ pinned.length }}）</h4>
        <div class="bp-list">
          <div v-for="(w, i) in pinned" :key="w.id" class="bp-item" :data-blueprint-pinned-item="i">
            <span class="bp-item__slot">{{ typeLabel(w.type).slice(0, 4) }}</span>
            <div class="bp-item__main">
              <span class="bp-item__title">{{ w.title || typeLabel(w.type) }}</span>
              <span class="bp-item__meta">{{ typeLabel(w.type) }}<template v-if="w.dimension"> · 维度 {{ w.dimension }}</template></span>
            </div>
            <t-button
              size="small" variant="text" :loading="pinning" :data-blueprint-unpin="w.id"
              @click="emit('remove-pin', w.id)"
            >移除</t-button>
          </div>
        </div>
      </section>

      <!-- 版本与重算 -->
      <section class="bp-sec bp-sec--foot">
        <p class="bp-version">
          蓝图版本 <code>{{ versionShort }}</code> · 字段配置变化后自动失效重算
        </p>
        <t-input
          v-model="hint" size="small" data-blueprint-hint
          placeholder="可选：一句话偏好，如「多关注车牌与通行费」"
        />
        <t-button
          block theme="primary" variant="base" :loading="regenerating"
          data-blueprint-regenerate @click="emit('regenerate', hint.trim())"
        >
          AI 重新规划
        </t-button>
      </section>
    </div>
  </StandardDetailDrawer>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AnalyticsBlueprint, BlueprintWidget } from '@/api/invoice-analytics'
import { blueprintSourceLabel, widgetTypeLabel } from '@/api/invoice-analytics'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'

const props = withDefaults(defineProps<{
  visible: boolean
  blueprint: AnalyticsBlueprint | null
  scopeLabel: string
  scopeTotal: number
  scopeCount: number
  scopeRatio: number
  loading?: boolean
  regenerating?: boolean
  /** 已固定的分析卡（第 117-C 轮）。 */
  pinned?: BlueprintWidget[]
  pinning?: boolean
}>(), {
  loading: false,
  regenerating: false,
  pinned: () => [],
  pinning: false,
})

const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void
  (e: 'regenerate', hint: string): void
  (e: 'remove-pin', id: string): void
}>()

/** 一句话偏好（可选）：不填时与既有「无参重规划」完全一致。 */
const hint = ref('')

const widgets = computed<BlueprintWidget[]>(() => props.blueprint?.widgets || [])
const questions = computed<string[]>(() => props.blueprint?.recommended_questions || [])
const sourceLabel = computed(() => blueprintSourceLabel(props.blueprint?.source || 'rule'))
const versionShort = computed(() => (props.blueprint?.schema_hash || '').slice(0, 8) || '----')
const ratioText = computed(() => `${(Number(props.scopeRatio || 0) * 100).toFixed(1)}%`)

function money(v: number): string {
  const n = Number(v)
  if (!Number.isFinite(n)) return '--'
  return `¥${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
}

function typeLabel(t: string): string {
  return widgetTypeLabel(t)
}

/** 槽位中文名（让用户看懂 12 列栅格的排布）。 */
function slotLabel(slot: string): string {
  const map: Record<string, string> = {
    primary_12: '主图',
    table_12: '联动表',
    aux_left_6: '辅助左',
    aux_right_6: '辅助右',
  }
  return map[slot] || slot
}
</script>

<style scoped>
.bp-drawer { display: flex; flex-direction: column; gap: 20px; height: 100%; min-height: 0; overflow-y: auto; }
.bp-sec { display: flex; flex-direction: column; gap: 8px; }
.bp-sec__title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--td-text-color-secondary);
}
.bp-sec--foot { margin-top: auto; gap: 12px; }
.bp-profile {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  background: var(--td-component-stroke);
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  overflow: hidden;
}
.bp-profile__item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px;
  background: var(--td-bg-color-container);
}
.bp-profile__label { font-size: 11px; color: var(--td-text-color-placeholder); }
.bp-profile__value { font-size: 13px; color: var(--td-text-color-primary); }
.bp-profile__value--num { font-variant-numeric: tabular-nums; }
.bp-badge {
  font-size: 11px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 3px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}
.bp-badge.is-ai { color: var(--td-brand-color); background: var(--td-brand-color-light); }
.bp-list { display: flex; flex-direction: column; gap: 1px; }
.bp-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--td-component-stroke);
}
.bp-item__slot {
  flex-shrink: 0;
  width: 44px;
  font-size: 11px;
  line-height: 18px;
  padding: 0 4px;
  text-align: center;
  border-radius: 3px;
  color: var(--td-text-color-placeholder);
  background: var(--td-bg-color-secondarycontainer);
}
.bp-item__main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.bp-item__title { font-size: 12px; color: var(--td-text-color-primary); }
.bp-item__meta { font-size: 11px; color: var(--td-text-color-placeholder); }
.bp-hint { margin: 0; font-size: 12px; color: var(--td-text-color-placeholder); line-height: 1.6; }
.bp-questions { margin: 0; padding-left: 16px; display: flex; flex-direction: column; gap: 4px; }
.bp-questions li { font-size: 12px; color: var(--td-text-color-secondary); line-height: 1.6; }
.bp-version { margin: 0; font-size: 11px; color: var(--td-text-color-placeholder); }
.bp-version code { font-family: var(--td-font-family-mono, monospace); }
</style>