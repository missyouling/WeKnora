<!--
  DemoListPrint —— Demo 沙盒的列表打印预览（第 89 轮）。

  为什么不是 `PrintPreviewDialog`：那个弹窗的契约是「父级先生成 PDF 字节」，
  而 Demo 是纯前端零后端，浏览器端要生成含中文的 PDF 必须内嵌 CJK 字体子集
  （项目未内置该字体，硬造会得到一堆方框）。因此这里用 **A4 版式 HTML** 做预览，
  打印走一次性隐藏 iframe 调原生 print —— 排版可控、中文正常、可真实打印。
  该实现只存在于 Demo 沙盒，定版后若要全站统一再评估 PDF 方案。
-->
<template>
  <teleport to="body">
    <div v-if="visible" class="dlp-mask" data-demo-print-mask @click.self="close">
      <div class="dlp-dialog" role="dialog" aria-modal="true">
        <header class="dlp-header">
          <div class="dlp-heading">
            <t-icon name="print" size="16px" />
            <span class="dlp-title">{{ title }}</span>
            <span class="dlp-count">共 {{ rows.length }} 条</span>
          </div>
          <t-button variant="text" size="small" shape="square" data-demo-print-close @click="close">
            <template #icon><t-icon name="close" size="16px" /></template>
          </t-button>
        </header>

        <div class="dlp-body">
          <div class="dlp-paper" data-demo-print-paper>
            <h1 class="dlp-paper-title">{{ paperTitle }}</h1>
            <div class="dlp-paper-meta">
              <span>{{ subtitle }}</span>
              <span>打印时间 {{ printedAt }}</span>
            </div>
            <table class="dlp-table">
              <thead>
                <tr>
                  <th v-for="h in headers" :key="h">{{ h }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(r, i) in rows" :key="i">
                  <td v-for="h in headers" :key="h">{{ r[h] ?? '' }}</td>
                </tr>
              </tbody>
            </table>
            <div v-if="footText" class="dlp-paper-foot">{{ footText }}</div>
          </div>
        </div>

        <footer class="dlp-footer">
          <span class="dlp-hint">A4 纵向 · 打印时选择「实际大小」</span>
          <div class="dlp-actions">
            <t-button variant="outline" size="small" data-demo-print-close @click="close">取消</t-button>
            <t-button theme="primary" size="small" data-demo-print-do @click="doPrint">
              <template #icon><t-icon name="print" size="14px" /></template>
              打印
            </t-button>
          </div>
        </footer>
      </div>
    </div>
  </teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  visible: boolean
  title: string
  paperTitle: string
  subtitle?: string
  headers: string[]
  rows: Array<Record<string, any>>
  footText?: string
}>(), { subtitle: '', footText: '' })

const emit = defineEmits<{ (e: 'update:visible', v: boolean): void }>()

const printedAt = computed(() => {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
})

const esc = (s: unknown) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function buildPrintHtml(): string {
  const th = props.headers.map((h) => `<th>${esc(h)}</th>`).join('')
  const body = props.rows.map((r) => `<tr>${props.headers.map((h) => `<td>${esc(r[h])}</td>`).join('')}</tr>`).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(props.paperTitle)}</title>
<style>
  @page { size: A4 portrait; margin: 12mm; }
  body { font-family: -apple-system, "Microsoft YaHei", sans-serif; color: #1d2129; font-size: 11px; }
  h1 { font-size: 15px; text-align: center; margin: 0 0 4px; }
  .meta { display: flex; justify-content: space-between; color: #666; margin-bottom: 8px; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  th, td { border: 1px solid #c9ccd4; padding: 3px 4px; word-break: break-all; }
  th { background: #f3f3f3; font-weight: 600; }
  .foot { margin-top: 8px; font-weight: 600; }
</style></head><body>
<h1>${esc(props.paperTitle)}</h1>
<div class="meta"><span>${esc(props.subtitle)}</span><span>${esc(printedAt.value)}</span></div>
<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>
${props.footText ? `<div class="foot">${esc(props.footText)}</div>` : ''}
</body></html>`
}

/** 一次性隐藏 iframe 打印：不弹新窗口、不被拦截、不影响当前页。 */
function doPrint() {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  if (!doc) { frame.remove(); return }
  doc.open()
  doc.write(buildPrintHtml())
  doc.close()
  const run = () => {
    try { frame.contentWindow?.focus(); frame.contentWindow?.print() } finally {
      window.setTimeout(() => frame.remove(), 1000)
    }
  }
  if (doc.readyState === 'complete') window.setTimeout(run, 60)
  else frame.onload = () => window.setTimeout(run, 60)
}

function close() { emit('update:visible', false) }
</script>

<style scoped lang="less">
.dlp-mask {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}
.dlp-dialog {
  display: flex;
  flex-direction: column;
  width: min(900px, 92vw);
  height: min(84vh, 900px);
  border-radius: 10px;
  background: var(--td-bg-color-container);
  overflow: hidden;
  box-shadow: var(--td-shadow-3);
}
.dlp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid var(--td-component-stroke);
}
.dlp-heading { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.dlp-count { font-size: 12px; font-weight: 400; color: var(--td-text-color-secondary); }
.dlp-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 16px; background: var(--td-bg-color-secondarycontainer); }
.dlp-paper {
  margin: 0 auto;
  width: 210mm;
  max-width: 100%;
  min-height: 190mm;
  padding: 12mm;
  background: #fff;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
}
.dlp-paper-title { font-size: 15px; font-weight: 600; text-align: center; margin: 0 0 6px; color: var(--td-text-color-primary); }
.dlp-paper-meta {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--td-text-color-secondary);
  margin-bottom: 8px;
}
.dlp-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 11px;
  th, td { border: 1px solid var(--td-component-stroke); padding: 3px 4px; word-break: break-all; text-align: left; }
  th { background: var(--td-bg-color-secondarycontainer); font-weight: 600; }
}
.dlp-paper-foot { margin-top: 8px; font-size: 12px; font-weight: 600; color: var(--td-text-color-primary); }
.dlp-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-top: 1px solid var(--td-component-stroke);
}
.dlp-hint { font-size: 12px; color: var(--td-text-color-secondary); }
.dlp-actions { display: flex; align-items: center; gap: 8px; }
</style>
