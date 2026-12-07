<!--
  主表 + 明细子表钩稽（第 95 轮，Demo 沙盒专属）。

  场景：合同 / 维保类单据（模式一 B）通常是一张主表带若干明细项。
  这里演示最小闭环：
    · 行内新增 / 编辑 / 删除明细（删除走 `CompactConfirm`，与全站同一份确认气泡）；
    · `小计 = 数量 × 单价` 实时计算；
    · 汇总后通过 `total` 事件回填主表「金额」，主表只读跟随，不需要用户手抄。
-->
<template>
  <section class="demo-lines" data-demo-detail-lines>
    <div class="demo-lines-head">
      <span class="demo-lines-title">{{ title }}</span>
      <t-button variant="outline" size="small" data-demo-line-add @click="addLine">新增明细</t-button>
    </div>

    <div class="demo-lines-grid" :class="{ 'is-empty': !rows.length }">
      <div class="demo-lines-row is-head">
        <span>名称</span><span>数量</span><span>单价</span><span>小计</span><span></span>
      </div>
      <div v-for="(line, i) in rows" :key="i" class="demo-lines-row" :data-demo-line="i">
        <t-input :model-value="line.name" size="small" placeholder="明细名称" data-demo-line-name
          @update:model-value="(v: string) => patch(i, 'name', v)" />
        <t-input-number :model-value="line.qty" size="small" theme="normal" :min="0"
          data-demo-line-qty @update:model-value="(v: any) => patch(i, 'qty', Number(v) || 0)" />
        <t-input-number :model-value="line.price" size="small" theme="normal" :min="0" :decimal-places="2"
          data-demo-line-price @update:model-value="(v: any) => patch(i, 'price', Number(v) || 0)" />
        <span class="demo-lines-sub" data-demo-line-sub>{{ money(subtotalOf(line)) }}</span>
        <CompactConfirm content="确定删除该明细行？" placement="left" @confirm="removeLine(i)">
          <t-button variant="text" theme="danger" size="small" shape="square" data-demo-line-del>
            <template #icon><t-icon name="delete" size="15px" /></template>
          </t-button>
        </CompactConfirm>
      </div>
      <div v-if="!rows.length" class="demo-lines-empty" data-demo-line-empty>暂无明细，点击右上角新增</div>
    </div>

    <div class="demo-lines-total">
      合计金额
      <b data-demo-line-total>{{ money(total) }}</b>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import { lineSubtotal } from './demoReceipt'

export interface DetailLine {
  name: string
  qty: number
  price: number
}

const props = withDefaults(defineProps<{ modelValue?: DetailLine[]; title?: string }>(), {
  modelValue: () => [],
  title: '明细信息',
})

const emit = defineEmits<{
  (e: 'update:modelValue', v: DetailLine[]): void
  (e: 'total', v: number): void
}>()

const rows = computed<DetailLine[]>(() => props.modelValue || [])
const subtotalOf = (line: DetailLine) => lineSubtotal(line.qty, line.price)
const total = computed(() => Math.round(rows.value.reduce((s, l) => s + subtotalOf(l), 0) * 100) / 100)
const money = (v: number) => Number(v || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * 任何一次增删改都整体替换数组，并在**用户动作**后回传合计。
 *
 * 注意不能改成 `watch(total, ..., { immediate: true })`：打开抽屉时会把主表
 * 原金额立即覆盖成明细合计（发票 P2 页 8000 被单行 3675.63 冲掉的真机事故）。
 */
function commit(next: DetailLine[]) {
  emit('update:modelValue', next)
  const sum = Math.round(next.reduce((s, l) => s + subtotalOf(l), 0) * 100) / 100
  emit('total', sum)
}
function patch(i: number, key: keyof DetailLine, v: any) {
  commit(rows.value.map((line, idx) => (idx === i ? { ...line, [key]: v } : line)))
}
function addLine() {
  commit([...rows.value, { name: '', qty: 1, price: 0 }])
}
function removeLine(i: number) {
  commit(rows.value.filter((_, idx) => idx !== i))
}

</script>

<style scoped>
.demo-lines { border-top: 1px solid var(--td-component-stroke); padding-top: 14px; margin-top: 4px; }
.demo-lines-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
.demo-lines-title { font-size: 14px; font-weight: 600; color: var(--td-text-color-primary); }
.demo-lines-grid { display: flex; flex-direction: column; gap: 6px; }
.demo-lines-row {
  display: grid; grid-template-columns: minmax(0, 2.2fr) 92px 116px 108px 32px;
  align-items: center; gap: 8px;
}
.demo-lines-row.is-head { font-size: 12px; color: var(--td-text-color-secondary); padding: 0 2px; }
.demo-lines-sub { font-size: 13px; font-variant-numeric: tabular-nums; text-align: right; color: var(--td-text-color-primary); }
.demo-lines-empty { padding: 10px 0; font-size: 12px; color: var(--td-text-color-placeholder); }
.demo-lines-total {
  display: flex; align-items: center; justify-content: flex-end; gap: 10px;
  margin-top: 10px; font-size: 13px; color: var(--td-text-color-secondary);
}
.demo-lines-total b { font-size: 15px; color: var(--td-text-color-primary); font-variant-numeric: tabular-nums; }
</style>