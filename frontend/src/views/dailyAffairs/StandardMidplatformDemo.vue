<!--
  中台标准活体样板页（第 86 轮创建；第 87/88 轮按人事骨架对齐；第 89 轮沙盒精修；
  第 90 轮按返工要求改为**复用生产组件**）。

  骨架基准：`HrManagement.vue`（页头 / 2 张 KPI / 子标签 / 工具栏 / 圆角卡片表格 / 单行合计）。

  第 90 轮的关键变化（针对第 89 轮的返工项）：
    · 设置抽屉不再自造字段列表 —— 直接用生产 `StandardFieldConfigList`
      （新增可选 `showRequired` 列，业务页不传即零影响），分组胶囊、行卡片、
      开关尺寸、复制/删除确认全部与「花名册设置 / 劳动合同设置」同源；
    · 编辑抽屉不再自造壳 —— 直接用 `StandardDetailDrawer` + `StandardDetailForm`
      （人事同款：84px 左标签、双列栅格、校验只变色），仅在两个字段上做插槽级定制：
      `状态` 渲染为纯语义彩色文字（无 input / 无下拉框），`附件` 提供左扩预览入口；
    · 附件预览改为宽屏分栏：抽屉动画扩到 1180px，左侧 55% 预览画布，右侧单列表单。

  §12 沙盒隔离：本轮仅按授权修改 `PanelResizeHandle`、`StandardFieldConfigList`、
  `SourceFieldPicker` 三处共享文件，其余全部在本文件与 `demo/` 内。
-->
<template>
  <div class="biz-page demo-page" data-standard-demo>
    <StandardPageHeader title="标准样板" subtitle="中台组件标准演示模板" />

    <div class="overview-group" data-demo-kpi-group>
      <DashboardKpiGroup :loading="false" :skeleton="false" :cards="kpiCards" :active-type="activeCard"
        @card-click="onCardClick" />
    </div>

    <div class="biz-list-view">
      <div class="demo-subview-bar" data-demo-subview-bar>
        <t-radio-group v-model="subView" size="small" @change="onSubViewChange">
          <t-radio-button v-for="t in subViews" :key="t.value" :value="t.value">{{ t.label }}</t-radio-button>
        </t-radio-group>
      </div>

      <BusinessFilterBar v-model="filterState" :fields="filterFields" search-placeholder="搜索名称、编号、负责人或身份证"
        :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
        :show-refresh="false" settings-text="设置" :primary-action="{ text: '新增', icon: 'add' }"
        @columns-change="onColumnsChange" @reset-columns="resetColumns" @select-all-columns="selectAllColumns"
        @filter-change="applyFilter" @settings="openSettings" @primary="openCreate"
        @clear-selection="selectedKeys = []">
        <template #after-settings>
          <t-button theme="default" variant="outline" size="small" data-demo-import @click="importVisible = true">
            <template #icon><t-icon name="cloud-upload" size="14px" /></template>
            导入
          </t-button>
        </template>
        <template #batch-actions>
          <t-button theme="default" variant="outline" size="small" data-demo-batch-print @click="openPrint">
            打印列表
          </t-button>
          <t-button theme="default" variant="outline" size="small" data-demo-batch-export @click="exportRows">导出</t-button>
          <template v-if="activeCard === 'doc'">
            <t-button theme="default" variant="outline" size="small" data-demo-batch-print-file
              @click="mockAction('打印文件')">打印文件</t-button>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-reextract
              @click="mockAction('重新提取')">重新提取</t-button>
          </template>
          <t-popconfirm theme="warning" :content="`删除所选 ${selectedKeys.length} 条记录？`"
            :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
            @confirm="deleteSelected">
            <t-button theme="danger" variant="outline" size="small" data-demo-batch-delete>删除</t-button>
          </t-popconfirm>
        </template>
      </BusinessFilterBar>

      <div class="doc-list-scroll" ref="scrollEl" :data-demo-row-count="filteredRows.length">
        <div :class="listViewClass" :style="headerFixStyle">
          <t-table :data="pagedRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
            :max-height="'100%'" :foot-data="footData" :rowspan-and-colspan-in-footer="footSpan"
            :selected-row-keys="selectedKeys" :scroll="tableScroll" sticky-header class="doc-table demo-table"
            :row-class-name="({ row }: any) => (selectedKeys.includes(row.id) ? 'is-selected' : '')"
            @row-click="({ row }: any) => openEdit(row)" @select-change="onSelectChange">
            <template #status="{ row }: any">
              <span v-if="row['状态']" class="demo-status" :class="`is-${statusToneOf(row['状态'])}`">{{ row['状态'] }}</span>
              <span v-else></span>
            </template>
            <template #attach="{ row }: any">
              <button v-if="attachmentCount(row) > 0" type="button" class="demo-attach-cell"
                :title="`查看 ${attachmentCount(row)} 个附件`">{{ attachmentCount(row) }} 个附件</button>
              <span v-else></span>
            </template>
            <template #empty>
              <BusinessEmptyState compact description="暂无数据" hint="点击右上角新增记录" />
            </template>
          </t-table>
        </div>
      </div>
    </div>

    <!-- 设置抽屉：生产组件直用，仅内容区由本页接管 -->
    <StandardSettingDrawer v-model:visible="settingsVisible" :title="`${cardLabel(activeCard)}设置`"
      storage-key="weknora-demo-settings-width" :show-rules="false" :direct="true" @saved="onSettingsSaved">
      <template #content>
        <div class="demo-settings" data-demo-settings>
          <div class="demo-settings-bar">
            <div class="demo-settings-toggle">
              <span class="demo-settings-label">提取规则列</span>
              <t-switch v-model="extractMode" size="small" data-demo-extract-toggle />
            </div>
            <div class="demo-settings-toggle">
              <span class="demo-settings-label">高级模式</span>
              <t-switch v-model="advancedMode" size="small" data-demo-advanced-toggle />
            </div>
          </div>

          <div class="demo-groups" data-demo-groups>
            <button v-for="g in draftGroups" :key="g.key" type="button" class="sfcf-group-tab"
              :class="{ active: g.key === settingsGroup }" :data-demo-group="g.key"
              @click="settingsGroup = g.key as any">
              {{ g.label }}
              <span class="sfcf-group-count">{{ g.count }}</span>
            </button>
          </div>

          <StandardFieldConfigList v-if="settingsGroup !== 'advanced'" :fields="sfclRows" :groups="[]"
            show-required :show-extract-rule="extractMode" :rules="draftRules"
            :data-type-options="dataTypeOptions" :show-add="false"
            :dragging-key="dragKey" :del-name="delName"
            @label-change="onLabelChange" @type-change="onTypeChange" @width-change="onWidthChange"
            @required-change="onRequiredChange" @default-change="onDefaultChange"
            @enabled-change="onEnabledChange" @rule-change="onRuleChange"
            @menu="onFieldMenu" @remove="onFieldRemove" @del-visible="delName = $event"
            @drag-start="dragKey = $event?.name || ''" @drag-end="dragKey = ''" @drop="onFieldDrop">
            <template #name="{ row }">
              <!-- 引用字段：浅绿来源标签 + 可改别名（与「劳动合同设置」同构） -->
              <div v-if="row.refSource" class="demo-ref-row" :data-demo-ref-row="row.name">
                <span class="demo-ref-badge">{{ cardLabel(row.refSource.card as CardKey) }}</span>
                <t-input :model-value="row.label" size="small" placeholder="显示名称" class="demo-ref-alias"
                  @update:model-value="(v: string) => onLabelChange(row, v)" />
              </div>
              <t-input v-else :model-value="row.label" size="small" placeholder="字段名"
                :disabled="row.locked" @update:model-value="(v: string) => onLabelChange(row, v)" />
            </template>
          </StandardFieldConfigList>

          <div v-else class="demo-advanced" data-demo-advanced-panel>
            <div class="demo-advanced-title">自定义 Prompt</div>
            <t-textarea v-model="draftPrompt" :autosize="{ minRows: 8, maxRows: 16 }"
              placeholder="描述该卡片需要模型提取的字段与判定口径" data-demo-prompt />
            <div class="demo-advanced-hint">与「提取规则列」互补：这里约束整体提取意图，字段级正则负责兜底。</div>
          </div>

          <!-- 底部：与「劳动合同设置」同款引用搜索（浮层不被裁剪，见 SourceFieldPicker 第 90 轮修复） -->
          <div class="demo-ref-search" data-demo-ref>
            <div class="demo-ref-title">搜索并引用模块内其它列表字段</div>
            <DemoRefPicker :options="refOptions" :exclude="draftRefKeys"
              placeholder="搜索并引用其它卡片的字段（如 金额、所属公司）" @select="onRefSelect" />
          </div>
        </div>
      </template>
    </StandardSettingDrawer>

    <!-- 编辑抽屉：人事同款基座；预览打开时切分栏并扩宽 -->
    <StandardDetailDrawer v-model:visible="recordVisible" :title="recordTitle"
      :mode="previewOpen ? 'split' : 'form'" :width="previewOpen ? '1180px' : ''"
      :min-width="previewOpen ? 1000 : 0" :max-width="1400"
      :storage-key="previewOpen ? 'weknora-demo-record-split-width' : 'weknora-demo-record-width'"
      section-title="档案信息" :form="formModel" :fields="drawerFormFields" :errors="formErrors"
      :saving="saving" @save="saveRow" @cancel="onRecordCancel">
      <template #preview>
        <div class="demo-preview" data-demo-attach-preview>
          <div class="demo-preview-head">
            <div class="demo-preview-name" :title="currentAttachment?.name">{{ currentAttachment?.name || '附件预览' }}</div>
            <div class="demo-preview-tools">
              <span class="demo-preview-seq" data-demo-attach-seq>{{ previewIndex + 1 }} / {{ formAttachments.length }}</span>
              <t-button variant="text" size="small" shape="square" data-demo-attach-prev
                :disabled="previewIndex <= 0" @click="onPreviewStep(-1)">
                <template #icon><t-icon name="chevron-left" size="16px" /></template>
              </t-button>
              <t-button variant="text" size="small" shape="square" data-demo-attach-next
                :disabled="previewIndex >= formAttachments.length - 1" @click="onPreviewStep(1)">
                <template #icon><t-icon name="chevron-right" size="16px" /></template>
              </t-button>
              <t-button variant="text" size="small" shape="square" data-demo-attach-close @click="previewOpen = false">
                <template #icon><t-icon name="close" size="16px" /></template>
              </t-button>
            </div>
          </div>
          <div class="demo-preview-stage">
            <div class="demo-paper">
              <div class="demo-paper-title">附件预览</div>
              <div class="demo-paper-sub">{{ currentAttachment?.name || '' }}</div>
              <div v-for="i in 8" :key="i" class="demo-paper-line" :style="{ width: `${94 - i * 7}%` }" />
              <div class="demo-paper-foot">演示数据 · 非真实文件</div>
            </div>
          </div>
        </div>
      </template>

      <div class="demo-form-wrap">
        <StandardDetailForm :fields="drawerFormFields" :form="formModel" :errors="formErrors"
          section-title="档案信息" :two-column="!previewOpen">
          <!-- 状态：纯语义彩色文字，无 input / 无下拉框 -->
          <template #field-状态="{ field }">
            <span class="demo-status is-plain" :class="`is-${statusToneOf(String(formModel[field.name] || ''))}`"
              data-demo-status-text>{{ formModel[field.name] || '' }}</span>
          </template>

          <!-- 附件：预览走左侧扩栏，删除二次确认 -->
          <template #field-附件>
            <div class="demo-attach" data-demo-attach-field>
              <div v-for="(a, i) in formAttachments" :key="a.name" class="demo-attach-item" :data-demo-attach-item="a.name">
                <t-icon name="file" size="14px" class="demo-attach-icon" />
                <span class="demo-attach-name" :title="a.name">{{ a.name }}</span>
                <t-button variant="text" size="small" data-demo-attach-open @click="openPreview(i)">预览</t-button>
                <t-popconfirm theme="warning" placement="left" content="删除该附件？"
                  :confirm-btn="{ content: '删除', theme: 'danger' }" :cancel-btn="{ content: '取消' }"
                  @confirm="onAttachRemove(i)">
                  <t-button variant="text" size="small" theme="danger" data-demo-attach-del>删除</t-button>
                </t-popconfirm>
              </div>
              <div v-if="!formAttachments.length" class="demo-attach-empty">暂无附件</div>
            </div>
          </template>
        </StandardDetailForm>

        <!-- 源文件预览：单栏模式下折叠在表单下方，默认收起 -->
        <div v-if="!previewOpen && activeCard === 'doc'" class="demo-source" data-demo-source>
          <button type="button" class="demo-source-toggle" data-demo-source-toggle @click="sourceOpen = !sourceOpen">
            <t-icon :name="sourceOpen ? 'chevron-up' : 'chevron-down'" size="14px" />
            {{ sourceOpen ? '收起源文件预览' : '展开源文件预览' }}
          </button>
          <div v-if="sourceOpen" class="demo-source-stage" data-demo-source-panel>
            <div class="demo-paper">
              <div class="demo-paper-title">源文件</div>
              <div class="demo-paper-sub">{{ formModel['名称'] || '未命名单据' }}</div>
              <div v-for="i in 6" :key="i" class="demo-paper-line" :style="{ width: `${90 - i * 9}%` }" />
              <div class="demo-paper-foot">演示画面 · 非真实文件渲染</div>
            </div>
          </div>
        </div>
      </div>
    </StandardDetailDrawer>

    <StandardImportDialog v-model:visible="importVisible" title="导入" module-label="记录" :show-template="true"
      :on-download="downloadTemplate" @imported="onImported" />

    <DemoListPrint v-model:visible="printVisible" title="打印预览" :paper-title="printPaperTitle"
      :subtitle="printSubtitle" :headers="printHeaders" :rows="printRows" :foot-text="printFootText" />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import StandardPageHeader from '@/components/business/StandardPageHeader.vue'
import DashboardKpiGroup, { type KpiCard } from '@/components/business/DashboardKpiGroup.vue'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import StandardDetailDrawer from '@/components/business/StandardDetailDrawer.vue'
import StandardDetailForm from '@/components/business/StandardDetailForm.vue'
import StandardImportDialog from '@/components/business/StandardImportDialog.vue'
import StandardFieldConfigList, { type StandardFieldRow } from '@/components/business/StandardFieldConfigList.vue'
import BusinessFilterBar from './BusinessFilterBar.vue'
import BusinessEmptyState from './BusinessEmptyState.vue'
import { tableScrollOf, withSpacerColumn } from './columnWidth'
import { installListFootHoistAll } from './listFootHoist'
import { useTableFlatState, flatClassOf } from './useTableFlatState'
import { useTableHeaderFix } from './useTableHeaderFix'
import { budgetColumnWidths, type BudgetColumnInput } from './demo/columnBudget'
import { validateForm, isValid, syncBirthdayFromIdCard } from './demo/demoValidation'
import { downloadXlsxTemplate } from './demo/demoXlsx'
import DemoListPrint from './demo/DemoListPrint.vue'
import DemoRefPicker, { type DemoRefOption } from './demo/DemoRefPicker.vue'
import type { FilterFieldSpec } from './businessFilter'

// ---------------------------------------------------------------------------
// 卡片与字段模型（每张卡片各自一套字段配置）
// ---------------------------------------------------------------------------
type CardKey = 'form' | 'doc'

const CARDS: Array<{ key: CardKey; label: string; unit: string; icon: string }> = [
  { key: 'form', label: '表单台账', unit: '条', icon: 'file' },
  { key: 'doc', label: '单据档案', unit: '份', icon: 'folder' },
]
const cardLabel = (k: CardKey) => CARDS.find((c) => c.key === k)?.label || ''

/** Demo 自有字段模型（不复用行模型的可选字段，避免 name/label 变可选）。 */
interface DemoField {
  name: string
  label: string
  dataType: string
  width: number
  required: boolean
  isDefault: boolean
  enabled: boolean
  group: 'base' | 'ext'
  locked?: boolean
  lockReason?: string
  deletable?: boolean
  menuOptions?: Array<{ content: string; value: string }>
  refSource?: { card: CardKey; field: string }
}

const dataTypeOptions = [
  { label: '单行文本', value: 'text' }, { label: '多行文本', value: 'textarea' },
  { label: '数字', value: 'number' }, { label: '金额', value: 'amount' },
  { label: '日期', value: 'date' }, { label: '日期时间', value: 'datetime' },
  { label: '月份', value: 'month' }, { label: '状态', value: 'status' },
  { label: '附件', value: 'attachment' },
]

const mkField = (name: string, dataType: string, opt: Partial<DemoField> = {}): DemoField => ({
  name, label: name, dataType, width: 0, required: false, isDefault: true, enabled: true,
  group: 'base', deletable: true, menuOptions: [{ content: '复制字段', value: 'copy' }, { content: '删除字段', value: 'delete' }],
  ...opt,
})

const FIELDS: Record<CardKey, DemoField[]> = {
  form: [
    mkField('名称', 'text', { required: true }),
    mkField('编号', 'text'),
    mkField('金额', 'amount'),
    mkField('日期', 'date'),
    mkField('状态', 'status', { locked: true, lockReason: '系统状态字段：由业务流转维护，不可删除' }),
    mkField('附件', 'attachment'),
    mkField('负责人', 'text', { group: 'ext', isDefault: false }),
    mkField('所属公司', 'text', { group: 'ext', isDefault: false }),
    mkField('身份证号', 'text', { group: 'ext', isDefault: false }),
    mkField('出生日期', 'date', { group: 'ext', isDefault: false }),
    mkField('创建时间', 'datetime', { group: 'ext', isDefault: false }),
    mkField('备注', 'textarea', { group: 'ext', isDefault: false }),
  ],
  doc: [
    mkField('名称', 'text', { required: true }),
    mkField('编号', 'text'),
    mkField('金额', 'amount'),
    mkField('日期', 'date'),
    mkField('状态', 'status', { locked: true, lockReason: '系统状态字段：由业务流转维护，不可删除' }),
    mkField('附件', 'attachment'),
    mkField('所属公司', 'text', { group: 'ext', isDefault: false }),
    mkField('备注', 'textarea', { group: 'ext', isDefault: false }),
  ],
}

const fieldsByCard = ref<Record<CardKey, DemoField[]>>({
  form: FIELDS.form.map((f) => ({ ...f })),
  doc: FIELDS.doc.map((f) => ({ ...f })),
})
const promptByCard = ref<Record<CardKey, string>>({
  form: '从表单原文中提取：姓名、编号、金额、日期、状态；金额取合计金额。',
  doc: '从单据原文中提取：单据名称、编号、开票金额、开票日期、状态；证照类取有效期截止日。',
})

// ---------------------------------------------------------------------------
// 数据
// ---------------------------------------------------------------------------
interface DemoRow {
  id: string
  card: CardKey
  archived: boolean
  名称: string
  编号: string
  金额: number
  日期: string
  状态: string
  附件: Array<{ name: string }>
  负责人?: string
  所属公司?: string
  身份证号?: string
  出生日期?: string
  创建时间?: string
  备注?: string
  [k: string]: any
}

const rows = ref<DemoRow[]>([
  { id: 'f1', card: 'form', archived: false, 名称: '张伟', 编号: 'YG-2026-001', 金额: 12800, 日期: '2026-11-02', 状态: '正常', 附件: [{ name: '劳动合同-张伟.pdf' }, { name: '身份证正面.jpg' }], 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 身份证号: '500101198805120015', 出生日期: '1988-05-12', 备注: '入职满一年' },
  { id: 'f2', card: 'form', archived: false, 名称: '李娜', 编号: 'YG-2026-002', 金额: 9600.5, 日期: '2026-11-03', 状态: '正常', 附件: [], 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 身份证号: '500101199203180023', 出生日期: '1992-03-18', 备注: '' },
  { id: 'f3', card: 'form', archived: false, 名称: '王强', 编号: 'YG-2026-003', 金额: 15200, 日期: '2026-11-05', 状态: '预警', 附件: [{ name: '续签提醒.docx' }], 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 身份证号: '500103197911040033', 出生日期: '1979-11-04', 备注: '合同 30 天内到期' },
  { id: 'f4', card: 'form', archived: false, 名称: '刘敏', 编号: 'YG-2026-004', 金额: 8800, 日期: '2026-11-06', 状态: '正常', 附件: [{ name: '入职登记表.pdf' }, { name: '学历证书.pdf' }, { name: '体检报告.pdf' }], 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 身份证号: '500104199507220046', 出生日期: '1995-07-22', 备注: '' },
  { id: 'f5', card: 'form', archived: false, 名称: '陈杰', 编号: 'YG-2026-005', 金额: 23400.75, 日期: '2026-11-08', 状态: '停用', 附件: [], 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 身份证号: '500101198602090055', 出生日期: '1986-02-09', 备注: '已办理离职' },
  { id: 'f6', card: 'form', archived: false, 名称: '杨帆', 编号: 'YG-2026-006', 金额: 11000, 日期: '2026-11-09', 状态: '正常', 附件: [{ name: '岗位说明书.pdf' }], 负责人: '赵磊', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500112199101150068', 出生日期: '1991-01-15', 备注: '' },
  { id: 'f7', card: 'form', archived: false, 名称: '周涛', 编号: 'YG-2026-007', 金额: 7600, 日期: '2026-11-10', 状态: '空置', 附件: [], 负责人: '赵磊', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500113199408300071', 出生日期: '1994-08-30', 备注: '宿舍床位空置' },
  { id: 'f8', card: 'form', archived: false, 名称: '吴倩', 编号: 'YG-2026-008', 金额: 13400.25, 日期: '2026-11-12', 状态: '正常', 附件: [{ name: '劳动合同-吴倩.pdf' }, { name: '银行卡.jpg' }], 负责人: '孙丽', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500101199612060081', 出生日期: '1996-12-06', 备注: '' },
  { id: 'f9', card: 'form', archived: false, 名称: '郑凯', 编号: 'YG-2026-009', 金额: 18900, 日期: '2026-11-15', 状态: '预警', 附件: [{ name: '体检报告待补.txt' }], 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 身份证号: '500103198709190091', 出生日期: '1987-09-19', 备注: '体检报告待补' },
  { id: 'f10', card: 'form', archived: false, 名称: '何静', 编号: 'YG-2026-010', 金额: 10200, 日期: '2026-11-18', 状态: '正常', 附件: [], 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 身份证号: '500104199304270107', 出生日期: '1993-04-27', 备注: '' },
  { id: 'f11', card: 'form', archived: false, 名称: '马超', 编号: 'YG-2026-011', 金额: 21000, 日期: '2026-11-20', 状态: '正常', 附件: [{ name: '劳动合同-马超.pdf' }, { name: '社保缴费证明.pdf' }], 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 身份证号: '500101198011110114', 出生日期: '1980-11-11', 备注: '' },
  { id: 'f12', card: 'form', archived: false, 名称: '冯雪', 编号: 'YG-2026-012', 金额: 6800.4, 日期: '2026-11-22', 状态: '空置', 附件: [], 负责人: '王敏', 所属公司: '重庆星达铜业有限公司', 身份证号: '500112199709030128', 出生日期: '1997-09-03', 备注: '公租房空置' },
  { id: 'f13', card: 'form', archived: true, 名称: '许峰', 编号: 'YG-2026-013', 金额: 14500, 日期: '2026-10-08', 状态: '停用', 附件: [{ name: '离职证明.pdf' }], 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 身份证号: '500113197806240132', 出生日期: '1978-06-24', 备注: '已归档' },
  { id: 'f14', card: 'form', archived: true, 名称: '邓丽', 编号: 'YG-2026-014', 金额: 9900, 日期: '2026-10-15', 状态: '停用', 附件: [], 负责人: '刘洋', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500101199502170140', 出生日期: '1995-02-17', 备注: '已归档' },
  { id: 'f15', card: 'form', archived: true, 名称: '曹阳', 编号: 'YG-2026-015', 金额: 17100.8, 日期: '2026-10-28', 状态: '停用', 附件: [{ name: '离职证明.pdf' }, { name: '交接清单.pdf' }], 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 身份证号: '500103199812250157', 出生日期: '1998-12-25', 备注: '已归档' },

  { id: 'd1', card: 'doc', archived: false, 名称: '道路运输经营许可证', 编号: 'YS-2026-001', 金额: 0, 日期: '2026-11-01', 状态: '正常', 附件: [{ name: '道路运输经营许可证.pdf' }], 所属公司: '重庆均和汽车运输有限公司', 备注: '有效期至 2027-10-31' },
  { id: 'd2', card: 'doc', archived: false, 名称: '车辆行驶证', 编号: 'XS-2026-002', 金额: 0, 日期: '2026-11-04', 状态: '正常', 附件: [{ name: '行驶证正页.jpg' }, { name: '行驶证副页.jpg' }], 所属公司: '重庆均和汽车运输有限公司', 备注: '' },
  { id: 'd3', card: 'doc', archived: false, 名称: '保险单（交强险）', 编号: 'BX-2026-003', 金额: 1860, 日期: '2026-11-07', 状态: '预警', 附件: [{ name: '交强险保单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '30 天内到期' },
  { id: 'd4', card: 'doc', archived: false, 名称: '二级维护竣工合格证', 编号: 'WX-2026-004', 金额: 2460, 日期: '2026-11-11', 状态: '正常', 附件: [{ name: '维护记录.pdf' }, { name: '竣工合格证.pdf' }, { name: '结算单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '' },
  { id: 'd5', card: 'doc', archived: false, 名称: '市电账单 2026-11', 编号: 'DL-2026-005', 金额: 126800.55, 日期: '2026-11-16', 状态: '正常', 附件: [{ name: '市电账单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '' },
  { id: 'd6', card: 'doc', archived: false, 名称: '道路运输证', 编号: 'YS-2026-006', 金额: 0, 日期: '2026-11-19', 状态: '停用', 附件: [], 所属公司: '重庆均和汽车运输有限公司', 备注: '已注销' },
  { id: 'd7', card: 'doc', archived: true, 名称: '发票（通行费）', 编号: 'FP-2026-007', 金额: 3260.8, 日期: '2026-10-12', 状态: '正常', 附件: [{ name: '通行费发票.pdf' }, { name: '行程单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '已归档' },
  { id: 'd8', card: 'doc', archived: true, 名称: '光伏账单 2026-10', 编号: 'GF-2026-008', 金额: 86400.2, 日期: '2026-10-25', 状态: '正常', 附件: [{ name: '光伏结算单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '已归档' },
])

// ---------------------------------------------------------------------------
// 卡片 / 子标签 / 可见列
// ---------------------------------------------------------------------------
const activeCard = ref<CardKey>('form')
const subView = ref('active')
const visibleByCard = ref<Record<CardKey, string[]>>({
  form: FIELDS.form.filter((f) => f.enabled && f.isDefault).map((f) => f.name),
  doc: FIELDS.doc.filter((f) => f.enabled && f.isDefault).map((f) => f.name),
})
const visibleKeys = computed(() => visibleByCard.value[activeCard.value])

const subViews = computed(() => (activeCard.value === 'form'
  ? [{ value: 'active', label: '在用记录' }, { value: 'archived', label: '归档记录' }]
  : [{ value: 'active', label: '有效单据' }, { value: 'archived', label: '历史单据' }]))

const kpiCards = computed<KpiCard[]>(() => CARDS.map((c) => ({
  key: c.key, label: c.label, icon: c.icon,
  value: String(rows.value.filter((r) => r.card === c.key).length),
  unit: c.unit, action: 'type', typeValue: c.key,
})))

function onCardClick(card: KpiCard) {
  if (card.action !== 'type' || !card.typeValue) return
  activeCard.value = card.typeValue as CardKey
  subView.value = 'active'
  selectedKeys.value = []
}
function onSubViewChange() { selectedKeys.value = [] }

function onColumnsChange(keys: string[]) { visibleByCard.value[activeCard.value] = keys }
function resetColumns() {
  visibleByCard.value[activeCard.value] = fieldsByCard.value[activeCard.value]
    .filter((f) => f.enabled && f.isDefault).map((f) => f.name)
}
function selectAllColumns() {
  visibleByCard.value[activeCard.value] = fieldsByCard.value[activeCard.value]
    .filter((f) => f.enabled).map((f) => f.name)
}

const columnDefs = computed(() => fieldsByCard.value[activeCard.value]
  .filter((f) => f.enabled)
  .map((f) => ({ key: f.name, label: f.label })))

// ---------------------------------------------------------------------------
// 筛选
// ---------------------------------------------------------------------------
const filterState = ref<Record<string, any>>({ keyword: '', dateRange: [], status: '__all__' })
const filterFields: FilterFieldSpec[] = [
  { key: 'keyword', type: 'keyword', placeholder: '搜索名称、编号、负责人或身份证' },
  { key: 'dateRange', type: 'date-range', placeholders: ['开始日期', '结束日期'] },
  {
    key: 'status', type: 'select', placeholder: '全部状态', clearable: false,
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
  return rows.value.filter((r) => {
    if (r.card !== activeCard.value) return false
    if (subView.value === 'archived' && !r.archived) return false
    if (status !== '__all__' && r['状态'] !== status) return false
    if (range.length === 2 && range[0] && range[1]) {
      if (r['日期'] < range[0] || r['日期'] > range[1]) return false
    }
    if (kw) {
      const hay = Object.entries(r)
        .filter(([k]) => k !== 'id' && k !== 'card' && k !== '附件' && k !== 'archived')
        .map(([, v]) => String(v ?? '').toLowerCase()).join(' ')
      if (!hay.includes(kw)) return false
    }
    return true
  })
})

const pagedRows = computed(() => filteredRows.value)
const applyFilter = () => { selectedKeys.value = [] }

// ---------------------------------------------------------------------------
// 取值 / 格式化（唯一出口）
// ---------------------------------------------------------------------------
function valueOf(row: DemoRow, f: { name: string; refSource?: { field: string } }): any {
  if (f.refSource) return row[f.refSource.field] ?? ''
  return row[f.name] ?? ''
}
const money = (v: any): string => {
  if (v === '' || v === null || v === undefined) return ''
  const n = Number(v)
  if (!Number.isFinite(n)) return ''
  return n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}
const attachmentCount = (row: DemoRow): number => (Array.isArray(row['附件']) ? row['附件'].length : 0)

function cellText(row: DemoRow, f: DemoField): string {
  const v = valueOf(row, f)
  if (v === null || v === undefined) return ''
  if (f.dataType === 'amount') return money(v)
  if (f.dataType === 'attachment') {
    const list = Array.isArray(v) ? v : []
    return list.length > 0 ? `${list.length} 个附件` : ''
  }
  return String(v)
}

function statusToneOf(v: string): 'ok' | 'warn' | 'danger' | 'idle' {
  if (v === '正常') return 'ok'
  if (v === '预警') return 'warn'
  if (v === '停用') return 'danger'
  return 'idle'
}

// ---------------------------------------------------------------------------
// 列宽预算
// ---------------------------------------------------------------------------
const scrollEl = ref<HTMLElement | null>(null)
const availableWidth = ref(0)
let ro: ResizeObserver | null = null

const budgetInputs = computed<BudgetColumnInput[]>(() => fieldsByCard.value[activeCard.value]
  .filter((f) => f.enabled && visibleKeys.value.includes(f.name))
  .map((f) => ({
    key: f.name,
    label: f.label,
    width: f.width,
    values: filteredRows.value.map((r) => cellText(r, f)),
  })))

const columnPlan = computed(() => budgetColumnWidths(budgetInputs.value, availableWidth.value))
const planOf = (name: string) => columnPlan.value.find((p) => p.key === name)

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 }]
  for (const f of fieldsByCard.value[activeCard.value]) {
    if (!f.enabled || !visibleKeys.value.includes(f.name)) continue
    const plan = planOf(f.name)
    const width = plan?.width ?? 120
    const ellipsis = !!plan?.ellipsis
    if (!f.refSource && f.dataType === 'status') {
      cols.push({ colKey: 'status', title: f.label, width, ellipsis })
      continue
    }
    if (!f.refSource && f.dataType === 'attachment') {
      cols.push({ colKey: 'attach', title: f.label, width, ellipsis })
      continue
    }
    cols.push({
      colKey: f.name,
      title: f.label,
      width,
      ellipsis,
      align: f.dataType === 'amount' || f.dataType === 'number' ? 'right' : 'left',
      cell: (_h: any, p: any) => cellText(p?.row || ({} as DemoRow), f),
    })
  }
  return withSpacerColumn(cols)
})

const tableScroll = computed(() => tableScrollOf(fieldsByCard.value[activeCard.value].filter((f) => f.enabled)))
const { isTableFlat } = useTableFlatState({ loading: false, rows: filteredRows })
const listViewClass = computed(() => flatClassOf(isTableFlat.value))
const { headerFixStyle } = useTableHeaderFix()

const totalAmount = computed(() => filteredRows.value.reduce((s, r) => s + Number(r['金额'] || 0), 0))
const amountVisible = computed(() => fieldsByCard.value[activeCard.value]
  .some((f) => f.enabled && f.name === '金额' && visibleKeys.value.includes(f.name)))
const footData = computed(() => [{
  'row-select': `合计 (共 ${filteredRows.value.length} 条)`,
  ...(amountVisible.value ? { 金额: money(totalAmount.value) } : {}),
}])
const footSpan = computed(() => ({ colIndex }: { colIndex: number }) => (colIndex === 0
  ? { colspan: 2, rowspan: 1 }
  : { colspan: 1, rowspan: 1 }))

// ---------------------------------------------------------------------------
// 选择 / 批量
// ---------------------------------------------------------------------------
const selectedKeys = ref<string[]>([])
const onSelectChange = (keys: any[]) => { selectedKeys.value = (keys || []) as string[] }
const selectedRows = computed(() => rows.value.filter((r) => selectedKeys.value.includes(r.id)))

function deleteSelected() {
  const n = selectedKeys.value.length
  if (!n) return
  rows.value = rows.value.filter((r) => !selectedKeys.value.includes(r.id))
  selectedKeys.value = []
  MessagePlugin.success(`已删除 ${n} 条记录`)
}
function mockAction(label: string) { MessagePlugin.info(`${label}：演示交互，不产生真实文件`) }

function exportHeaders(): string[] {
  return fieldsByCard.value[activeCard.value]
    .filter((f) => f.enabled && f.dataType !== 'attachment')
    .map((f) => f.label)
}
function exportRows() {
  const target = selectedKeys.value.length ? selectedRows.value : filteredRows.value
  if (!target.length) { MessagePlugin.warning('当前无数据可导出'); return }
  void downloadXlsxTemplate(`${cardLabel(activeCard.value)}.xlsx`, exportHeaders(), cardLabel(activeCard.value))
    .then(() => MessagePlugin.success('已导出 Excel'))
    .catch((e: any) => MessagePlugin.error(e?.message || '导出失败'))
}

// ---------------------------------------------------------------------------
// 设置抽屉（生产字段列表 + 草稿隔离）
// ---------------------------------------------------------------------------
const settingsVisible = ref(false)
const settingsGroup = ref<'base' | 'ext' | 'advanced'>('base')
const extractMode = ref(false)
const advancedMode = ref(false)
const draft = ref<DemoField[]>([])
const draftRules = ref<Record<string, string>>({ 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' })
const draftPrompt = ref('')
const dragKey = ref('')
const delName = ref('')

const draftGroups = computed(() => {
  const out = [
    { key: 'base', label: '基础字段', count: draft.value.filter((f) => f.group === 'base').length },
    { key: 'ext', label: '扩展字段', count: draft.value.filter((f) => f.group === 'ext').length },
  ]
  if (advancedMode.value) out.push({ key: 'advanced', label: '高级', count: 1 })
  return out
})

/** 当前分组 → 生产字段列表所需的行模型。 */
const sfclRows = computed<StandardFieldRow[]>(() => draft.value
  .filter((f) => f.group === settingsGroup.value)
  .map((f) => ({
    key: f.name,
    kind: 'field' as const,
    name: f.name,
    label: f.label,
    dataType: f.dataType,
    width: f.width,
    required: !!f.required,
    isDefault: !!f.isDefault,
    enabled: !!f.enabled,
    locked: !!f.locked,
    lockReason: f.lockReason,
    deletable: !f.locked,
    // 透传引用信息给 #name 插槽
    refSource: f.refSource,
    menuOptions: [{ content: '复制字段', value: 'copy' }, { content: '删除字段', value: 'delete' }],
  })) as unknown as StandardFieldRow[])

const cloneFields = (list: DemoField[]): DemoField[] => list.map((f) => ({
  ...f,
  refSource: f.refSource ? { ...f.refSource } : undefined,
}))

function openSettings() {
  settingsVisible.value = true
  extractMode.value = false
  advancedMode.value = false
  settingsGroup.value = 'base'
  draft.value = cloneFields(fieldsByCard.value[activeCard.value])
  draftRules.value = {}
  draftPrompt.value = promptByCard.value[activeCard.value]
  dragKey.value = ''
  delName.value = ''
}

watch(advancedMode, (on) => {
  if (!on && settingsGroup.value === 'advanced') settingsGroup.value = 'base'
})

function findDraft(name: string) { return draft.value.find((f) => f.name === name) }
const onLabelChange = (row: any, v: string) => { const f = findDraft(row.name); if (f) f.label = v }
const onTypeChange = (row: any, v: string) => { const f = findDraft(row.name); if (f) f.dataType = v }
const onWidthChange = (row: any, v: number) => { const f = findDraft(row.name); if (f) f.width = v }
const onRequiredChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.required = v }
const onDefaultChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.isDefault = v }
const onEnabledChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.enabled = v }
const onRuleChange = (row: any, v: string) => { draftRules.value[row.name] = v }

function onFieldMenu(row: any, value: string) {
  if (value === 'copy') { onCopyField(row); return }
  if (value === 'delete') delName.value = row.name
}
function onFieldRemove(row: any) {
  const f = findDraft(row.name)
  delName.value = ''
  if (!f || f.locked) return
  draft.value = draft.value.filter((x) => x.name !== row.name)
}
function onCopyField(row: any) {
  const src = findDraft(row.name)
  if (!src) return
  let name = `${src.name}-副本`
  let i = 2
  while (findDraft(name)) { name = `${src.name}-副本${i++}` }
  draft.value.push({
    ...src, name, label: `${src.label}副本`, width: 0, refSource: undefined,
    locked: false, lockReason: undefined, isDefault: false,
  })
}

/** 拖拽重排：按当前分组的相对位置换算全局位置。 */
function onFieldDrop(target: any) {
  const visible = draft.value.filter((f) => f.group === settingsGroup.value)
  const fromIdx = visible.findIndex((f) => f.name === dragKey.value)
  const toIdx = visible.findIndex((f) => f.name === target?.name)
  dragKey.value = ''
  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return
  const moved = visible[fromIdx]
  const list = [...draft.value]
  const globalFrom = list.findIndex((f) => f.name === moved.name)
  const globalTo = list.findIndex((f) => f.name === target.name)
  const [item] = list.splice(globalFrom, 1)
  list.splice(globalTo, 0, item)
  draft.value = list
}

/** 跨卡片引用候选（内存态，零请求）。 */
const refOptions = computed<DemoRefOption[]>(() => {
  const other: CardKey = activeCard.value === 'form' ? 'doc' : 'form'
  return fieldsByCard.value[other]
    .filter((f) => f.enabled)
    .map((f) => ({ key: `ref:${other}:${f.name}`, label: f.label, name: f.name, card: other, dataType: f.dataType }))
})
const draftRefKeys = computed(() => draft.value.filter((f) => f.refSource).map((f) => f.name))

function onRefSelect(o: DemoRefOption) {
  if (findDraft(o.key)) return
  draft.value.push({
    ...mkField(o.key, o.dataType, { isDefault: false }),
    label: o.label,
    group: settingsGroup.value === 'advanced' ? 'ext' : settingsGroup.value,
    refSource: { card: o.card, field: o.name },
  })
}

function onSettingsSaved() {
  const next = draft.value
  fieldsByCard.value[activeCard.value] = next
  promptByCard.value[activeCard.value] = draftPrompt.value
  visibleByCard.value[activeCard.value] = next.filter((f) => f.enabled && f.isDefault).map((f) => f.name)
}

// ---------------------------------------------------------------------------
// 编辑抽屉（复用人事基座）
// ---------------------------------------------------------------------------
const recordVisible = ref(false)
const editingId = ref('')
const formModel = ref<Record<string, any>>({})
const formErrors = ref<Record<string, boolean>>({})
const saving = ref(false)
const previewOpen = ref(false)
const previewIndex = ref(0)
const sourceOpen = ref(false)

const recordTitle = computed(() => (editingId.value ? '记录详情' : '新增记录'))
const formAttachments = computed<Array<{ name: string }>>(() => (Array.isArray(formModel.value['附件'])
  ? formModel.value['附件'] : []))
const currentAttachment = computed(() => formAttachments.value[previewIndex.value])

const drawerFormFields = computed(() => fieldsByCard.value[activeCard.value]
  .filter((f) => f.enabled)
  .map((f) => ({
    name: f.name,
    label: f.label,
    dataType: f.dataType,
    required: !!f.required,
    refSource: f.refSource,
  })))

function hydrate(row?: DemoRow) {
  const next: Record<string, any> = {}
  for (const f of fieldsByCard.value[activeCard.value].filter((x) => x.enabled)) {
    if (f.dataType === 'attachment') {
      const src = f.refSource ? [] : (Array.isArray(row?.[f.name]) ? row![f.name] : [])
      next[f.name] = src.map((a: any) => ({ ...a }))
    } else {
      next[f.name] = valueOf(row || ({} as DemoRow), f) ?? ''
    }
  }
  formModel.value = next
}

function openCreate() {
  editingId.value = ''
  hydrate()
  formErrors.value = {}
  previewOpen.value = false
  previewIndex.value = 0
  sourceOpen.value = false
  recordVisible.value = true
}

function openEdit(row: DemoRow) {
  editingId.value = row.id
  hydrate(row)
  formErrors.value = {}
  previewOpen.value = false
  previewIndex.value = 0
  sourceOpen.value = false
  recordVisible.value = true
}

function openPreview(i: number) { previewIndex.value = i; previewOpen.value = true }
function onPreviewStep(delta: number) {
  const next = previewIndex.value + delta
  if (next >= 0 && next < formAttachments.value.length) previewIndex.value = next
}
function onAttachRemove(i: number) {
  const list = [...formAttachments.value]
  list.splice(i, 1)
  formModel.value['附件'] = list
  if (previewIndex.value >= list.length) previewIndex.value = Math.max(0, list.length - 1)
  if (!list.length) previewOpen.value = false
}

function onRecordCancel() { formErrors.value = {} }

function saveRow() {
  const card = activeCard.value
  const enabled = fieldsByCard.value[card].filter((f) => f.enabled)
  const errors = validateForm(
    enabled.map((f) => ({ name: f.name, dataType: f.dataType, required: !!f.required })),
    formModel.value,
  )
  formErrors.value = errors
  if (!isValid(errors)) { MessagePlugin.warning('请检查标红字段'); return }

  saving.value = true
  const payload: DemoRow = {
    ...(formModel.value as any),
    id: editingId.value || `new-${Date.now()}`,
    card,
    archived: subView.value === 'archived',
    名称: String(formModel.value['名称'] || ''),
    编号: String(formModel.value['编号'] || ''),
    金额: Number(formModel.value['金额'] || 0),
    日期: String(formModel.value['日期'] || ''),
    状态: String(formModel.value['状态'] || ''),
    附件: Array.isArray(formModel.value['附件']) ? formModel.value['附件'] : [],
  }
  const idx = rows.value.findIndex((r) => r.id === payload.id)
  if (idx >= 0) rows.value.splice(idx, 1, payload)
  else rows.value.unshift(payload)
  saving.value = false
  recordVisible.value = false
  MessagePlugin.success('已保存')
}

// 表单字段值变化（StandardDetailForm 用 v-model 直接写 form 对象，这里只需联动生日）
watch(formModel, (m) => {
  if (!m) return
  // 身份证合法时回填出生日期（不合法则保留用户手动值，由校验标红）
  const before = m['出生日期']
  syncBirthdayFromIdCard(m)
  if (before !== m['出生日期'] && formErrors.value['出生日期']) {
    const next = { ...formErrors.value }
    delete next['出生日期']
    formErrors.value = next
  }
}, { deep: true })

// ---------------------------------------------------------------------------
// 导入 / 打印
// ---------------------------------------------------------------------------
const importVisible = ref(false)

async function downloadTemplate() {
  await downloadXlsxTemplate(`${cardLabel(activeCard.value)}导入模板.xlsx`, exportHeaders(), cardLabel(activeCard.value))
  MessagePlugin.success('模板已下载')
}
function onImported(count: number) { MessagePlugin.success(`已导入 ${count} 条`) }

const printVisible = ref(false)
const printRows = ref<Array<Record<string, string>>>([])
const printHeaders = ref<string[]>([])
const printPaperTitle = computed(() => `${cardLabel(activeCard.value)}打印`)
const printSubtitle = computed(() => {
  const label = subViews.value.find((v) => v.value === subView.value)?.label || ''
  return `${cardLabel(activeCard.value)} · ${label}`
})
const printFootText = computed(() => (printRows.value.length ? `共 ${printRows.value.length} 条` : ''))

function openPrint() {
  const target = selectedKeys.value.length ? selectedRows.value : filteredRows.value
  if (!target.length) { MessagePlugin.warning('当前无数据可打印'); return }
  const fields = fieldsByCard.value[activeCard.value].filter((f) => f.enabled && f.dataType !== 'attachment')
  printHeaders.value = fields.map((f) => f.label)
  printRows.value = target.map((r) => {
    const o: Record<string, string> = {}
    for (const f of fields) o[f.label] = cellText(r, f)
    return o
  })
  printVisible.value = true
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
onMounted(() => {
  installListFootHoistAll()
  const el = scrollEl.value
  if (!el) return
  const measure = () => { availableWidth.value = Math.max(0, Math.floor(el.clientWidth - 2)) }
  measure()
  ro = new ResizeObserver(measure)
  ro.observe(el)
})

onBeforeUnmount(() => { ro?.disconnect(); ro = null })
</script>

<style scoped lang="less">
/* 骨架尺寸对齐 HrManagement.vue */
.demo-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  flex: 1;
}
.overview-group { flex: 0 0 auto; }
.biz-list-view { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: 8px; }
.demo-subview-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 2px 0;
  margin-bottom: 14px;
  flex: 0 0 auto;
}
.demo-page :deep(.biz-foot-host td) { white-space: nowrap; }

/* 状态：列表与抽屉统一语义色 */
.demo-status {
  &.is-ok { color: var(--td-success-color); }
  &.is-warn { color: var(--td-warning-color); }
  &.is-danger { color: var(--td-error-color); }
  &.is-idle { color: var(--td-text-color-secondary); }
  /* 抽屉里是纯文本，不能有任何盒模型痕迹 */
  &.is-plain { display: inline-block; line-height: 32px; }
}

.demo-attach-cell {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--td-brand-color);
  font-size: 12px;
  cursor: pointer;
}

/* ---- 设置抽屉 ---- */
.demo-settings { display: flex; flex-direction: column; gap: 12px; }
.demo-settings-bar { display: flex; align-items: center; gap: 24px; }
.demo-settings-toggle { display: flex; align-items: center; gap: 8px; }
.demo-settings-label { font-size: 13px; color: var(--td-text-color-secondary); }

/* 胶囊条：样式来自 StandardFieldConfigList 的全局块（.demo-groups .sfcf-group-tab），
   这里只补容器语义色变量，保证与生产同值。 */
.demo-groups {
  --sfcf-line: #ebeef5;
  --sfcf-card: #fff;
  --sfcf-brand: #00a870;
  --sfcf-bg: #f7f8fa;
}

.demo-advanced { display: flex; flex-direction: column; gap: 8px; }
.demo-advanced-title { font-size: 13px; font-weight: 600; color: var(--td-text-color-primary); }
.demo-advanced-hint { font-size: 12px; color: var(--td-text-color-placeholder); }

/* 引用字段行：浅绿来源标签 + 别名输入（与劳动合同设置同构） */
.demo-ref-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.demo-ref-badge {
  flex: 0 0 auto;
  padding: 0 6px;
  height: 20px;
  line-height: 20px;
  border-radius: 4px;
  background: var(--td-brand-color-1);
  color: var(--td-brand-color-7);
  font-size: 11px;
  white-space: nowrap;
}
.demo-ref-alias { flex: 1 1 auto; min-width: 0; }

.demo-ref-search {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px dashed var(--td-component-stroke);
}
.demo-ref-title { font-size: 12px; color: var(--td-text-color-secondary); }

/* ---- 编辑抽屉 ---- */
.demo-form-wrap { display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; }

.demo-attach { display: flex; flex-direction: column; gap: 4px; width: 100%; }
.demo-attach-item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
}
.demo-attach-icon { color: var(--td-text-color-secondary); flex: 0 0 auto; }
.demo-attach-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.demo-attach-empty { font-size: 12px; color: var(--td-text-color-placeholder); }

.demo-source { border-top: 1px dashed var(--td-component-stroke); padding-top: 8px; }
.demo-source-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  cursor: pointer;
}
.demo-source-stage { margin-top: 8px; }

/* 左栏附件预览：撑满抽屉高度，画布居中 */
.demo-preview {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  border: 1px solid var(--td-component-stroke);
  border-radius: 8px;
  overflow: hidden;
  background: var(--td-bg-color-secondarycontainer);
}
.demo-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}
.demo-preview-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--td-text-color-primary);
}
.demo-preview-tools { display: flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.demo-preview-seq { font-size: 11px; color: var(--td-text-color-secondary); margin-right: 4px; }
.demo-preview-stage {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 12px;
  display: flex;
  align-items: stretch;
  justify-content: center;
}

.demo-paper {
  display: flex;
  flex-direction: column;
  gap: 10px;
  width: 100%;
  min-height: 480px;
  padding: 20px 18px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 4px;
  background: var(--td-bg-color-container);
}
.demo-paper-title { font-size: 15px; font-weight: 600; text-align: center; color: var(--td-text-color-primary); }
.demo-paper-sub { font-size: 12px; text-align: center; color: var(--td-text-color-secondary); }
.demo-paper-line { height: 8px; border-radius: 4px; background: var(--td-bg-color-component); }
.demo-paper-foot { margin-top: auto; font-size: 11px; text-align: right; color: var(--td-text-color-placeholder); }
</style>

<style>
/* 共享列表样式（@import 必须是本块第一条语句） */
@import './styles/business-list-shared.css';
</style>
