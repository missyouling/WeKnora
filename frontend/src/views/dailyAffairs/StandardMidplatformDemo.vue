<!--
  中台标准活体样板页（第 86 轮）。

  用途：新页面开工前先照此页拼装；也是 E2E `d86.mjs` 断言 1 的验收对象。
  约束：
    · 仅通过 URL `/platform/daily-affairs/_standard-demo` 访问，不进侧边导航；
    · 全部静态模拟数据，**零后端请求**（禁止 import 任何 api 模块）；
    · 只组合 docs/MIDPLATFORM_STANDARD.md 列出的标准组件，不私写布局/抽屉壳。
-->
<template>
  <div class="biz-page sddemo-page" data-standard-demo>
    <StandardPageHeader title="标准样板" subtitle="中台组件唯一组合示例，仅供开发与验收对照">
      <template #extra>
        <div class="sddemo-actions">
          <t-button variant="outline" size="small" data-demo-open-form @click="formVisible = true">表单</t-button>
          <t-button variant="outline" size="small" data-demo-open-split @click="splitVisible = true">分栏</t-button>
        </div>
      </template>
    </StandardPageHeader>

    <div class="overview-group">
      <DashboardKpiGroup :loading="false" :skeleton="false" :cards="kpiCards" :active-type="activeType"
        @card-click="onCardClick" />
    </div>

    <div class="biz-list-view">
      <div class="sddemo-tabs">
        <t-tabs v-model="activeTab" size="small">
          <t-tab-panel value="all" label="全部记录" />
          <t-tab-panel value="archived" label="已归档" />
        </t-tabs>
      </div>

      <BusinessFilterBar v-model="filterState" :fields="filterFields" search-placeholder="搜索名称或编号"
        :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
        settings-text="设置" :primary-action="{ text: '新增', icon: 'add' }"
        @columns-change="(k: string[]) => (visibleKeys = k)" @reset-columns="resetColumns"
        @select-all-columns="selectAllColumns" @filter-change="noop"
        @settings="settingsVisible = true" @primary="openDetail(null)" @clear-selection="selectedKeys = []">
        <template #after-settings>
          <t-button theme="default" variant="outline" size="small" data-demo-import @click="importVisible = true">
            <template #icon><t-icon name="cloud-upload" size="14px" /></template>
            导入
          </t-button>
        </template>
      </BusinessFilterBar>

      <div class="doc-list-scroll">
        <div class="doc-list-view">
          <t-table :data="pagedRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
            :max-height="'100%'" :foot-data="footData"
            :selected-row-keys="selectedKeys" sticky-header class="doc-table"
            :row-class-name="({ row }: any) => (selectedKeys.includes(row.id) ? 'is-selected' : '')"
            @row-click="({ row }: any) => openDetail(row)" @select-change="onSelectChange">
            <template #empty>
              <BusinessEmptyState compact description="暂无数据" hint="点击右上角新增记录" />
            </template>
          </t-table>
        </div>
      </div>
    </div>

    <!-- 标准设置抽屉：普通字段模式 / 含提取规则列 + 高级模式 -->
    <StandardSettingDrawer v-model:visible="settingsVisible" title="样例设置"
      storage-key="weknora-demo-settings-width" :show-rules="false" :direct="true" @saved="noop">
      <template #content>
        <div class="sddemo-settings">
          <div class="sddemo-mode">
            <span class="sddemo-mode-label">提取规则列</span>
            <t-switch v-model="demoExtractMode" size="small" data-demo-extract-toggle />
          </div>
          <StandardFieldConfigList :fields="demoRows" :show-extract-rule="demoExtractMode"
            :rules="demoRules" :data-type-options="dataTypeOptions"
            @rule-change="(r: any, v: string) => (demoRules[r.name] = v)"
            @default-change="(r: any, v: boolean) => (r.isDefault = v)"
            @enabled-change="(r: any, v: boolean) => (r.enabled = v)"
            @label-change="(r: any, v: string) => (r.label = v)"
            @add="onDemoAdd" />
        </div>
      </template>
    </StandardSettingDrawer>

    <!-- 标准详情抽屉：普通双列表单（覆盖 8 种数据类型 + 纯变色校验） -->
    <StandardDetailDrawer v-model:visible="formVisible" title="记录详情" mode="form"
      storage-key="weknora-demo-detail-form-width" section-title="基本信息"
      :form="editForm" :fields="detailFields" :errors="formErrors" :dirty="true" @save="saveDemo">
      <template #field-textarea>
        <t-textarea v-model="editForm.备注" :autosize="{ minRows: 2, maxRows: 5 }"
          :status="formErrors.备注 ? 'error' : undefined" placeholder="多行文本跨整行" />
      </template>
      <template #field-attachment>
        <div class="sddemo-attach" :class="{ 'is-error': formErrors.附件 }" data-demo-attach>
          <t-button variant="outline" size="small">选择文件</t-button>
          <span class="sddemo-attach-hint">{{ editForm.附件 || '未上传' }}</span>
        </div>
      </template>
    </StandardDetailDrawer>

    <!-- 标准详情抽屉：左图右表分栏 -->
    <StandardDetailDrawer v-model:visible="splitVisible" title="分栏详情" mode="split"
      storage-key="weknora-demo-detail-split-width" :form="editForm" :dirty="true" @save="saveDemo">
      <template #preview>
        <div class="sddemo-preview" data-demo-preview>
          <t-icon name="file-pdf" size="40px" />
          <span>源文件预览区</span>
          <span class="sddemo-preview-hint">演示占位，不挂载任何预览器</span>
        </div>
      </template>
      <div class="sddemo-split-form" data-demo-split-form>
        <div class="sdd-section-title">档案信息</div>
        <t-form :data="editForm" label-align="top">
          <t-form-item label="名称"><t-input v-model="editForm.名称" /></t-form-item>
          <t-form-item label="编号"><t-input v-model="editForm.编号" /></t-form-item>
          <t-form-item label="金额"><t-input-number v-model="editForm.金额" :decimal-places="2" theme="normal" /></t-form-item>
          <t-form-item label="备注">
            <t-textarea v-model="editForm.备注" :autosize="{ minRows: 2, maxRows: 5 }" />
          </t-form-item>
        </t-form>
      </div>
    </StandardDetailDrawer>

    <StandardImportDialog v-model:visible="importVisible" title="导入演示" module-label="记录"
      :show-template="false" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import StandardPageHeader from '@/components/business/StandardPageHeader.vue'
import DashboardKpiGroup, { type KpiCard } from '@/components/business/DashboardKpiGroup.vue'
import BusinessFilterBar from './BusinessFilterBar.vue'
import BusinessEmptyState from './BusinessEmptyState.vue'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import StandardFieldConfigList, { type StandardFieldRow } from '@/components/business/StandardFieldConfigList.vue'
import StandardDetailDrawer, { type DetailDrawerField } from '@/components/business/StandardDetailDrawer.vue'
import StandardImportDialog from '@/components/business/StandardImportDialog.vue'
import { colWidthOf, withSpacerColumn } from './columnWidth'
import type { FilterFieldSpec } from './businessFilter'

// ---------------------------------------------------------------------------
// 静态演示数据（零后端请求）
// ---------------------------------------------------------------------------
interface DemoRow {
  id: string
  name: string
  code: string
  amount: number
  date: string
  status: string
}
const rows = ref<DemoRow[]>([
  { id: '1', name: '渝A12345 道路运输证', code: 'YS-2026-001', amount: 1280.5, date: '2026-11-02', status: '生效中' },
  { id: '2', name: '渝A12345 行驶证', code: 'XS-2026-002', amount: 0, date: '2026-11-06', status: '生效中' },
  { id: '3', name: '加油记录 11 月', code: 'JY-2026-031', amount: 3600, date: '2026-11-12', status: '已归档' },
  { id: '4', name: '充电记录 11 月', code: 'CD-2026-014', amount: 820.75, date: '2026-11-18', status: '已归档' },
  { id: '5', name: '二级维护工单', code: 'WX-2026-008', amount: 2460, date: '2026-11-21', status: '待复核' },
])
const activeTab = ref('all')
const activeType = ref('cat-all')
const selectedKeys = ref<string[]>([])
const importVisible = ref(false)
const settingsVisible = ref(false)
const formVisible = ref(false)
const splitVisible = ref(false)

const kpiCards: KpiCard[] = [
  { key: 'all', label: '全部记录', icon: 'file', value: '128', unit: '条', sub: '本月新增 12', action: 'type', typeValue: 'cat-all' },
  { key: 'history', label: '历史记录', icon: 'history', value: '32', unit: '份', sub: '无异常文件', action: 'history' },
]
function onCardClick(card: KpiCard) {
  if (card.action === 'type' && card.typeValue) activeType.value = card.typeValue
}

const filterState = ref<Record<string, any>>({ keyword: '', type: '', dateRange: [] })
const filterFields: FilterFieldSpec[] = [
  { key: 'keyword', type: 'keyword', placeholder: '搜索名称或编号' },
  { key: 'dateRange', type: 'date-range', placeholders: ['开始日期', '结束日期'] },
  {
    key: 'type', type: 'select', placeholder: '全部状态', clearable: true,
    options: [{ label: '生效中', value: '生效中' }, { label: '已归档', value: '已归档' }, { label: '待复核', value: '待复核' }],
  },
]

const columnDefs = [
  { key: 'name', label: '名称' },
  { key: 'code', label: '编号' },
  { key: 'amount', label: '金额' },
  { key: 'date', label: '日期' },
  { key: 'status', label: '状态' },
]
const visibleKeys = ref(columnDefs.map((c) => c.key))
function resetColumns() { visibleKeys.value = columnDefs.map((c) => c.key) }
function selectAllColumns() { visibleKeys.value = columnDefs.map((c) => c.key) }

const pagedRows = computed(() => (activeTab.value === 'archived' ? rows.value.filter((r) => r.status === '已归档') : rows.value))

/** 零膨胀紧凑列宽：每列按内容算宽，最后追加隐形弹性列吸收富余。 */
const tableColumns = computed(() => {
  const visible = columnDefs.filter((c) => visibleKeys.value.includes(c.key))
  const cols = visible.map((c) => {
    const values = rows.value.map((r) => (r as any)[c.key])
    return {
      colKey: c.key,
      title: c.label,
      width: colWidthOf(0, c.label, values, c.key === 'amount' ? 'amount' : 'text'),
      ellipsis: false,
      align: c.key === 'amount' ? 'right' : 'left',
      cell: (ctx: any) => String((ctx?.row as any)?.[c.key] ?? ''),
    } as Record<string, any>
  })
  cols.unshift({ colKey: 'row-select', type: 'multiple', width: 46, fixed: undefined } as any)
  return withSpacerColumn(cols)
})

const totalAmount = computed(() => rows.value.reduce((s, r) => s + Number(r.amount || 0), 0))
const footData = computed(() => [{
  'row-select': `合计（共 ${rows.value.length} 条）`,
  amount: totalAmount.value.toFixed(2),
}])
function onSelectChange(keys: any[]) { selectedKeys.value = keys as string[] }
function noop() { /* 静态演示 */ }

// ---------------------------------------------------------------------------
// 设置抽屉：StandardFieldConfigList 两种标准形态
// ---------------------------------------------------------------------------
const demoExtractMode = ref(false)
const demoRules = ref<Record<string, string>>({ 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' })
const dataTypeOptions = [
  { label: '单行文本', value: 'text' }, { label: '多行文本', value: 'textarea' },
  { label: '数字', value: 'number' }, { label: '金额', value: 'amount' },
  { label: '日期', value: 'date' }, { label: '日期时间', value: 'datetime' },
  { label: '月份', value: 'month' }, { label: '附件', value: 'attachment' },
]
const demoRows = ref<StandardFieldRow[]>([
  { key: 'f-name', kind: 'field', name: '名称', label: '名称', dataType: 'text', width: 180, isDefault: true, enabled: true },
  { key: 'f-code', kind: 'field', name: '编号', label: '编号', dataType: 'text', width: 160, isDefault: true, enabled: true },
  { key: 'f-amount', kind: 'field', name: '金额', label: '金额', dataType: 'amount', width: 120, isDefault: true, enabled: true },
  { key: 'f-date', kind: 'field', name: '日期', label: '日期', dataType: 'date', width: 120, isDefault: false, enabled: true },
  { key: 'f-note', kind: 'field', name: '备注', label: '备注', dataType: 'textarea', width: 260, isDefault: false, enabled: true },
])
function onDemoAdd(name: string) {
  demoRows.value.push({
    key: `f-${name}`, kind: 'field', name, label: name, dataType: 'text', width: 140,
    isDefault: false, enabled: true,
  })
}

// ---------------------------------------------------------------------------
// 详情抽屉：8 种数据类型 + 纯变色校验
// ---------------------------------------------------------------------------
const editForm = ref<Record<string, any>>({
  名称: '', 编号: '', 金额: 0, 日期: '', 日期时间: '', 月份: '', 备注: '', 附件: '',
})
const formErrors = ref<Record<string, boolean>>({})
const detailFields: DetailDrawerField[] = [
  { name: '名称', label: '名称', dataType: 'text' },
  { name: '编号', label: '编号', dataType: 'text' },
  { name: '金额', label: '金额', dataType: 'amount' },
  { name: '日期', label: '日期', dataType: 'date' },
  { name: '日期时间', label: '日期时间', dataType: 'datetime' },
  { name: '月份', label: '月份', dataType: 'month' },
  { name: '备注', label: '备注', dataType: 'textarea' },
  { name: '附件', label: '附件', dataType: 'attachment' },
]

function openDetail(row: DemoRow | null) {
  if (!row) { formVisible.value = true; return }
  editForm.value = {
    名称: row.name, 编号: row.code, 金额: row.amount, 日期: row.date,
    日期时间: `${row.date} 09:30:00`, 月份: row.date.slice(0, 7), 备注: '', 附件: '',
  }
  formVisible.value = true
}
function saveDemo() {
  // 纯变色校验：空名称只把控件标红，不弹红字提示条
  formErrors.value = { 名称: !String(editForm.value.名称 || '').trim() }
  if (formErrors.value.名称) {
    MessagePlugin.warning('请填写名称')
    return
  }
  formVisible.value = false
  splitVisible.value = false
  MessagePlugin.success('已保存')
}
</script>

<style scoped lang="less">
.sddemo-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sddemo-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.sddemo-tabs {
  padding: 0 0 4px;
}

.sddemo-settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.sddemo-mode {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--app-text-sm);
  color: var(--td-text-color-secondary);
}

.sddemo-attach {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;

  &.is-error {
    box-shadow: inset 0 0 0 1px var(--td-error-color);
    border-radius: var(--td-radius-default, 3px);
  }
}

.sddemo-attach-hint {
  color: var(--td-text-color-placeholder);
  font-size: var(--app-text-sm);
}

.sddemo-preview {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  min-height: 320px;
  border: 1px dashed var(--td-component-stroke);
  border-radius: 8px;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
}

.sddemo-preview-hint {
  font-size: var(--app-text-sm);
  color: var(--td-text-color-placeholder);
}

.sddemo-split-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
</style>
