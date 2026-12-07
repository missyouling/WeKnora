<!--
  打印预览弹窗（第 96 轮，Demo 沙盒专属；外壳 1:1 对齐 InvoiceManagement 的
  `.invoice-print-*` 弹窗：遮罩 / 82vh 对话框 / 头部标题 + 关闭 / 底部
  「打印（白底描边） + 关闭（实心绿）」）。

  两种内容：
    · mode="list" —— 列表打印：A4 纸感的表格（发票目录 / 历史台账）；
    · mode="pdf"  —— 单页打印：真实中文 PDF `#page=N&view=FitH&navpanes=0`。
  纯前端演示：不生成真实 PDF，也不调起系统打印（点击「打印」给出提示）。
-->
<template>
  <teleport to="body">
    <div v-if="visible" class="invoice-print-mask" data-demo-print-mask @click.self="close">
      <div class="invoice-print-dialog" data-demo-print-dialog>
        <div class="invoice-print-header">
          <span class="invoice-print-title">{{ title }}</span>
          <t-button variant="text" size="small" class="invoice-print-close" data-demo-print-close @click="close">
            <template #icon><t-icon name="close" size="16px" /></template>
          </t-button>
        </div>
        <div class="invoice-print-body">
          <div v-if="mode === 'list'" class="demo-print-sheet" data-demo-print-list>
            <table class="demo-print-table">
              <thead>
                <tr><th v-for="h in headers" :key="h">{{ h }}</th></tr>
              </thead>
              <tbody>
                <tr v-for="(row, i) in rows" :key="i">
                  <td v-for="(cell, j) in row" :key="j">{{ cell }}</td>
                </tr>
              </tbody>
            </table>
            <div class="demo-print-foot">共 {{ rows.length }} 条 · 演示数据</div>
          </div>
          <iframe v-else :src="pdfSrc" class="print-preview-frame" data-demo-print-pdf
            :title="`${title}预览`" />
        </div>
        <div class="invoice-print-footer">
          <t-button variant="outline" size="small" data-demo-print-do @click="doPrint">
            <template #icon><t-icon name="print" size="14px" /></template>
            打印
          </t-button>
          <t-button theme="primary" size="small" data-demo-print-done @click="close">关闭</t-button>
        </div>
      </div>
    </div>
  </teleport>
</template>

<script setup lang="ts">
import { MessagePlugin } from 'tdesign-vue-next'

withDefaults(defineProps<{
  visible: boolean
  title: string
  mode?: 'list' | 'pdf'
  headers?: string[]
  rows?: string[][]
  pdfSrc?: string
}>(), {
  mode: 'list',
  headers: () => [],
  rows: () => [],
  pdfSrc: '',
})

const emit = defineEmits<{ (e: 'update:visible', v: boolean): void }>()
function close() { emit('update:visible', false) }
function doPrint() { MessagePlugin.info('演示环境：打印预览已生成，系统打印对话框已省略') }
</script>

<style scoped lang="less">
/* 外壳与 InvoiceManagement 的 .invoice-print-* 同几何（第 96 轮复用口径）。 */
.invoice-print-mask {
  position: fixed; inset: 0; z-index: 4000; display: flex; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, .45);
}
.invoice-print-dialog {
  width: min(900px, calc(100vw - 32px)); max-width: calc(100vw - 32px);
  height: 82vh; max-height: 92vh; background: var(--td-bg-color-container);
  border-radius: 8px; display: flex; flex-direction: column; overflow: hidden;
  box-shadow: var(--td-shadow-3);
}
.invoice-print-header {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 12px 16px 12px 24px; border-bottom: 1px solid var(--td-component-stroke);
  background: var(--td-bg-color-container);
}
.invoice-print-title { font-size: 14px; font-weight: 600; color: var(--td-text-color-primary); }
.invoice-print-body {
  flex: 1; min-height: 0; overflow: auto; padding: 12px 16px;
  background: var(--td-bg-color-page);
}
.invoice-print-body .print-preview-frame {
  width: 100%; height: 100%; border: 0; border-radius: 4px; background: #fff;
}
.demo-print-sheet {
  min-height: 100%; padding: 18px 20px; border-radius: 4px; background: #fff;
  box-shadow: var(--td-shadow-1); color: #1f2329; font-size: 12px;
}
.demo-print-table { width: 100%; border-collapse: collapse; }
.demo-print-table th, .demo-print-table td {
  padding: 6px 8px; border: 1px solid #d9dde3; text-align: left; white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.demo-print-table th { background: #f4f6f8; font-weight: 600; }
.demo-print-foot { margin-top: 10px; text-align: right; color: #646a73; }
.invoice-print-footer {
  display: flex; align-items: center; justify-content: flex-end; gap: 8px;
  padding: 12px 24px; border-top: 1px solid var(--td-component-stroke);
  background: var(--td-bg-color-container);
}
</style>