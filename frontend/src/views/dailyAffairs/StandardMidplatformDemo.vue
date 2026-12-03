<!--
  中台标准活体样板页（第 86 轮创建，第 87 轮按人事管理 1:1 重建）。

  唯一基准：`HrManagement.vue` 的真实骨架与样式变量 ——
    · StandardPageHeader（无游离操作按钮）
    · DashboardKpiGroup 2 张纯净卡片（无副文案）
    · 实心绿方块子标签（t-radio-group size=small，与人事同款）
    · BusinessFilterBar（搜索 / 起止日期 / 状态哨兵下拉 / 字段 / 设置 / 导入 / 新增）
    · 弹性满高表格 + 单行合计栏（colspan 跨首两列）
    · 设置抽屉（字段列表 + 提取规则列演示，保存即同步内存态）
    · 详情抽屉（form / split 两模式，StandardDetailForm 统一排版）

  约束：仅 URL `/platform/daily-affairs/_standard-demo` 可达；纯前端静态数据，零后端请求。
-->
<template>
  <div class="biz-page demo-page" data-standard-demo>
    <StandardPageHeader title="标准样板" subtitle="中台组件标准演示模板" />

    <div class="overview-group">
      <DashboardKpiGroup :loading="false" :skeleton="false" :cards="kpiCards" :active-type="activeType"
        @card-click="onCardClick" />
    </div>

    <div class="biz-list-view">
      <!-- 实心绿方块子标签：与人事管理「在职人员 / 离职人员」同款。
           第 88 轮：删除右侧多余的记录计数文案（人事页同一位置没有该文案）。 -->
      <div class="demo-subview-bar" data-demo-subview-bar>
        <t-radio-group v-model="subView" size="small" @change="onSubViewChange">
          <t-radio-button v-for="t in subViews" :key="t.value" :value="t.value">{{ t.label }}</t-radio-button>
        </t-radio-group>
      </div>

      <BusinessFilterBar v-model="filterState" :fields="filterFields" search-placeholder="搜索名称、编号或负责人"
        :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
        settings-text="设置" :primary-action="{ text: '新增', icon: 'add' }"
        @columns-change="onColumnsChange" @reset-columns="resetColumns" @select-all-columns="selectAllColumns"
        @filter-change="noop" @settings="openSettings" @primary="openCreate" @clear-selection="selectedKeys = []">
        <template #after-settings>
          <t-button theme="default" variant="outline" size="small" data-demo-import @click="importVisible = true">
            <template #icon><t-icon name="cloud-upload" size="14px" /></template>
            导入
          </t-button>
        </template>
        <template #batch-actions>
          <t-button v-if="selectedKeys.length === 1" theme="default" variant="outline" size="small"
            data-demo-batch-edit @click="openEdit(selectedRows[0])">编辑</t-button>
          <t-button theme="default" variant="outline" size="small" data-demo-batch-export @click="exportRows">导出</t-button>
          <t-button theme="default" variant="outline" size="small" data-demo-batch-print @click="noop">打印</t-button>
          <t-popconfirm content="删除所选记录？" @confirm="deleteSelected">
            <t-button theme="danger" variant="outline" size="small" data-demo-batch-delete>删除</t-button>
          </t-popconfirm>
        </template>
      </BusinessFilterBar>

      <!-- 第 88 轮：与人事管理完全同构 —— .doc-list-scroll（圆角卡片外框）
           > .doc-list-view（相对定位，承载表头遮罩变量 + 提升后的合计行）
           > t-table（sticky 表头，max-height 100%，纵向滚动在卡片内部）。 -->
      <div class="doc-list-scroll" :data-demo-row-count="filteredRows.length">
        <div :class="listViewClass" :style="headerFixStyle">
          <t-table :data="pagedRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
            :max-height="'100%'" :foot-data="footData" :rowspan-and-colspan-in-footer="footSpan"
            :selected-row-keys="selectedKeys" :scroll="tableScroll" sticky-header class="doc-table demo-table"
            :row-class-name="({ row }: any) => (selectedKeys.includes(row.id) ? 'is-selected' : '')"
            @row-click="({ row }: any) => openEdit(row)" @select-change="onSelectChange">
            <template #status="{ row }: any">
              <t-tag v-if="row.status" :theme="statusTagThemeOf('状态', row.status)" variant="light" size="small">
                {{ row.status }}
              </t-tag>
              <span v-else></span>
            </template>
            <template #attach="{ row }: any">
              <button v-if="Number(row.attach || 0) > 0" type="button" class="demo-attach-cell"
                :title="`查看 ${row.attach} 个附件`">{{ row.attach }} 个附件</button>
              <span v-else></span>
            </template>
            <template #empty>
              <BusinessEmptyState compact description="暂无数据" hint="点击右上角新增记录" />
            </template>
          </t-table>
        </div>
      </div>
    </div>

    <!-- 字段设置：保存即同步表格 / 字段筛选 / 编辑抽屉（纯内存） -->
    <StandardSettingDrawer v-model:visible="settingsVisible" title="字段设置"
      storage-key="weknora-demo-settings-width" :show-rules="false" :direct="true" @saved="applyFieldConfig">
      <template #content>
        <div class="demo-settings">
          <div class="demo-settings-bar">
            <span class="demo-settings-label">提取规则列</span>
            <t-switch v-model="extractMode" size="small" data-demo-extract-toggle />
          </div>
          <StandardFieldConfigList :fields="fieldRows" :groups="fieldGroups" :active-group="fieldGroup"
            :data-type-options="dataTypeOptions" :show-extract-rule="extractMode" :rules="demoRules"
            :show-add="true" add-placeholder="新增字段名"
            @update:active-group="(g: string) => (fieldGroup = g)"
            @label-change="(r: any, v: string) => (findField(r.name).label = v)"
            @type-change="(r: any, v: string) => (findField(r.name).dataType = v)"
            @width-change="(r: any, v: number) => (findField(r.name).width = v)"
            @default-change="(r: any, v: boolean) => (findField(r.name).isDefault = v)"
            @enabled-change="(r: any, v: boolean) => (findField(r.name).enabled = v)"
            @rule-change="(r: any, v: string) => (demoRules[r.name] = v)"
            @add="onAddField" />
        </div>
      </template>
    </StandardSettingDrawer>

    <!-- 详情抽屉：表单台账 → 普通双列表单；单据档案 → 左图右表 -->
    <StandardDetailDrawer v-model:visible="formVisible" :title="drawerTitle" mode="form"
      storage-key="weknora-demo-detail-form-width" section-title="档案信息"
      :form="formModel" :fields="drawerFields" :errors="formErrors" :saving="saving" @save="saveRow" />

    <StandardDetailDrawer v-model:visible="splitVisible" :title="drawerTitle" mode="split"
      storage-key="weknora-demo-detail-split-width" section-title="档案信息"
      :form="formModel" :fields="drawerFields" :errors="formErrors" :saving="saving" @save="saveRow">
      <template #preview>
        <div class="demo-paper" data-demo-preview>
          <div class="demo-paper-inner">
            <div class="demo-paper-title">电子发票（普通发票）</div>
            <div class="demo-paper-sub">发票号码 {{ formModel.编号 || '26507000000266963455' }}</div>
            <div v-for="i in 6" :key="i" class="demo-paper-line" :style="{ width: `${92 - i * 7}%` }" />
            <div class="demo-paper-sign">开票日期 {{ formModel.日期 || '2026-11-02' }}</div>
          </div>
        </div>
      </template>
    </StandardDetailDrawer>

    <StandardImportDialog v-model:visible="importVisible" title="导入" module-label="记录" :show-template="false" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import StandardPageHeader from '@/components/business/StandardPageHeader.vue'
import DashboardKpiGroup, { type KpiCard } from '@/components/business/DashboardKpiGroup.vue'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import StandardFieldConfigList, { type StandardFieldRow } from '@/components/business/StandardFieldConfigList.vue'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'
import StandardImportDialog from '@/components/business/StandardImportDialog.vue'
import BusinessFilterBar from './BusinessFilterBar.vue'
import BusinessEmptyState from './BusinessEmptyState.vue'
import { colWidthOf, tableScrollOf, withSpacerColumn } from './columnWidth'
import { installListFootHoistAll } from './listFootHoist'
import { useTableFlatState, flatClassOf } from './useTableFlatState'
import { useTableHeaderFix } from './useTableHeaderFix'
import { statusTagThemeOf } from './hrStatusStyle'
import type { FilterFieldSpec } from './businessFilter'
import type { DetailDrawerField } from '@/components/business/StandardDetailForm.vue'

// ---------------------------------------------------------------------------
// 字段模型（设置抽屉的唯一真相源 → 表格列 / 字段筛选 / 编辑抽屉全部由它派生）
// ---------------------------------------------------------------------------
interface DemoField {
  name: string
  label: string
  dataType: string
  width: number
  isDefault: boolean
  enabled: boolean
  group: 'base' | 'ext'
}

const fields = ref<DemoField[]>([
  { name: '名称', label: '名称', dataType: 'text', width: 180, isDefault: true, enabled: true, group: 'base' },
  { name: '编号', label: '编号', dataType: 'text', width: 150, isDefault: true, enabled: true, group: 'base' },
  { name: '金额', label: '金额', dataType: 'amount', width: 120, isDefault: true, enabled: true, group: 'base' },
  { name: '日期', label: '日期', dataType: 'date', width: 110, isDefault: true, enabled: true, group: 'base' },
  { name: '日期时间', label: '日期时间', dataType: 'datetime', width: 168, isDefault: true, enabled: true, group: 'base' },
  { name: '月份', label: '月份', dataType: 'month', width: 96, isDefault: true, enabled: true, group: 'base' },
  { name: '状态', label: '状态', dataType: 'text', width: 96, isDefault: true, enabled: true, group: 'base' },
  { name: '附件', label: '附件', dataType: 'attachment', width: 110, isDefault: true, enabled: true, group: 'base' },
  { name: '负责人', label: '负责人', dataType: 'text', width: 96, isDefault: false, enabled: true, group: 'ext' },
  { name: '所属公司', label: '所属公司', dataType: 'text', width: 220, isDefault: false, enabled: true, group: 'ext' },
  { name: '备注', label: '备注', dataType: 'textarea', width: 240, isDefault: false, enabled: true, group: 'ext' },
  { name: '归档月', label: '归档月', dataType: 'month', width: 96, isDefault: false, enabled: false, group: 'ext' },
])
const findField = (name: string) => fields.value.find((f) => f.name === name)!

const dataTypeOptions = [
  { label: '单行文本', value: 'text' }, { label: '多行文本', value: 'textarea' },
  { label: '数字', value: 'number' }, { label: '金额', value: 'amount' },
  { label: '日期', value: 'date' }, { label: '日期时间', value: 'datetime' },
  { label: '月份', value: 'month' }, { label: '附件', value: 'attachment' },
]
const demoRules = ref<Record<string, string>>({ 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' })

const fieldGroup = ref('base')
const fieldGroups = computed(() => [
  { key: 'base', label: '基础字段', count: fields.value.filter((f) => f.group === 'base').length },
  { key: 'ext', label: '扩展字段', count: fields.value.filter((f) => f.group === 'ext').length },
])
const fieldRows = computed<StandardFieldRow[]>(() => fields.value
  .filter((f) => f.group === fieldGroup.value)
  .map((f, i) => ({
    key: `${f.name}-${i}`,
    kind: 'field' as const,
    name: f.name,
    label: f.label,
    dataType: f.dataType,
    width: f.width,
    isDefault: f.isDefault,
    enabled: f.enabled,
    itemsToggle: false,
    deletable: true,
    menuOptions: [{ content: '复制', value: 'copy' }],
  })))

function onAddField(name: string) {
  if (fields.value.some((f) => f.name === name)) { MessagePlugin.warning('字段已存在'); return }
  fields.value.push({
    name, label: name, dataType: 'text', width: 120, isDefault: false, enabled: true,
    group: fieldGroup.value as 'base' | 'ext',
  })
}

// ---------------------------------------------------------------------------
// 数据（表单台账 15 条 / 单据档案 8 条）
// ---------------------------------------------------------------------------
interface DemoRow {
  id: string
  kind: 'form' | 'doc'
  archived: boolean
  name: string
  code: string
  amount: number
  date: string
  datetime: string
  month: string
  status: string
  attach: number
  负责人: string
  所属公司: string
  备注: string
  归档月: string
  [k: string]: any
}

const FORM_ROWS: DemoRow[] = [
  { id: 'f1', kind: 'form', archived: false, name: '张伟', code: 'YG-2026-001', amount: 12800, date: '2026-11-02', datetime: '2026-11-02 09:15:00', month: '2026-11', status: '正常', attach: 2, 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 备注: '入职满一年', 归档月: '2026-11' },
  { id: 'f2', kind: 'form', archived: false, name: '李娜', code: 'YG-2026-002', amount: 9600.5, date: '2026-11-03', datetime: '2026-11-03 10:02:11', month: '2026-11', status: '正常', attach: 0, 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f3', kind: 'form', archived: false, name: '王强', code: 'YG-2026-003', amount: 15200, date: '2026-11-05', datetime: '2026-11-05 08:40:30', month: '2026-11', status: '预警', attach: 1, 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 备注: '合同 30 天内到期', 归档月: '2026-11' },
  { id: 'f4', kind: 'form', archived: false, name: '刘敏', code: 'YG-2026-004', amount: 8800, date: '2026-11-06', datetime: '2026-11-06 14:22:08', month: '2026-11', status: '正常', attach: 3, 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f5', kind: 'form', archived: false, name: '陈杰', code: 'YG-2026-005', amount: 23400.75, date: '2026-11-08', datetime: '2026-11-08 16:05:44', month: '2026-11', status: '停用', attach: 0, 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 备注: '已办理离职', 归档月: '2026-11' },
  { id: 'f6', kind: 'form', archived: false, name: '杨帆', code: 'YG-2026-006', amount: 11000, date: '2026-11-09', datetime: '2026-11-09 09:00:00', month: '2026-11', status: '正常', attach: 1, 负责人: '赵磊', 所属公司: '重庆均和汽车运输有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f7', kind: 'form', archived: false, name: '周涛', code: 'YG-2026-007', amount: 7600, date: '2026-11-10', datetime: '2026-11-10 11:18:26', month: '2026-11', status: '空置', attach: 0, 负责人: '赵磊', 所属公司: '重庆均和汽车运输有限公司', 备注: '宿舍床位空置', 归档月: '2026-11' },
  { id: 'f8', kind: 'form', archived: false, name: '吴倩', code: 'YG-2026-008', amount: 13400.25, date: '2026-11-12', datetime: '2026-11-12 13:47:02', month: '2026-11', status: '正常', attach: 2, 负责人: '孙丽', 所属公司: '重庆均和汽车运输有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f9', kind: 'form', archived: false, name: '郑凯', code: 'YG-2026-009', amount: 18900, date: '2026-11-15', datetime: '2026-11-15 09:30:12', month: '2026-11', status: '预警', attach: 1, 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 备注: '体检报告待补', 归档月: '2026-11' },
  { id: 'f10', kind: 'form', archived: false, name: '何静', code: 'YG-2026-010', amount: 10200, date: '2026-11-18', datetime: '2026-11-18 15:12:55', month: '2026-11', status: '正常', attach: 0, 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f11', kind: 'form', archived: false, name: '马超', code: 'YG-2026-011', amount: 21000, date: '2026-11-20', datetime: '2026-11-20 08:05:19', month: '2026-11', status: '正常', attach: 2, 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'f12', kind: 'form', archived: false, name: '冯雪', code: 'YG-2026-012', amount: 6800.4, date: '2026-11-22', datetime: '2026-11-22 17:33:41', month: '2026-11', status: '空置', attach: 0, 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 备注: '公租房空置', 归档月: '2026-11' },
  { id: 'f13', kind: 'form', archived: true, name: '许峰', code: 'YG-2026-013', amount: 14500, date: '2026-10-08', datetime: '2026-10-08 10:10:10', month: '2026-10', status: '停用', attach: 1, 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 备注: '已归档', 归档月: '2026-10' },
  { id: 'f14', kind: 'form', archived: true, name: '邓丽', code: 'YG-2026-014', amount: 9900, date: '2026-10-15', datetime: '2026-10-15 11:11:11', month: '2026-10', status: '停用', attach: 0, 负责人: '刘洋', 所属公司: '重庆均和汽车运输有限公司', 备注: '已归档', 归档月: '2026-10' },
  { id: 'f15', kind: 'form', archived: true, name: '曹阳', code: 'YG-2026-015', amount: 17100.8, date: '2026-10-28', datetime: '2026-10-28 16:16:16', month: '2026-10', status: '停用', attach: 2, 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 备注: '已归档', 归档月: '2026-10' },
]

const DOC_ROWS: DemoRow[] = [
  { id: 'd1', kind: 'doc', archived: false, name: '道路运输经营许可证', code: 'YS-2026-001', amount: 0, date: '2026-11-01', datetime: '2026-11-01 09:00:00', month: '2026-11', status: '正常', attach: 1, 负责人: '王敏', 所属公司: '重庆均和汽车运输有限公司', 备注: '有效期至 2027-10-31', 归档月: '2026-11' },
  { id: 'd2', kind: 'doc', archived: false, name: '车辆行驶证', code: 'XS-2026-002', amount: 0, date: '2026-11-04', datetime: '2026-11-04 10:30:00', month: '2026-11', status: '正常', attach: 2, 负责人: '赵磊', 所属公司: '重庆均和汽车运输有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'd3', kind: 'doc', archived: false, name: '保险单（交强险）', code: 'BX-2026-003', amount: 1860, date: '2026-11-07', datetime: '2026-11-07 14:00:00', month: '2026-11', status: '预警', attach: 1, 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 备注: '30 天内到期', 归档月: '2026-11' },
  { id: 'd4', kind: 'doc', archived: false, name: '二级维护竣工合格证', code: 'WX-2026-004', amount: 2460, date: '2026-11-11', datetime: '2026-11-11 11:20:00', month: '2026-11', status: '正常', attach: 3, 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'd5', kind: 'doc', archived: false, name: '市电账单 2026-11', code: 'DL-2026-005', amount: 126800.55, date: '2026-11-16', datetime: '2026-11-16 08:45:00', month: '2026-11', status: '正常', attach: 1, 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 备注: '', 归档月: '2026-11' },
  { id: 'd6', kind: 'doc', archived: false, name: '道路运输证', code: 'YS-2026-006', amount: 0, date: '2026-11-19', datetime: '2026-11-19 15:05:00', month: '2026-11', status: '停用', attach: 0, 负责人: '孙丽', 所属公司: '重庆均和汽车运输有限公司', 备注: '已注销', 归档月: '2026-11' },
  { id: 'd7', kind: 'doc', archived: true, name: '发票（通行费）', code: 'FP-2026-007', amount: 3260.8, date: '2026-10-12', datetime: '2026-10-12 09:40:00', month: '2026-10', status: '正常', attach: 2, 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 备注: '已归档', 归档月: '2026-10' },
  { id: 'd8', kind: 'doc', archived: true, name: '光伏账单 2026-10', code: 'GF-2026-008', amount: 86400.2, date: '2026-10-25', datetime: '2026-10-25 10:00:00', month: '2026-10', status: '正常', attach: 1, 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 备注: '已归档', 归档月: '2026-10' },
]

const allRows = ref<DemoRow[]>([...FORM_ROWS, ...DOC_ROWS])

// ---------------------------------------------------------------------------
// KPI / 子标签
// ---------------------------------------------------------------------------
const activeType = ref<'form' | 'doc'>('form')
const subView = ref('active')
const subViews = computed(() => (activeType.value === 'form'
  ? [{ value: 'active', label: '在用记录' }, { value: 'archived', label: '归档记录' }]
  : [{ value: 'active', label: '有效单据' }, { value: 'archived', label: '历史单据' }]))

const kpiCards = computed<KpiCard[]>(() => [
  {
    key: 'form', label: '表单台账', icon: 'file',
    value: String(allRows.value.filter((r) => r.kind === 'form').length),
    unit: '条', action: 'type', typeValue: 'form',
  },
  {
    key: 'doc', label: '单据档案', icon: 'folder',
    value: String(allRows.value.filter((r) => r.kind === 'doc').length),
    unit: '份', action: 'type', typeValue: 'doc',
  },
])

function onCardClick(card: KpiCard) {
  if (card.action !== 'type' || !card.typeValue) return
  activeType.value = card.typeValue as 'form' | 'doc'
  subView.value = 'active'
  selectedKeys.value = []
}

function onSubViewChange() { selectedKeys.value = [] }

// ---------------------------------------------------------------------------
// 筛选
// ---------------------------------------------------------------------------
const filterState = ref<Record<string, any>>({ keyword: '', dateRange: [], status: '__all__' })
const filterFields: FilterFieldSpec[] = [
  { key: 'keyword', type: 'keyword', placeholder: '搜索名称、编号或负责人' },
  { key: 'dateRange', type: 'date-range', placeholders: ['开始日期', '结束日期'] },
  {
    key: 'status', type: 'select', placeholder: '全部状态', clearable: false,
    // 非空哨兵：默认「全部状态」，不允许清空成空串
    options: [
      { label: '全部状态', value: '__all__' },
      { label: '正常', value: '正常' }, { label: '预警', value: '预警' },
      { label: '停用', value: '停用' }, { label: '空置', value: '空置' },
    ],
  },
]

const filteredRows = computed(() => {
  const st = filterState.value
  const kw = String(st.keyword || '').trim().toLowerCase()
  const status = String(st.status || '__all__')
  const range = Array.isArray(st.dateRange) ? st.dateRange : []
  return allRows.value.filter((r) => {
    if (r.kind !== activeType.value) return false
    // 默认「在用记录 / 有效单据」展示该台账全部记录；归档标签只筛已归档的子集
    if (subView.value === 'archived' && !r.archived) return false
    if (status !== '__all__' && r.status !== status) return false
    if (range.length === 2 && range[0] && range[1]) {
      if (r.date < range[0] || r.date > range[1]) return false
    }
    if (kw) {
      const hay = [r.name, r.code, r.负责人, r.所属公司, r.备注, r.status, r.month]
        .map((x) => String(x || '').toLowerCase()).join(' ')
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

const pagedRows = computed(() => filteredRows.value)

// ---------------------------------------------------------------------------
// 列（由字段模型派生：启用 + 当前可见）
// ---------------------------------------------------------------------------
const visibleKeys = ref<string[]>(fields.value.filter((f) => f.enabled && f.isDefault).map((f) => f.name))
const columnDefs = computed(() => fields.value.filter((f) => f.enabled).map((f) => ({ key: f.name, label: f.label })))

function onColumnsChange(keys: string[]) { visibleKeys.value = keys }
function resetColumns() { visibleKeys.value = fields.value.filter((f) => f.enabled && f.isDefault).map((f) => f.name) }
function selectAllColumns() { visibleKeys.value = fields.value.filter((f) => f.enabled).map((f) => f.name) }

/** 字段名 → 行数据键（字段模型用中文名，行数据保留英文键，二者在此对齐）。 */
const KEY_OF: Record<string, string> = {
  名称: 'name', 编号: 'code', 金额: 'amount', 日期: 'date',
  日期时间: 'datetime', 月份: 'month', 状态: 'status', 附件: 'attach',
}

function cellText(row: DemoRow, name: string): string {
  const key = KEY_OF[name] || name
  const v = row[key]
  if (v === null || v === undefined) return ''
  if (name === '金额') {
    const n = Number(v)
    return n ? n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ''
  }
  if (name === '附件') return Number(v) > 0 ? `${v} 个附件` : ''
  return String(v)
}

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 }]
  for (const f of fields.value) {
    if (!f.enabled || !visibleKeys.value.includes(f.name)) continue
    // 状态 / 附件列走具名插槽（TDesign 1.19 的 cell 回调不注入 h，禁自绘节点）
    if (f.name === '状态') {
      cols.push({ colKey: 'status', title: '状态', width: f.width })
      continue
    }
    if (f.name === '附件') {
      cols.push({ colKey: 'attach', title: '附件', width: f.width })
      continue
    }
    cols.push({
      colKey: f.name,
      title: f.label,
      width: colWidthOf(f.width, f.label, filteredRows.value.map((r) => r[f.name]), f.dataType),
      ellipsis: f.dataType !== 'textarea',
      align: f.dataType === 'amount' || f.dataType === 'number' ? 'right' : 'left',
      // TDesign 1.19：cell = (_h, params)，第一个参数是 h（本站不注入）
      cell: (_h: any, params: any) => cellText(params?.row || ({} as DemoRow), f.name),
    })
  }
  return withSpacerColumn(cols)
})

// ---------------------------------------------------------------------------
// 表格骨架（与人事管理同一组 composable，几何尺寸因此必然同源）
// ---------------------------------------------------------------------------
const { isTableFlat } = useTableFlatState({ loading: false, rows: filteredRows })
const listViewClass = computed(() => flatClassOf(isTableFlat.value))
const { headerFixStyle } = useTableHeaderFix()
const tableScroll = computed(() => tableScrollOf(fields.value.filter((f) => f.enabled)))

onMounted(() => {
  // 合计行搬出纵向滚动容器并贴卡片底边（第 66 轮机制，与人事页同一入口）
  installListFootHoistAll()
})

const totalAmount = computed(() => filteredRows.value.reduce((s, r) => s + Number(r.amount || 0), 0))
const footData = computed(() => [{
  'row-select': `合计 (共 ${filteredRows.value.length} 条)`,
  金额: totalAmount.value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
}])
/** 合计文案跨「复选框 + 首列」，单行水平展示（否则会被挤成竖排）。 */
const footSpan = computed(() => ({ colIndex }: { colIndex: number }) => (colIndex === 0
  ? { colspan: 2, rowspan: 1 }
  : { colspan: 1, rowspan: 1 }))

// ---------------------------------------------------------------------------
// 选择 / 批量
// ---------------------------------------------------------------------------
const selectedKeys = ref<string[]>([])
const selectedRows = computed(() => allRows.value.filter((r) => selectedKeys.value.includes(r.id)))
function onSelectChange(keys: any[]) { selectedKeys.value = (keys || []) as string[] }
function deleteSelected() {
  const n = selectedKeys.value.length
  allRows.value = allRows.value.filter((r) => !selectedKeys.value.includes(r.id))
  selectedKeys.value = []
  MessagePlugin.success(`已删除 ${n} 条`)
}
function exportRows() { MessagePlugin.info(`导出 ${selectedKeys.value.length} 条（演示，不产生文件）`) }

// ---------------------------------------------------------------------------
// 设置抽屉
// ---------------------------------------------------------------------------
const settingsVisible = ref(false)
const importVisible = ref(false)
const extractMode = ref(false)
function openSettings() {
  extractMode.value = activeType.value === 'doc'
  fieldGroup.value = 'base'
  settingsVisible.value = true
}
function applyFieldConfig() {
  // 六同步（内存态）：字段默认表头 → 表格可见列 → 字段筛选器 → 编辑抽屉
  visibleKeys.value = fields.value.filter((f) => f.enabled && f.isDefault).map((f) => f.name)
  MessagePlugin.success('已保存')
}

// ---------------------------------------------------------------------------
// 详情抽屉（form / split）
// ---------------------------------------------------------------------------
const formVisible = ref(false)
const splitVisible = ref(false)
const saving = ref(false)
const editingId = ref('')
const formErrors = ref<Record<string, boolean>>({})
const formModel = ref<Record<string, any>>({})

const drawerTitle = computed(() => (editingId.value ? '记录详情' : '新增记录'))
const drawerFields = computed<DetailDrawerField[]>(() => fields.value
  .filter((f) => f.enabled)
  .map((f) => ({ name: f.name, label: f.label, dataType: f.dataType })))

function emptyForm(): Record<string, any> {
  const m: Record<string, any> = {}
  for (const f of fields.value) {
    m[f.name] = f.dataType === 'attachment' ? [] : (f.dataType === 'amount' || f.dataType === 'number' ? 0 : '')
  }
  return m
}

function openEdit(row?: DemoRow) {
  if (!row) { openCreate(); return }
  editingId.value = row.id
  const m: Record<string, any> = { ...row }
  m['附件'] = Number(row.attach || 0) > 0
    ? Array.from({ length: Number(row.attach) }, (_, i) => ({ name: `${row.code}-附件${i + 1}.pdf` }))
    : []
  formModel.value = m
  formErrors.value = {}
  if (row.kind === 'doc') splitVisible.value = true
  else formVisible.value = true
}

function openCreate() {
  editingId.value = ''
  formModel.value = emptyForm()
  formErrors.value = {}
  if (activeType.value === 'doc') splitVisible.value = true
  else formVisible.value = true
}

function saveRow() {
  const m = formModel.value
  const errs: Record<string, boolean> = {}
  if (!String(m['名称'] || '').trim()) errs['名称'] = true
  if (Number(m['金额']) < 0) errs['金额'] = true
  formErrors.value = errs
  if (Object.keys(errs).length) {
    MessagePlugin.warning('请检查标红字段')
    return
  }
  saving.value = true
  const attach = Array.isArray(m['附件']) ? m['附件'].length : 0
  const payload: DemoRow = {
    ...(m as any),
    id: editingId.value || `new-${Date.now()}`,
    kind: activeType.value,
    archived: subView.value === 'archived',
    name: String(m['名称'] || ''),
    code: String(m['编号'] || ''),
    amount: Number(m['金额'] || 0),
    date: String(m['日期'] || ''),
    datetime: String(m['日期时间'] || ''),
    month: String(m['月份'] || ''),
    status: String(m['状态'] || ''),
    attach,
    负责人: String(m['负责人'] || ''),
    所属公司: String(m['所属公司'] || ''),
    备注: String(m['备注'] || ''),
    归档月: String(m['归档月'] || ''),
  }
  const idx = allRows.value.findIndex((r) => r.id === payload.id)
  if (idx >= 0) allRows.value.splice(idx, 1, payload)
  else allRows.value.unshift(payload)
  saving.value = false
  formVisible.value = false
  splitVisible.value = false
  MessagePlugin.success('已保存')
}

function noop() { /* 演示占位 */ }
</script>

<style scoped lang="less">
/* 骨架尺寸逐项对齐 HrManagement.vue 的同名规则（24px 外边距来自 .biz-page，
   这里只补页面自用的 flex 约束）。数值改动必须与人事页同步，否则像素比对必然失败。 */
.demo-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  flex: 1;
}

.overview-group { flex: 0 0 auto; }
.biz-list-view { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }

/* 实心绿方块子标签：与人事管理 .hr-subview-bar 同款（gap 16 / padding 2 0 / mb 14） */
.demo-subview-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 2px 0;
  margin-bottom: 14px;
  flex: 0 0 auto;
}

/* 合计行文案单行：与人事页 `.biz-foot-host > table.biz-foot-table td` 的
   nowrap / 40px 同值（极窄窗口下也不折行、不竖排）。 */
.demo-page :deep(.biz-foot-host td) {
  white-space: nowrap;
}

.demo-attach-cell {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--td-brand-color);
  font-size: 12px;
  cursor: pointer;
}

.demo-settings {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.demo-settings-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: var(--app-text-sm);
  color: var(--td-text-color-secondary);
}

/* 分栏左侧：撑满高度、居中的示例票据（纯 CSS，不挂预览器） */
.demo-paper {
  flex: 1 1 auto;
  display: flex;
  align-items: stretch;
  justify-content: center;
  min-height: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--td-bg-color-secondarycontainer);
  overflow: hidden;
}

.demo-paper-inner {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 22px 20px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 4px;
  background: #fff;
  box-shadow: 0 1px 6px rgba(15, 23, 42, 0.06);
  overflow: hidden;
}

.demo-paper-title {
  font-size: 16px;
  font-weight: 600;
  text-align: center;
  color: var(--td-text-color-primary);
}

.demo-paper-sub {
  font-size: 12px;
  text-align: center;
  color: var(--td-text-color-secondary);
}

.demo-paper-line {
  height: 8px;
  border-radius: 4px;
  background: var(--td-bg-color-component);
}

.demo-paper-sign {
  margin-top: auto;
  font-size: 12px;
  text-align: right;
  color: var(--td-text-color-secondary);
}
</style>

<style>
/* 共享列表样式（第 88 轮补齐）。
 *
 * Demo 此前完全没有引入这份样式，`.biz-page` 的 padding 24/32、`.doc-list-scroll`
 * 的 1px 边框 + 9px 圆角 + 卡片底色、表头整行底色全都不生效 —— 表现就是标题贴顶、
 * 表格没有卡片外框、合计行掉出视口。
 *
 * `@import` 必须是本块第一条语句（CSS 规范硬约束）：只要前面出现哪怕一条规则，
 * Vite 就会整条丢弃该 @import（人事页第 88 轮踩过同一个坑）。
 */
@import './styles/business-list-shared.css';
</style>
