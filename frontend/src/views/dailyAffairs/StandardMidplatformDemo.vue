<!--
  中台标准活体样板页（第 86 轮创建；第 87/88 轮按人事管理对齐骨架；第 89 轮沙盒精修）。

  唯一基准：`HrManagement.vue` 的真实骨架与样式变量 ——
    · StandardPageHeader（无游离操作按钮）
    · DashboardKpiGroup 2 张纯净卡片（无副文案）
    · 实心绿方块子标签（t-radio-group size=small，与人事同款）
    · BusinessFilterBar（搜索 / 起止日期 / 状态 / 字段 / 设置 / 导入 / 新增，无刷新按钮）
    · 弹性满高表格 + 单行合计栏（colspan 跨首两列）
    · 设置抽屉（一卡一设 + 多胶囊草稿 + 高级模式 + 跨卡引用）
    · 编辑抽屉（单栏 + 源文件预览折叠 + 附件左扩预览）

  §12 沙盒隔离：本轮新增的算法与组件全部放在 `demo/` 子目录，
  不修改任何现有业务模块与被其引用的生产共享样式/逻辑。
  唯一例外是 `PanelResizeHandle` 的拖拽锚点（用户明确授权的全局修复）。

  约束：仅 URL `/platform/daily-affairs/_standard-demo` 可达；纯前端静态数据，零后端请求。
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

      <!-- 与人事管理同构：圆角卡片外框 > 相对定位视图 > sticky 表头表格 -->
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

    <!-- 设置抽屉：标题绑定当前卡片，双开关每次打开归位关闭 -->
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

          <!-- 胶囊分组常驻：切到「高级」时也要能切回来，因此不放进字段列表组件内部 -->
          <div class="demo-groups" data-demo-groups>
            <button v-for="g in draftGroups" :key="g.key" type="button" class="demo-group"
              :class="{ active: g.key === settingsGroup }" :data-demo-group="g.key"
              @click="onGroupChange(g.key)">
              {{ g.label }}
              <span class="demo-group-count">{{ g.count }}</span>
            </button>
          </div>

          <DemoFieldConfigList v-if="settingsGroup !== 'advanced'"
            :fields="visibleDraftFields" :groups="[]" :active-group="settingsGroup"
            :show-rules="extractMode" :rules="draftRules" :data-type-options="dataTypeOptions"
            :card-label-of="cardLabel"
            @label-change="onLabelChange" @type-change="onTypeChange" @width-change="onWidthChange"
            @required-change="onRequiredChange" @default-change="onDefaultChange"
            @enabled-change="onEnabledChange" @rule-change="onRuleChange"
            @reorder="onReorder" @copy="onCopyField" @remove="onRemoveField" />

          <!-- 高级分组：自定义 Prompt 提取规则（只在「高级模式」开启后可切到） -->
          <div v-else class="demo-advanced" data-demo-advanced-panel>
            <div class="demo-advanced-title">自定义 Prompt</div>
            <t-textarea v-model="draftPrompt" :autosize="{ minRows: 8, maxRows: 16 }"
              placeholder="描述该卡片需要模型提取的字段与判定口径" data-demo-prompt />
            <div class="demo-advanced-hint">与「提取规则列」互补：这里约束整体提取意图，字段级正则负责兜底。</div>
          </div>

          <!-- 底部：跨卡片字段引用搜索（替代原先的底部输入行） -->
          <div class="demo-ref" data-demo-ref>
            <div class="demo-ref-title">引用其他卡片字段</div>
            <t-input v-model="refKeyword" size="small" clearable placeholder="搜索其他卡片的字段名"
              data-demo-ref-search>
              <template #prefixIcon><t-icon name="search" size="14px" /></template>
            </t-input>
            <div v-if="refCandidates.length" class="demo-ref-list">
              <button v-for="c in refCandidates" :key="c.key" type="button" class="demo-ref-item"
                :data-demo-ref-item="c.key" @click="referenceField(c)">
                <span class="demo-ref-name">{{ c.label }}</span>
                <span class="demo-ref-src">{{ cardLabel(c.card) }}</span>
              </button>
            </div>
            <div v-else-if="refKeyword.trim()" class="demo-ref-empty">没有匹配的字段</div>
          </div>
        </div>
      </template>
    </StandardSettingDrawer>

    <!-- 编辑抽屉：单栏 + 折叠源文件预览 + 附件左扩预览 -->
    <DemoRecordDrawer v-model:visible="recordVisible" :title="recordTitle" section-title="档案信息"
      :fields="drawerFields" :form="formModel" :errors="formErrors" :saving="saving"
      :attachments="formAttachments" :preview-index="previewIndex" :preview-open="previewOpen"
      :source-preview="activeCard === 'doc'" @field-change="onFieldChange"
      @preview-open="onPreviewOpen" @preview-close="previewOpen = false" @preview-step="onPreviewStep"
      @attach-remove="onAttachRemove" @save="saveRow" @cancel="onRecordCancel" />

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
import StandardImportDialog from '@/components/business/StandardImportDialog.vue'
import BusinessFilterBar from './BusinessFilterBar.vue'
import BusinessEmptyState from './BusinessEmptyState.vue'
import { tableScrollOf, withSpacerColumn } from './columnWidth'
import { installListFootHoistAll } from './listFootHoist'
import { useTableFlatState, flatClassOf } from './useTableFlatState'
import { useTableHeaderFix } from './useTableHeaderFix'
import { budgetColumnWidths, type BudgetColumnInput } from './demo/columnBudget'
import { validateForm, isValid, syncBirthdayFromIdCard } from './demo/demoValidation'
import { downloadXlsxTemplate } from './demo/demoXlsx'
import DemoFieldConfigList, { type DemoFieldRow } from './demo/DemoFieldConfigList.vue'
import DemoRecordDrawer, { type DemoDrawerField } from './demo/DemoRecordDrawer.vue'
import DemoListPrint from './demo/DemoListPrint.vue'
import type { FilterFieldSpec } from './businessFilter'

// ---------------------------------------------------------------------------
// 卡片与字段模型（每张卡片各自一套字段配置，互不共享）
// ---------------------------------------------------------------------------
type CardKey = 'form' | 'doc'

const CARDS: Array<{ key: CardKey; label: string; unit: string; icon: string }> = [
  { key: 'form', label: '表单台账', unit: '条', icon: 'file' },
  { key: 'doc', label: '单据档案', unit: '份', icon: 'folder' },
]
const cardLabel = (k: CardKey) => CARDS.find((c) => c.key === k)?.label || ''

interface DemoField extends DemoFieldRow {
  group: 'base' | 'ext'
  /** 引用来源（跨卡片引用时存在；底层指向永久不变） */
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
  group: 'base', ...opt,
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
    mkField('创建时间', 'datetime', { group: 'ext', isDefault: false }),
    mkField('备注', 'textarea', { group: 'ext', isDefault: false }),
  ],
}

/** 每张卡片的字段配置（六同步的唯一真相源）。 */
const fieldsByCard = ref<Record<CardKey, DemoField[]>>({
  form: FIELDS.form.map((f) => ({ ...f })),
  doc: FIELDS.doc.map((f) => ({ ...f })),
})
const promptByCard = ref<Record<CardKey, string>>({
  form: '从表单原文中提取：姓名、编号、金额、日期、状态；金额取合计金额。',
  doc: '从单据原文中提取：单据名称、编号、开票金额、开票日期、状态；证照类取有效期截止日。',
})

// ---------------------------------------------------------------------------
// 数据（中文键直存，彻底消除「字段名 ↔ 英文键」二次映射导致的回显漏值）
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
// 筛选（关键词覆盖所有字段值，含身份证 / 备注 / 公司）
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
// 单元格取值 / 格式化（唯一出口：列表、打印、导出、抽屉共用）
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
// 列宽预算（容器实测宽度 → budgetColumnWidths）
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
    // 状态 / 附件走具名插槽（TDesign 1.19 的 cell 回调不注入 h）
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

/** 导出 / 打印 / 模板共用表头：按启用字段顺序，剔除附件（不是可填值）。 */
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
// 设置抽屉：草稿隔离 + 六同步
// ---------------------------------------------------------------------------
const settingsVisible = ref(false)
const settingsGroup = ref<'base' | 'ext' | 'advanced'>('base')
const extractMode = ref(false)
const advancedMode = ref(false)
const draft = ref<DemoField[]>([])
const draftRules = ref<Record<string, string>>({ 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' })
const draftPrompt = ref('')
const refKeyword = ref('')

const draftGroups = computed(() => {
  const out = [
    { key: 'base', label: '基础字段', count: draft.value.filter((f) => f.group === 'base').length },
    { key: 'ext', label: '扩展字段', count: draft.value.filter((f) => f.group === 'ext').length },
  ]
  // 「高级」胶囊只在高级模式开启时追加到末尾
  if (advancedMode.value) out.push({ key: 'advanced', label: '高级', count: 1 })
  return out
})
const visibleDraftFields = computed(() => draft.value.filter((f) => f.group === settingsGroup.value))

/** 深拷贝，保证「切换分组 / 取消」都不会污染已保存配置。 */
const cloneFields = (list: DemoField[]): DemoField[] => list.map((f) => ({
  ...f,
  refSource: f.refSource ? { ...f.refSource } : undefined,
}))

function openSettings() {
  settingsVisible.value = true
  // 每次打开都归位：双开关关闭、分组回到基础字段、草稿从已保存配置重建
  extractMode.value = false
  advancedMode.value = false
  settingsGroup.value = 'base'
  refKeyword.value = ''
  draft.value = cloneFields(fieldsByCard.value[activeCard.value])
  draftRules.value = {}
  draftPrompt.value = promptByCard.value[activeCard.value]
}

function onGroupChange(g: string) { settingsGroup.value = g as typeof settingsGroup.value }

watch(advancedMode, (on) => {
  if (!on && settingsGroup.value === 'advanced') settingsGroup.value = 'base'
})

function findDraft(name: string) { return draft.value.find((f) => f.name === name) }
const onLabelChange = (row: DemoFieldRow, v: string) => { const f = findDraft(row.name); if (f) f.label = v }
const onTypeChange = (row: DemoFieldRow, v: string) => { const f = findDraft(row.name); if (f) f.dataType = v }
const onWidthChange = (row: DemoFieldRow, v: number) => { const f = findDraft(row.name); if (f) f.width = v }
const onRequiredChange = (row: DemoFieldRow, v: boolean) => { const f = findDraft(row.name); if (f) f.required = v }
const onDefaultChange = (row: DemoFieldRow, v: boolean) => { const f = findDraft(row.name); if (f) f.isDefault = v }
const onEnabledChange = (row: DemoFieldRow, v: boolean) => { const f = findDraft(row.name); if (f) f.enabled = v }
const onRuleChange = (row: DemoFieldRow, v: string) => { draftRules.value[row.name] = v }

/** 拖拽重排：按当前分组内的相对位置换算成全局位置，保持其他分组不被打乱。 */
function onReorder(from: number, to: number) {
  const visible = draft.value.filter((f) => f.group === settingsGroup.value)
  const moved = visible[from]
  const anchor = visible[to]
  if (!moved || !anchor || moved.name === anchor.name) return
  const list = [...draft.value]
  const globalFrom = list.findIndex((f) => f.name === moved.name)
  const globalTo = list.findIndex((f) => f.name === anchor.name)
  const [item] = list.splice(globalFrom, 1)
  list.splice(globalTo, 0, item)
  draft.value = list
}

/** 复制字段：默认 width=0 走自适应；引用字段复制后落为本地字段。 */
function onCopyField(row: DemoFieldRow) {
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

function onRemoveField(row: DemoFieldRow) {
  const f = findDraft(row.name)
  if (!f || f.locked) return
  draft.value = draft.value.filter((x) => x.name !== row.name)
}

/** 跨卡片引用候选：另一张卡片里启用中的字段。 */
const refCandidates = computed(() => {
  const other: CardKey = activeCard.value === 'form' ? 'doc' : 'form'
  const kw = refKeyword.value.trim().toLowerCase()
  return fieldsByCard.value[other]
    .filter((f) => f.enabled)
    .filter((f) => !kw || f.label.toLowerCase().includes(kw) || f.name.toLowerCase().includes(kw))
    .map((f) => ({ key: `${other}:${f.name}`, card: other, field: f.name, label: f.label }))
    .filter((c) => !draft.value.some((d) => d.refSource && d.refSource.card === c.card && d.refSource.field === c.field))
})

function referenceField(c: { card: CardKey; field: string; label: string }) {
  const src = fieldsByCard.value[c.card].find((f) => f.name === c.field)
  if (!src) return
  const name = `ref:${c.card}:${c.field}`
  if (findDraft(name)) return
  draft.value.push({
    ...mkField(name, src.dataType),
    label: src.label,
    group: settingsGroup.value === 'advanced' ? 'ext' : settingsGroup.value,
    isDefault: false,
    refSource: { card: c.card, field: c.field },
  })
  refKeyword.value = ''
}

/** 保存（由 StandardSettingDrawer 的 @saved 触发）：草稿一次性落库并同步六处。 */
function onSettingsSaved() {
  const next = draft.value
  fieldsByCard.value[activeCard.value] = next
  promptByCard.value[activeCard.value] = draftPrompt.value
  visibleByCard.value[activeCard.value] = next.filter((f) => f.enabled && f.isDefault).map((f) => f.name)
}

// ---------------------------------------------------------------------------
// 编辑抽屉
// ---------------------------------------------------------------------------
const recordVisible = ref(false)
const editingId = ref('')
const formModel = ref<Record<string, any>>({})
const formErrors = ref<Record<string, boolean>>({})
const saving = ref(false)
const previewOpen = ref(false)
const previewIndex = ref(0)

const recordTitle = computed(() => (editingId.value ? '记录详情' : '新增记录'))
const formAttachments = computed<Array<{ name: string }>>(() => (Array.isArray(formModel.value['附件'])
  ? formModel.value['附件'] : []))

/** 抽屉字段 = 当前卡片启用字段（含别名与引用），顺序与设置一致。 */
const drawerFields = computed<DemoDrawerField[]>(() => fieldsByCard.value[activeCard.value]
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
  recordVisible.value = true
}

function openEdit(row: DemoRow) {
  editingId.value = row.id
  hydrate(row)
  formErrors.value = {}
  previewOpen.value = false
  previewIndex.value = 0
  recordVisible.value = true
}

function onFieldChange(name: string, value: any) {
  formModel.value[name] = value
  if (name === '身份证号') syncBirthdayFromIdCard(formModel.value)
  if (formErrors.value[name]) {
    const next = { ...formErrors.value }
    delete next[name]
    formErrors.value = next
  }
}

function onPreviewOpen(i: number) { previewIndex.value = i; previewOpen.value = true }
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
/* 骨架尺寸逐项对齐 HrManagement.vue 的同名规则 */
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

/* 合计行文案单行：与人事页 .biz-foot-table td 的 nowrap 同值 */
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

/* 状态：语义彩色文字（列表与编辑抽屉同源，均来自 statusToneOf） */
.demo-status {
  &.is-ok { color: var(--td-success-color); }
  &.is-warn { color: var(--td-warning-color); }
  &.is-danger { color: var(--td-error-color); }
  &.is-idle { color: var(--td-text-color-secondary); }
}

/* ---- 设置抽屉 ---- */
.demo-settings { display: flex; flex-direction: column; gap: 12px; }
.demo-settings-bar { display: flex; align-items: center; gap: 24px; }
.demo-settings-toggle { display: flex; align-items: center; gap: 8px; }
.demo-settings-label { font-size: 13px; color: var(--td-text-color-secondary); }

.demo-groups { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.demo-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-secondary);
  font-size: 13px;
  cursor: pointer;
  &.active { background: var(--td-brand-color); color: var(--td-text-color-anti); }
}
.demo-group-count { font-size: 11px; opacity: 0.8; }

.demo-advanced { display: flex; flex-direction: column; gap: 8px; }
.demo-advanced-title { font-size: 13px; font-weight: 600; color: var(--td-text-color-primary); }
.demo-advanced-hint { font-size: 12px; color: var(--td-text-color-placeholder); }

.demo-ref {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px dashed var(--td-component-stroke);
}
.demo-ref-title { font-size: 12px; color: var(--td-text-color-secondary); }
.demo-ref-list { display: flex; flex-wrap: wrap; gap: 8px; }
.demo-ref-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 999px;
  background: var(--td-bg-color-container);
  font-size: 12px;
  color: var(--td-text-color-primary);
  cursor: pointer;
}
.demo-ref-name { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.demo-ref-src { font-size: 11px; color: var(--td-text-color-placeholder); }
.demo-ref-empty { font-size: 12px; color: var(--td-text-color-placeholder); }
</style>

<style>
/* 共享列表样式（第 88 轮补齐；@import 必须是本块第一条语句） */
@import './styles/business-list-shared.css';
</style>
