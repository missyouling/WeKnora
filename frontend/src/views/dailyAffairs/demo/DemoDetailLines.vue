<!--
  主表 + 明细子表钩稽（第 95 轮，Demo 沙盒专属；第 98 轮视觉重构）。

  场景：合同 / 维保类单据（模式一 B）通常是一张主表带若干明细项。
  这里演示最小闭环：
    · 行内新增 / 编辑 / 删除明细（删除走 `CompactConfirm`，与全站同一份确认气泡）；
    · `小计 = 数量 × 单价` 实时计算；
    · 汇总后通过 `total` 事件回填主表「金额」，主表只读跟随，不需要用户手抄。

  第 98 轮：视觉 1:1 对齐生产「发票详情 → 项目明细」——
    · 标题前绿色竖条（4×14、圆角 2px，与 .bsd-block-title::before 同值）；
    · 细横线表格（border-collapse + 仅 td/th 下边框），无外框、无斑马纹、无多余内边距；
    · 12px / line-height 1.7 的紧凑行高，数字列右对齐并等宽；
    · 底部「合计」行左对齐首列文案、金额右对齐，上边框加粗与明细行分层。
-->
<template>
  <section class="demo-lines" data-demo-detail-lines>
    <div class="demo-lines-head">
      <span class="demo-lines-title">{{ title }}</span>
      <t-button variant="outline" size="small" data-demo-line-add @click="addLine">新增明细</t-button>
    </div>

    <div class="demo-lines-wrap">
      <table class="demo-lines-table">
        <thead>
          <tr>
            <th class="col-name">名称</th>
            <th class="col-num">数量</th>
            <th class="col-num">单价</th>
            <th class="col-num">小计</th>
            <th class="col-op"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(line, i) in rows" :key="i" :data-demo-line="i">
            <td class="col-name">
              <t-input :model-value="line.name" size="small" placeholder="明细名称" data-demo-line-name
                @update:model-value="(v: string) => patch(i, 'name', v)" />
            </td>
            <td class="col-num">
              <t-input-number :model-value="line.qty" size="small" theme="normal" :min="0"
                data-demo-line-qty @update:model-value="(v: any) => patch(i, 'qty', Number(v) || 0)" />
            </td>
            <td class="col-num">
              <t-input-number :model-value="line.price" size="small" theme="normal" :min="0" :decimal-places="2"
                data-demo-line-price @update:model-value="(v: any) => patch(i, 'price', Number(v) || 0)" />
            </td>
            <td class="col-num demo-lines-sub" data-demo-line-sub>{{ money(subtotalOf(line)) }}</td>
            <td class="col-op">
              <CompactConfirm content="确定删除该明细行？" placement="left" @confirm="removeLine(i)">
                <t-button variant="text" theme="danger" size="small" shape="square" data-demo-line-del>
                  <template #icon><t-icon name="delete" size="15px" /></template>
                </t-button>
              </CompactConfirm>
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="5" class="demo-lines-empty" data-demo-line-empty>暂无明细，点击右上角新增</td>
          </tr>
        </tbody>
        <tfoot>
          <tr class="demo-lines-total-row">
            <td class="col-name">合计</td>
            <td class="col-num"></td>
            <td class="col-num"></td>
            <td class="col-num demo-lines-total" data-demo-line-total>{{ money(total) }}</td>
            <td class="col-op"></td>
          </tr>
        </tfoot>
      </table>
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
/* 与生产 .bsd-block-title 同值：13px / 600 / 绿色竖条 4×14 圆角 2px */
.demo-lines { margin-top: 14px; }
.demo-lines-head { display: flex; align-items: center; justify-content: space-between; margin: 0 0 8px; }
.demo-lines-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--td-text-color-primary);
}
.demo-lines-title::before {
  content: '';
  flex: none;
  width: 4px;
  height: 14px;
  border-radius: 2px;
  background: var(--td-brand-color, #07c05f);
}

/* 与生产 .bsd-items-table 同值：折叠边框 + 仅下边框 + 12px/1.7 紧凑行高 */
.demo-lines-wrap { overflow-x: auto; max-width: 100%; }
.demo-lines-table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
  line-height: 1.7;
  table-layout: fixed;
}
.demo-lines-table th,
.demo-lines-table td {
  padding: 2px 10px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--td-component-stroke);
  overflow: hidden;
  text-overflow: ellipsis;
}
.demo-lines-table th { font-weight: 500; color: var(--td-text-color-secondary); }
.demo-lines-table td { color: var(--td-text-color-primary); }
.demo-lines-table .col-name { width: auto; }
.demo-lines-table .col-num { width: 116px; text-align: right; }
.demo-lines-table .col-op { width: 40px; text-align: center; }
/* 行内输入框不撑破单元格：数字列宽度固定，输入框吃掉剩余宽度 */
.demo-lines-table td.col-num :deep(.t-input-number) { width: 100%; }
.demo-lines-table td.col-name :deep(.t-input) { width: 100%; }
.demo-lines-sub { font-variant-numeric: tabular-nums; }
.demo-lines-empty {
  padding: 10px;
  text-align: left;
  color: var(--td-text-color-placeholder);
}
/* 合计行：上边框加粗 + 浅底，与明细行明确分层（同生产 .bsd-items-total） */
.demo-lines-table tfoot .demo-lines-total-row td {
  font-weight: 600;
  border-top: 1px solid var(--td-component-border);
  border-bottom: none;
  background: var(--td-bg-color-secondarycontainer);
}
.demo-lines-table tfoot .demo-lines-total { font-variant-numeric: tabular-nums; }
</style>
