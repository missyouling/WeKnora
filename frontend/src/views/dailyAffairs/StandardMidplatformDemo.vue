<!--
  中台标准活体样板页（第 86 轮创建；87/88 轮按人事骨架对齐；89/90 轮沙盒精修；
  第 91 轮按返工单重构设置与编辑抽屉）。

  骨架基准：`HrManagement.vue`（页头 / 2 张 KPI / 子标签 / 工具栏 / 圆角卡片表格 / 单行合计）。

  第 91 轮的四条主线：
    1. 设置抽屉的信息架构换成「子分类胶囊 + 纵向基础/扩展分区」：
       胶囊对应**卡片自己的子标签**（表单台账 → 在用记录 | 归档记录；
       单据档案 → 有效单据 | 历史单据），每个子分类一套独立字段与草稿；
       顶部两个开关（提取规则 / 高级模式）与胶囊**同行右侧**，每次打开归位关闭。
    2. 高级模式：胶囊末尾追加「高级」并自动聚焦，Prompt 依据当前子分类
       **实际启用的字段 / 数据类型 / 字段级正则**动态生成；该分组下隐藏引用搜索。
    3. 编辑抽屉：表单容器按实测宽度在 2 / 3 列间自适应，附件改网格（列数联动），
       附件操作只留纯图标；源文件预览换成原项目同款 iframe 框架。
    4. 列表：默认按日期升序；合计单元格与列对齐方式一致；设置抽屉改列宽时
       左侧列表**实时预览**，取消即回滚。

  §12 沙盒隔离：本轮仅按授权修改 `StandardFieldConfigList`（删底部新增行、
  去锁图标、开关防拉伸）与 `FleetCertPanel`（同上口径），其余改动全部落在本文件
  与 `demo/` 内。
-->
<template>
  <div class="biz-page demo-page" data-standard-demo>
    <StandardPageHeader title="标准样板" subtitle="中台组件标准演示模板" />

    <div class="overview-group" data-demo-kpi-group>
      <DashboardKpiGroup :loading="false" :skeleton="false" :cards="kpiCards" :active-type="activeCard"
        @card-click="onCardClick" />
    </div>

    <div class="biz-list-view">
      <div v-if="hasSubViews" class="demo-subview-bar" data-demo-subview-bar>
        <t-radio-group v-model="subView" size="small" @change="onSubViewChange">
          <t-radio-button v-for="t in subViews" :key="t.value" :value="t.value">{{ t.label }}</t-radio-button>
        </t-radio-group>
      </div>

      <BusinessFilterBar v-model="filterState" :fields="filterFields"
        :search-placeholder="activeCard === 'history' ? '搜索文件名或归属分类' : '搜索名称、编号、负责人或身份证'"
        :columns="columnDefs" :visible-keys="visibleKeys" :selected-count="selectedKeys.length"
        :show-refresh="false" :settings-text="settingsText" :primary-action="primaryAction"
        @columns-change="onColumnsChange" @reset-columns="resetColumns" @select-all-columns="selectAllColumns"
        @filter-change="applyFilter" @settings="openSettings" @primary="onPrimary"
        @clear-selection="selectedKeys = []">
        <template #after-settings>
          <t-button v-if="canImport" theme="default" variant="outline" size="small" data-demo-import
            @click="importVisible = true">
            <template #icon><t-icon name="cloud-upload" size="14px" /></template>
            导入
          </t-button>
        </template>
        <template #batch-actions>
          <template v-if="activeCard === 'receipt'">
            <t-button theme="default" variant="outline" size="small" data-demo-batch-print
              @click="openPrint">打印清单</t-button>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-print-file
              @click="mockAction('打印文件')">打印文件</t-button>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-reparse
              @click="mockAction('重新解析')">重新解析</t-button>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-reextract
              @click="mockAction('重新提取')">重新提取</t-button>
          </template>
          <template v-else>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-print @click="openPrint">
              打印列表
            </t-button>
          </template>
          <t-button theme="default" variant="outline" size="small" data-demo-batch-export @click="exportRows">导出</t-button>
          <template v-if="activeCard === 'doc'">
            <t-button theme="default" variant="outline" size="small" data-demo-batch-print-file
              @click="mockAction('打印文件')">打印文件</t-button>
            <t-button theme="default" variant="outline" size="small" data-demo-batch-reextract
              @click="mockAction('重新提取')">重新提取</t-button>
          </template>
          <CompactConfirm :content="`确定删除所选 ${selectedKeys.length} 条记录？`" @confirm="deleteSelected">
            <t-button theme="danger" variant="outline" size="small" data-demo-batch-delete>删除</t-button>
          </CompactConfirm>
        </template>
      </BusinessFilterBar>

      <div class="doc-list-scroll" ref="scrollEl" :data-demo-row-count="filteredRows.length">
        <div :class="listViewClass" :style="headerFixStyle">
          <t-table :data="pagedRows" :columns="tableColumns" row-key="id" size="small" :hover="true"
            :max-height="'100%'" :foot-data="footData" :rowspan-and-colspan-in-footer="footSpan"
            :selected-row-keys="selectedKeys" :scroll="tableScroll" sticky-header class="doc-table demo-table"
            :row-class-name="({ row }: any) => (selectedKeys.includes(row.id) ? 'is-selected' : '')"
            @row-click="onRowClick" @select-change="onSelectChange">
            <template #page="{ row }: any">
              <span v-if="row.pageLabel" class="demo-page-tag" data-demo-page-tag>{{ row.pageLabel }}</span>
              <span v-else></span>
            </template>
            <template #ops="{ row }: any">
              <!-- 第 95 轮：⋮ 菜单包裹的 CompactConfirm 必须带 `manual`，
                   否则左键点 ⋮ 会同时弹出确认气泡（第 94 轮的受控契约）。 -->
              <CompactConfirm manual :content="'确定删除该任务记录？'" placement="left"
                :visible="histDelId === row.id"
                @confirm="deleteHistoryTask(row)" @cancel="histDelId = ''"
                @update:visible="(v: boolean) => { if (!v) histDelId = '' }">
                <t-dropdown :options="histMenuOptions(row)" placement="bottom-right" min-column-width="120px"
                  @click="(ctx: any) => onHistMenu(row, ctx.value)">
                  <t-button variant="text" size="small" shape="square" class="row-more-btn"
                    data-demo-history-more>
                    <template #icon><t-icon name="more" size="16px" /></template>
                  </t-button>
                </t-dropdown>
              </CompactConfirm>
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
          <!-- 工具栏：左侧子分类胶囊，右侧两个开关（同一行，紧凑右对齐） -->
          <div class="demo-settings-toolbar">
            <div class="demo-groups" data-demo-groups>
              <button v-for="g in settingsTabs" :key="g.key" type="button" class="sfcf-group-tab"
                :class="{ active: g.key === settingsGroup }" :data-demo-group="g.key"
                @click="pickSettingsGroup(g.key)">
                {{ g.label }}
                <span class="sfcf-group-count">{{ g.count }}</span>
              </button>
            </div>
            <div class="demo-settings-switches">
              <span class="demo-settings-label">提取规则</span>
              <t-switch v-model="extractMode" size="small" data-demo-extract-toggle />
              <span class="demo-settings-label">高级模式</span>
              <t-switch v-model="advancedMode" size="small" data-demo-advanced-toggle />
            </div>
          </div>

          <!-- 字段列表：同一份生产组件，行间用小标题切成「基础字段 / 扩展字段」两段 -->
          <StandardFieldConfigList v-if="settingsGroup !== 'advanced'" :fields="draftFieldRows" :groups="[]"
            show-required :show-extract-rule="extractMode" :rules="draftRules"
            :data-type-options="dataTypeOptions"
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

          <!-- 高级 Prompt 模板：与「设置 · 能耗 → 提取规则 → 高级」同构（第 92 轮） -->
          <div v-else class="demo-advanced" data-demo-advanced-panel>
            <div class="demo-advanced-title">
              高级 Prompt 模板
              <span class="demo-advanced-scope">{{ subLabelOf(advancedSub) }}</span>
            </div>
            <div class="demo-slot-tags">
              <!-- 用原生 span 而不是 t-tag：Tag 组件把 click 当自身事件处理，
                   外层 @click 不一定能稳定触发（真机点不动），这里直接自己渲染胶囊。 -->
              <span v-for="item in PROMPT_SLOTS" :key="item" class="demo-slot-tag" role="button" tabindex="0"
                :data-demo-slot="item" @click="insertPromptSlot(item)"
                @keydown.enter="insertPromptSlot(item)">{{ item }}</span>
              <span class="demo-slot-hint">点击插入变量</span>
              <t-button variant="text" size="small" class="demo-example-btn"
                data-demo-prompt-example @click="applyPromptExample">示例模板</t-button>
            </div>
            <div ref="promptWrapEl" class="demo-prompt-wrap">
              <t-textarea v-model="promptModel" class="demo-prompt-area" :autosize="{ minRows: 8, maxRows: 20 }"
                :placeholder="PROMPT_PLACEHOLDER" data-demo-prompt />
            </div>
            <!-- 第 93 轮：占位变量缺失的轻量提醒（删掉 {{fields_schema}} / {{document_text}} 时立即出现） -->
            <div v-if="promptMissing.length" class="demo-prompt-warn" data-demo-prompt-warn>
              <t-icon name="error-circle-filled" size="14px" />
              模板缺少必需变量 {{ promptMissing.join(' / ') }}，保存后该部分内容不会注入提示词
            </div>
            <div class="demo-advanced-actions">
              <t-button variant="outline" size="small" data-demo-prompt-reset @click="resetPromptTemplate">
                恢复默认模板
              </t-button>
            </div>
          </div>

          <!-- 引用搜索：与「劳动合同设置」同款（浮层不被裁剪）。高级分组下隐藏。 -->
          <div v-if="settingsGroup !== 'advanced'" class="demo-ref-search" data-demo-ref>
            <DemoRefPicker :options="refOptions" :exclude="draftRefKeys"
              placeholder="搜索并引用模块内其它列表字段" @select="onRefSelect" />
          </div>
        </div>
      </template>
    </StandardSettingDrawer>

    <!-- 编辑抽屉：人事同款基座；表单列数按实测宽度自适应，预览打开时切分栏 -->
    <StandardDetailDrawer v-model:visible="recordVisible" :title="recordTitle"
      :mode="previewOpen ? 'split' : 'form'" :width="previewOpen ? '1180px' : ''"
      :min-width="previewOpen ? 1000 : 0" :max-width="1400"
      :storage-key="previewOpen ? 'weknora-demo-record-split-width' : 'weknora-demo-record-width'"
      :form="formModel" :fields="drawerFormFields" :errors="formErrors"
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

      <div class="demo-form-wrap" ref="formWrapEl" :data-cols="formCols" data-demo-form-wrap>
        <StandardDetailForm v-if="baseFormFields.length" :fields="baseFormFields" :form="formModel"
          :errors="formErrors" section-title="基础信息" :two-column="formCols > 1" data-demo-form-base>
          <!-- 状态：纯语义彩色文字，无 input / 无下拉框 -->
          <template #field-状态="{ field }">
            <span class="demo-status is-plain" :class="`is-${statusToneOf(String(formModel[field.name] || ''))}`"
              data-demo-status-text>{{ formModel[field.name] || '' }}</span>
          </template>

          <!-- 附件：网格列数与表单列数联动，操作只留纯图标 -->
          <template #field-附件>
            <div class="demo-attach" :class="`is-cols-${attachCols}`" data-demo-attach-field
              :data-demo-attach-cols="attachCols">
              <div v-for="(a, i) in formAttachments" :key="a.name" class="demo-attach-card"
                :data-demo-attach-item="a.name">
                <t-icon name="file" size="16px" class="demo-attach-icon" />
                <span class="demo-attach-name" :title="a.name">{{ a.name }}</span>
                <span class="demo-attach-ops">
                  <t-tooltip content="预览" placement="top">
                    <t-button variant="text" size="small" shape="square" class="demo-icon-btn"
                      data-demo-attach-open @click="openPreview(i)">
                      <template #icon><t-icon name="browse" size="15px" /></template>
                    </t-button>
                  </t-tooltip>
                  <CompactConfirm content="确定删除此附件？" @confirm="onAttachRemove(i)" placement="left">
                    <t-button variant="text" size="small" shape="square" theme="danger" class="demo-icon-btn"
                      title="删除" data-demo-attach-del>
                      <template #icon><t-icon name="delete" size="15px" /></template>
                    </t-button>
                  </CompactConfirm>
                </span>
              </div>
              <div v-if="!formAttachments.length" class="demo-attach-empty">暂无附件</div>
            </div>
          </template>
        </StandardDetailForm>

        <StandardDetailForm v-if="extFormFields.length" :fields="extFormFields" :form="formModel"
          :errors="formErrors" section-title="扩展信息" :two-column="formCols > 1" data-demo-form-ext />

        <!-- 单据档案：主表 + 明细子表钩稽（数量 × 单价 → 小计 → 主表金额） -->
        <DemoDetailLines v-if="activeCard === 'doc' && !previewOpen" v-model="detailLines"
          @total="onDetailTotal" />

        <!-- 源文件预览：单据档案（整本）+ 票据分页（定位到当前页）都折叠在表单下方 -->
        <div v-if="!previewOpen && (activeCard === 'doc' || activeCard === 'receipt')"
          class="demo-source" data-demo-source>
          <button type="button" class="demo-source-toggle" data-demo-source-toggle @click="sourceOpen = !sourceOpen">
            <t-icon :name="sourceOpen ? 'chevron-up' : 'chevron-down'" size="14px" />
            {{ sourceOpen ? '收起源文件预览' : '展开源文件预览' }}
          </button>
          <div v-if="sourceOpen" class="demo-src-frame" data-demo-source-panel>
            <div class="demo-src-bar">
              <span class="demo-src-name" :title="sourceFileName">{{ sourceFileName }}</span>
            </div>
            <div class="demo-src-stage">
              <!-- 真实两页 PDF（frontend/public/demo-sample.pdf），与原项目知识库预览同样
                   用 <iframe> 直接交给浏览器内置阅读器 —— 页码 / 缩放 / 旋转 / 下载 / 打印
                   全部来自浏览器原生工具栏（第 93 轮删掉自造的 100% / ± 缩放 / 全屏按钮组）。
                   票据分页用 `#page=N` 定位到对应页；`view=FitH` 让最窄抽屉也没有横向滚动条。
                   不写 sandbox：PDF 阅读器是插件，沙箱会把它挡掉（原项目同样不加）。 -->
              <iframe :key="sourceFileSrc" class="demo-src-iframe" :src="sourceFileSrc" data-demo-source-iframe
                :title="`${sourceFileName}预览`" />
            </div>
          </div>
        </div>
      </div>
    </StandardDetailDrawer>

    <StandardImportDialog v-model:visible="importVisible" title="导入" module-label="记录" :show-template="true"
      :on-download="downloadTemplate" @imported="onImported" />

    <DemoUploadDialog v-model:visible="uploadVisible" :title="uploadTitle" :category-label="uploadCategoryLabel"
      :categories="uploadCategories" :samples="uploadSamples" @done="onUploadDone" />

    <DemoListPrint v-model:visible="printVisible" title="打印预览" :paper-title="printPaperTitle"
      :subtitle="printSubtitle" :headers="printHeaders" :rows="printRows" :foot-text="printFootText" />
  </div>
</template>

<script setup lang="ts">
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
import {
  buildExtractPrompt, missingPromptSlots, nextCopyFieldName, splitFieldSections, PROMPT_SLOTS,
} from './demo/demoSettings'
import { sortRowsForList, DEFAULT_SORT_KEY } from './demo/demoList'
import { formColumnsOf, attachmentColumnsOf, type FormColumns } from './demo/demoLayout'
import { splitReceiptPages, receiptPageLabel, pdfSrcOf, type ReceiptPage } from './demo/demoReceipt'
import DemoListPrint from './demo/DemoListPrint.vue'
import DemoRefPicker, { type DemoRefOption } from './demo/DemoRefPicker.vue'
import DemoUploadDialog, { type UploadSample } from './demo/DemoUploadDialog.vue'
import DemoDetailLines, { type DetailLine } from './demo/DemoDetailLines.vue'
import type { FilterFieldSpec } from './businessFilter'

// ---------------------------------------------------------------------------
// 卡片 / 子分类 / 字段模型
//
// 第 95 轮把 Demo 扩到 4 张卡，覆盖二开的三大数据处理模式：
//   表单台账（模式二 手动录入 + 模式三 表格导入）→ 在用记录 | 归档记录
//   单据档案（模式一 B：单文件整本，合同/证照/维保）→ 有效单据 | 历史单据
//   票据分页（模式一 A：单文件多页 / 多文件自动拆单）→ 增值税发票 | 行程单据
//   历史记录（统一文件解析与提取任务台账）→ 无子分类
// 字段配置粒度仍是「卡片 + 子分类」，一张卡内两套字段互不覆盖。
// ---------------------------------------------------------------------------
type CardKey = 'form' | 'doc' | 'receipt' | 'history'
type SubKey = 'active' | 'archived' | 'vat' | 'trip'
type StateKey = `${CardKey}:${SubKey}`

const CARDS: Array<{ key: CardKey; label: string; unit: string; icon: string }> = [
  { key: 'form', label: '表单台账', unit: '条', icon: 'file' },
  { key: 'doc', label: '单据档案', unit: '份', icon: 'folder' },
  { key: 'receipt', label: '票据分页', unit: '张', icon: 'file-paste' },
  { key: 'history', label: '历史记录', unit: '项', icon: 'time' },
]
const cardLabel = (k: CardKey) => CARDS.find((c) => c.key === k)?.label || ''

/**
 * 子分类定义（文案与列表上的子标签完全一致，避免两处各叫一套名字）。
 *
 * `history` 没有子分类：它是「已上传文件」的台账，不按状态再切一刀。
 * 内部仍保留一个 `active` 槽位承载字段状态，避免大量 `undefined` 判断。
 */
const SUB_DEFS: Record<CardKey, Array<{ key: SubKey; label: string }>> = {
  form: [{ key: 'active', label: '在用记录' }, { key: 'archived', label: '归档记录' }],
  doc: [{ key: 'active', label: '有效单据' }, { key: 'archived', label: '历史单据' }],
  receipt: [{ key: 'vat', label: '增值税发票' }, { key: 'trip', label: '行程单据' }],
  history: [],
}
const subDefsOf = (card: CardKey) => SUB_DEFS[card]
const subLabelOf = (sub: SubKey, card: CardKey = activeCard.value) => SUB_DEFS[card].find((s) => s.key === sub)?.label || '历史记录'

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
  receipt: [
    mkField('名称', 'text', { required: true }),
    mkField('编号', 'text'),
    mkField('金额', 'amount'),
    mkField('日期', 'date'),
    mkField('分页', 'text'),
    mkField('状态', 'status', { locked: true, lockReason: '系统状态字段：由业务流转维护，不可删除' }),
    mkField('附件', 'attachment'),
    mkField('所属公司', 'text', { group: 'ext', isDefault: false }),
    mkField('备注', 'textarea', { group: 'ext', isDefault: false }),
  ],
  history: [
    mkField('文件名', 'text', { required: true }),
    mkField('归属分类', 'text'),
    mkField('页数', 'number'),
    mkField('解析状态', 'status', { locked: true, lockReason: '任务状态字段：由解析链路维护，不可删除' }),
    mkField('提取状态', 'status', { locked: true, lockReason: '任务状态字段：由提取链路维护，不可删除' }),
    mkField('上传时间', 'datetime'),
  ],
}

/** 所有「卡片:子分类」状态槽（历史记录没有子分类，用 active 兜一个）。 */
const ALL_KEYS: StateKey[] = CARDS.flatMap((c) => {
  const defs = SUB_DEFS[c.key]
  const subs: SubKey[] = defs.length ? defs.map((s) => s.key) : ['active']
  return subs.map((s) => `${c.key}:${s}` as StateKey)
})

const cloneFields = (list: DemoField[]): DemoField[] => list.map((f) => ({
  ...f,
  refSource: f.refSource ? { ...f.refSource } : undefined,
}))

/** 每个子分类一份**独立副本**：改归档记录的字段不会动到在用记录。 */
function buildFieldState(): Record<StateKey, DemoField[]> {
  const out = {} as Record<StateKey, DemoField[]>
  for (const k of ALL_KEYS) {
    const [card] = k.split(':') as [CardKey, SubKey]
    out[k] = cloneFields(FIELDS[card])
  }
  return out
}
function buildVisibleState(fields: Record<StateKey, DemoField[]>): Record<StateKey, string[]> {
  const out = {} as Record<StateKey, string[]>
  for (const k of ALL_KEYS) out[k] = fields[k].filter((f) => f.enabled && f.isDefault).map((f) => f.name)
  return out
}

const fieldsByState = ref(buildFieldState())
const visibleByState = ref(buildVisibleState(fieldsByState.value))

/** 默认字段级规则（编号的形态固定，先给一条可用的兜底正则）。 */
const DEFAULT_RULES: Record<string, string> = { 编号: '\\b[A-Z]{2}-\\d{4}-\\d{3}\\b' }
const rulesByState = ref(Object.fromEntries(ALL_KEYS.map((k) => [k, { ...DEFAULT_RULES }])) as Record<StateKey, Record<string, string>>)

const promptByState = ref(Object.fromEntries(ALL_KEYS.map((k) => {
  const [card, sub] = k.split(':') as [CardKey, SubKey]
  return [k, buildExtractPrompt({
    scopeLabel: subLabelOf(sub, card),
    fields: fieldsByState.value[k],
    rules: rulesByState.value[k],
  })]
})) as Record<StateKey, string>)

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
  /** 票据分页：子分类（vat 增值税发票 / trip 行程单据） */
  sub?: 'vat' | 'trip'
  /** 票据分页：来源文件页序号 / 总页数 / 分页标（多页才非空） */
  pageNo?: number
  pageCount?: number
  pageLabel?: string
  /** 单据档案：明细子表（数量 × 单价 → 主表金额） */
  details?: Array<{ name: string; qty: number; price: number }>
  /** 历史记录台账列 */
  文件名?: string
  归属分类?: string
  页数?: number
  解析状态?: string
  提取状态?: string
  上传时间?: string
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
  { id: 'f13', card: 'form', archived: false, 名称: '赵敏', 编号: 'YG-2026-013', 金额: 11800, 日期: '2026-11-24', 状态: '正常', 附件: [], 负责人: '孙丽', 所属公司: '重庆星达铜业有限公司', 身份证号: '500101199009120163', 出生日期: '1990-09-12', 备注: '' },
  { id: 'f14', card: 'form', archived: false, 名称: '孙浩', 编号: 'YG-2026-014', 金额: 15600, 日期: '2026-11-25', 状态: '预警', 附件: [{ name: '培训记录.pdf' }], 负责人: '王敏', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500112198712030174', 出生日期: '1987-12-03', 备注: '证书 60 天内到期' },
  { id: 'f15', card: 'form', archived: false, 名称: '周雪', 编号: 'YG-2026-015', 金额: 8900, 日期: '2026-11-26', 状态: '正常', 附件: [], 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 身份证号: '500104199805210186', 出生日期: '1998-05-21', 备注: '' },
  { id: 'f16', card: 'form', archived: true, 名称: '许峰', 编号: 'YG-2026-016', 金额: 14500, 日期: '2026-10-08', 状态: '停用', 附件: [{ name: '离职证明.pdf' }], 负责人: '刘洋', 所属公司: '重庆星达铜业有限公司', 身份证号: '500113197806240132', 出生日期: '1978-06-24', 备注: '已归档' },
  { id: 'f17', card: 'form', archived: true, 名称: '邓丽', 编号: 'YG-2026-017', 金额: 9900, 日期: '2026-10-15', 状态: '停用', 附件: [], 负责人: '刘洋', 所属公司: '重庆均和汽车运输有限公司', 身份证号: '500101199502170140', 出生日期: '1995-02-17', 备注: '已归档' },
  { id: 'f18', card: 'form', archived: true, 名称: '曹阳', 编号: 'YG-2026-018', 金额: 17100.8, 日期: '2026-10-28', 状态: '停用', 附件: [{ name: '离职证明.pdf' }, { name: '交接清单.pdf' }], 负责人: '赵磊', 所属公司: '重庆星达铜业有限公司', 身份证号: '500103199812250157', 出生日期: '1998-12-25', 备注: '已归档' },

  { id: 'd1', card: 'doc', archived: false, 名称: '道路运输经营许可证', 编号: 'YS-2026-001', 金额: 0, 日期: '2026-11-01', 状态: '正常', 附件: [{ name: '道路运输经营许可证.pdf' }], 所属公司: '重庆均和汽车运输有限公司', 备注: '有效期至 2027-10-31' },
  { id: 'd2', card: 'doc', archived: false, 名称: '车辆行驶证', 编号: 'XS-2026-002', 金额: 0, 日期: '2026-11-04', 状态: '正常', 附件: [{ name: '行驶证正页.jpg' }, { name: '行驶证副页.jpg' }], 所属公司: '重庆均和汽车运输有限公司', 备注: '' },
  { id: 'd3', card: 'doc', archived: false, 名称: '保险单（交强险）', 编号: 'BX-2026-003', 金额: 1860, 日期: '2026-11-07', 状态: '预警', 附件: [{ name: '交强险保单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '30 天内到期' },
  { id: 'd4', card: 'doc', archived: false, 名称: '二级维护竣工合格证', 编号: 'WX-2026-004', 金额: 2460, 日期: '2026-11-11', 状态: '正常', 附件: [{ name: '维护记录.pdf' }, { name: '竣工合格证.pdf' }, { name: '结算单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '', details: [{ name: '更换机油机滤', qty: 1, price: 980 }, { name: '四轮保养', qty: 1, price: 680 }, { name: '工时费', qty: 2, price: 400 }] },
  { id: 'd5', card: 'doc', archived: false, 名称: '市电账单 2026-11', 编号: 'DL-2026-005', 金额: 126800.55, 日期: '2026-11-16', 状态: '正常', 附件: [{ name: '市电账单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '' },
  { id: 'd6', card: 'doc', archived: false, 名称: '道路运输证', 编号: 'YS-2026-006', 金额: 0, 日期: '2026-11-19', 状态: '停用', 附件: [], 所属公司: '重庆均和汽车运输有限公司', 备注: '已注销' },
  { id: 'd7', card: 'doc', archived: true, 名称: '发票（通行费）', 编号: 'FP-2026-007', 金额: 3260.8, 日期: '2026-10-12', 状态: '正常', 附件: [{ name: '通行费发票.pdf' }, { name: '行程单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '已归档' },
  { id: 'd8', card: 'doc', archived: true, 名称: '光伏账单 2026-10', 编号: 'GF-2026-008', 金额: 86400.2, 日期: '2026-10-25', 状态: '正常', 附件: [{ name: '光伏结算单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '已归档' },
  // 第 92/95 轮：15 个附件的演示记录 —— 用来验证附件区在限定高度内滚动，而不是把抽屉撑爆
  { id: 'd9', card: 'doc', archived: false, 名称: '车辆综合档案（多附件）', 编号: 'ZH-2026-009', 金额: 0, 日期: '2026-11-20', 状态: '正常', 附件: [
    { name: '行驶证正页.jpg' }, { name: '行驶证副页.jpg' }, { name: '道路运输证.pdf' },
    { name: '交强险保单.pdf' }, { name: '商业险保单.pdf' }, { name: '车船税完税证明.pdf' },
    { name: '二级维护竣工合格证.pdf' }, { name: '综合性能检测报告.pdf' }, { name: '尾气检测报告.pdf' },
    { name: 'GPS 安装证明.pdf' }, { name: '驾驶员从业资格证.jpg' }, { name: '车辆登记证书.pdf' },
    { name: '购车发票.pdf' }, { name: '车辆照片-正面.jpg' }, { name: '车辆照片-侧面.jpg' },
  ], 所属公司: '重庆均和汽车运输有限公司', 备注: '15 个附件，用于验证内部滚动' },
  { id: 'd10', card: 'doc', archived: false, 名称: '车辆技术档案（年审）', 编号: 'JS-2026-010', 金额: 480, 日期: '2026-11-22', 状态: '正常', 附件: [{ name: '年审合格证明.pdf' }], 所属公司: '重庆均和汽车运输有限公司', 备注: '' },
  { id: 'd11', card: 'doc', archived: true, 名称: '保险单（商业险）2025', 编号: 'BX-2026-011', 金额: 4280, 日期: '2026-09-30', 状态: '正常', 附件: [{ name: '商业险保单.pdf' }], 所属公司: '重庆星达铜业有限公司', 备注: '已归档' },

  // 票据分页（模式一 A）：同源两页的 P1/P2 两条 + 单页票据（严禁 P1）
  { id: 'r1', card: 'receipt', archived: false, sub: 'vat', 名称: '增值税专用发票', 编号: '26507000000358964599', 金额: 30075.63, 日期: '2026-11-05', 状态: '正常', 附件: [{ name: '增值税发票-26507000000358964599.pdf' }], pageNo: 1, pageCount: 2, pageLabel: 'P1', 所属公司: '重庆星达铜业有限公司', 备注: '' },
  { id: 'r2', card: 'receipt', archived: false, sub: 'vat', 名称: '增值税专用发票（明细）', 编号: '26507000000358964599', 金额: 0, 日期: '2026-11-05', 状态: '正常', 附件: [{ name: '增值税发票-26507000000358964599.pdf' }], pageNo: 2, pageCount: 2, pageLabel: 'P2', 所属公司: '重庆星达铜业有限公司', 备注: '同一来源文件第 2 页' },
  { id: 'r3', card: 'receipt', archived: false, sub: 'vat', 名称: '增值税普通发票', 编号: '26507000000166728130', 金额: 1497.3, 日期: '2026-11-12', 状态: '正常', 附件: [{ name: '普通发票.pdf' }], pageNo: 1, pageCount: 1, pageLabel: '', 所属公司: '重庆星达铜业有限公司', 备注: '' },
  { id: 'r4', card: 'receipt', archived: false, sub: 'trip', 名称: '滴滴出行行程单', 编号: '行程单-20261118-01', 金额: 186.5, 日期: '2026-11-18', 状态: '正常', 附件: [{ name: '滴滴行程单.pdf' }], pageNo: 1, pageCount: 1, pageLabel: '', 所属公司: '重庆均和汽车运输有限公司', 备注: '' },
  { id: 'r5', card: 'receipt', archived: false, sub: 'trip', 名称: '高速公路通行费票据', 编号: '通行费-20261120-07', 金额: 1186, 日期: '2026-11-20', 状态: '正常', 附件: [{ name: '通行费票据.pdf' }], pageNo: 1, pageCount: 1, pageLabel: '', 所属公司: '重庆均和汽车运输有限公司', 备注: 'ETC 汇总' },
  { id: 'r6', card: 'receipt', archived: false, sub: 'vat', 名称: '增值税专用发票', 编号: '26507000000113577687', 金额: 1135, 日期: '2026-11-21', 状态: '预警', 附件: [{ name: '专票-1135.pdf' }], pageNo: 1, pageCount: 1, pageLabel: '', 所属公司: '重庆星达铜业有限公司', 备注: '税号待核对' },

  // 历史记录：统一文件解析与提取任务台账（含 1 条失败样例，用于演示「重试」）
  { id: 'h1', card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [], 文件名: '增值税发票-26507000000358964599.pdf', 归属分类: '票据分页', 页数: 2, 解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-28 09:12' },
  { id: 'h2', card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [], 文件名: '二级维护竣工记录.pdf', 归属分类: '单据档案', 页数: 3, 解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-27 16:40' },
  { id: 'h3', card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [], 文件名: '滴滴行程单-20261118.pdf', 归属分类: '票据分页', 页数: 1, 解析状态: '已完成', 提取状态: '提取成功', 上传时间: '2026-11-26 11:05' },
  { id: 'h4', card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [], 文件名: '服务合同-2026.pdf', 归属分类: '单据档案', 页数: 2, 解析状态: '已完成', 提取状态: '提取失败', 上传时间: '2026-11-25 15:22' },
  { id: 'h5', card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [], 文件名: '发票扫描件-模糊.pdf', 归属分类: '票据分页', 页数: 1, 解析状态: '解析失败', 提取状态: '待提取', 上传时间: '2026-11-25 10:03' },
])

// ---------------------------------------------------------------------------
// 卡片 / 子标签 / 可见列
// ---------------------------------------------------------------------------
const activeCard = ref<CardKey>('form')
const subView = ref<SubKey>('active')
const curKey = computed<StateKey>(() => `${activeCard.value}:${subView.value}` as StateKey)
const curFields = computed(() => fieldsByState.value[curKey.value] || [])
const visibleKeys = computed(() => visibleByState.value[curKey.value] || [])

const subViews = computed(() => SUB_DEFS[activeCard.value].map((s) => ({ value: s.key, label: s.label })))
/** 历史记录没有子标签：整条子标签栏隐藏，避免留一个空胶囊。 */
const hasSubViews = computed(() => subViews.value.length > 0)

/** 4 张卡各自的行数（历史记录是任务台账，也按行数计）。 */
const kpiCards = computed<KpiCard[]>(() => CARDS.map((c) => ({
  key: c.key, label: c.label, icon: c.icon,
  value: String(rows.value.filter((r) => r.card === c.key).length),
  unit: c.unit, action: 'type', typeValue: c.key,
})))

function onCardClick(card: KpiCard) {
  if (card.action !== 'type' || !card.typeValue) return
  activeCard.value = card.typeValue as CardKey
  // 子分类回落到该卡的首个胶囊（历史记录没有胶囊 → active 兜底）
  subView.value = SUB_DEFS[activeCard.value][0]?.key || 'active'
  selectedKeys.value = []
  filterState.value = { ...filterState.value, keyword: '', dateRange: [], status: '__all__' }
}
function onSubViewChange() { selectedKeys.value = [] }

function onColumnsChange(keys: string[]) { visibleByState.value[curKey.value] = keys }
function resetColumns() {
  visibleByState.value[curKey.value] = curFields.value
    .filter((f) => f.enabled && f.isDefault).map((f) => f.name)
}
function selectAllColumns() {
  visibleByState.value[curKey.value] = curFields.value.filter((f) => f.enabled).map((f) => f.name)
}

const columnDefs = computed(() => curFields.value
  .filter((f) => f.enabled)
  .map((f) => ({ key: f.name, label: f.label })))

// ---------------------------------------------------------------------------
// 筛选 + 默认升序
// ---------------------------------------------------------------------------
const filterState = ref<Record<string, any>>({ keyword: '', dateRange: [], status: '__all__' })
/** 筛选器随卡片变化：历史台账只有关键词（没有业务状态与日期区间）。 */
const filterFields = computed<FilterFieldSpec[]>(() => {
  if (activeCard.value === 'history') {
    return [{ key: 'keyword', type: 'keyword', placeholder: '搜索文件名或归属分类' }]
  }
  return [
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
})
/** 主排序键：日期升序（第 91 轮）。筛选、切卡片、重置都不改变这个默认口径。 */
const sortKey = ref(DEFAULT_SORT_KEY)
const sortOrder = ref<'asc' | 'desc'>('asc')

/**
 * 子分类是否命中当前行（第 95 轮起是**真实数据过滤**，不再是纯字段维度）：
 *   · 表单台账 / 单据档案 → 在用 / 归档按 `archived` 切；
 *   · 票据分页            → 增值税发票 / 行程单据按 `sub` 切；
 *   · 历史记录            → 没有子分类，恒命中。
 */
function matchSub(r: DemoRow): boolean {
  const card = activeCard.value
  if (card === 'form' || card === 'doc') {
    return subView.value === 'archived' ? r.archived : !r.archived
  }
  if (card === 'receipt') return (r.sub || 'vat') === subView.value
  return true
}

const filteredRows = computed(() => {
  const st = filterState.value
  const kw = String(st.keyword || '').trim().toLowerCase()
  const status = String(st.status || '__all__')
  const range = Array.isArray(st.dateRange) ? st.dateRange : []
  const hit = rows.value.filter((r) => {
    if (r.card !== activeCard.value) return false
    if (!matchSub(r)) return false
    if (status !== '__all__' && r['状态'] !== status) return false
    if (range.length === 2 && range[0] && range[1]) {
      if (r['日期'] < range[0] || r['日期'] > range[1]) return false
    }
    if (kw) {
      const hay = Object.entries(r)
        .filter(([k]) => k !== 'id' && k !== 'card' && k !== '附件' && k !== 'archived' && k !== 'details')
        .map(([, v]) => String(v ?? '').toLowerCase()).join(' ')
      if (!hay.includes(kw)) return false
    }
    return true
  })
  return sortRowsForList(hit, sortKey.value, sortOrder.value)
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
  if (v === '正常' || v === '已完成' || v === '提取成功') return 'ok'
  if (v === '预警' || v === '提取中' || v === '解析中' || v === '上传中') return 'warn'
  if (v === '停用' || v === '提取失败' || v === '解析失败') return 'danger'
  return 'idle'
}

// ---------------------------------------------------------------------------
// 列宽预算（含设置抽屉的实时预览）
// ---------------------------------------------------------------------------
const scrollEl = ref<HTMLElement | null>(null)
const availableWidth = ref(0)
let ro: ResizeObserver | null = null

/**
 * 设置抽屉打开时，列表列宽按**草稿**算 —— 改一格列宽，背景列表立刻跟着变。
 * 取消或直接关抽屉时 `settingsVisible` 变 false，草稿不再参与计算，
 * 列表自动回到已保存的列宽（这就是「取消即回滚」的实现，无需额外快照）。
 */
const settingsVisible = ref(false)
function widthOfField(f: DemoField): number {
  if (settingsVisible.value) {
    const draft = settingsDrafts.value[subView.value]?.find((x) => x.name === f.name)
    if (draft) return draft.width
  }
  return f.width
}

const budgetInputs = computed<BudgetColumnInput[]>(() => curFields.value
  .filter((f) => f.enabled && visibleKeys.value.includes(f.name))
  .map((f) => ({
    key: f.name,
    label: f.label,
    width: widthOfField(f),
    values: filteredRows.value.map((r) => cellText(r, f)),
  })))

const columnPlan = computed(() => budgetColumnWidths(budgetInputs.value, availableWidth.value))
const planOf = (name: string) => columnPlan.value.find((p) => p.key === name)

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 }]
  for (const f of curFields.value) {
    if (!f.enabled || !visibleKeys.value.includes(f.name)) continue
    const plan = planOf(f.name)
    const width = plan?.width ?? 120
    const ellipsis = !!plan?.ellipsis
    const numeric = f.dataType === 'amount' || f.dataType === 'number'
    // TDesign 的 align 只作用到 th / td，表尾 td 拿不到对齐类 —— 必须自己给 foot，
    // 否则金额数据靠右、合计靠左（第 91 轮修的就是这个）。
    const foot = numeric
      ? (h: any) => h('div', { class: 'demo-foot-num' }, footTextOf(f))
      : undefined
    if (!f.refSource && f.dataType === 'status') {
      // 状态列可能出现多列（历史记录有「解析状态 / 提取状态」），
      // 所以 colKey 必须用字段名，渲染时按字段取值，不能写死 row['状态']。
      cols.push({
        colKey: f.name,
        title: f.label,
        width,
        ellipsis,
        foot,
        cell: (h: any, p: any) => {
          const v = String(valueOf(p?.row || ({} as DemoRow), f) || '')
          return v ? h('span', { class: `demo-status is-${statusToneOf(v)}` }, v) : h('span')
        },
      })
      continue
    }
    if (!f.refSource && f.dataType === 'attachment') {
      cols.push({ colKey: 'attach', title: f.label, width, ellipsis, foot })
      continue
    }
    if (!f.refSource && f.name === '分页') {
      cols.push({ colKey: 'page', title: f.label, width, ellipsis, foot })
      continue
    }
    cols.push({
      colKey: f.name,
      title: f.label,
      width,
      ellipsis,
      align: numeric ? 'right' : 'left',
      foot,
      cell: (_h: any, p: any) => cellText(p?.row || ({} as DemoRow), f),
    })
  }
  // 历史台账的操作列（⋮ 菜单 + 受控确认气泡，manual 形态）
  if (activeCard.value === 'history') {
    cols.push({ colKey: 'ops', title: '操作', width: 64, align: 'center' })
  }
  return withSpacerColumn(cols)
})

const tableScroll = computed(() => tableScrollOf(curFields.value.filter((f) => f.enabled)))
const { isTableFlat } = useTableFlatState({ loading: false, rows: filteredRows })
const listViewClass = computed(() => flatClassOf(isTableFlat.value))
const { headerFixStyle } = useTableHeaderFix()

const totalAmount = computed(() => filteredRows.value.reduce((s, r) => s + Number(r['金额'] || 0), 0))
const amountVisible = computed(() => curFields.value
  .some((f) => f.enabled && f.name === '金额' && visibleKeys.value.includes(f.name)))

/** 表尾各数值列的显示文本（与 body 同源格式化）。 */
function footTextOf(f: DemoField): string {
  if (f.name === '金额') return amountVisible.value ? money(totalAmount.value) : ''
  return ''
}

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

// ---------------------------------------------------------------------------
// 工具栏主按钮（表单台账=新增 / 单据档案、票据分页=上传 / 历史记录=无）
// ---------------------------------------------------------------------------
const primaryAction = computed<{ text: string; icon?: string } | undefined>(() => {
  if (activeCard.value === 'form') return { text: '新增', icon: 'add' }
  if (activeCard.value === 'doc' || activeCard.value === 'receipt') return { text: '上传', icon: 'upload' }
  return undefined
})
const settingsText = computed(() => (activeCard.value === 'history' ? '' : '设置'))
const canImport = computed(() => activeCard.value === 'form')

function onPrimary() {
  if (activeCard.value === 'form') { openCreate(); return }
  if (activeCard.value === 'doc' || activeCard.value === 'receipt') {
    uploadCard.value = activeCard.value
    uploadVisible.value = true
  }
}

/** 历史记录是任务台账，点行不打开编辑抽屉。 */
function onRowClick({ row }: any) {
  if (activeCard.value === 'history') return
  openEdit(row as DemoRow)
}

// ---------------------------------------------------------------------------
// 模拟上传（模式一 A / B）：上传 → 解析 → 提取 → 入列，同时写历史台账
// ---------------------------------------------------------------------------
type UploadCard = 'doc' | 'receipt'
const uploadVisible = ref(false)
const uploadCard = ref<UploadCard>('doc')

const UPLOAD_CATEGORIES: Record<UploadCard, string[]> = {
  doc: ['维保记录', '合同文件', '证照文件'],
  receipt: ['增值税专用发票', '增值税普通发票', '行程单据'],
}
const UPLOAD_SAMPLES: Record<UploadCard, UploadSample[]> = {
  doc: [
    { key: 'wx', label: '二级维护竣工记录（3 页）', fileName: '二级维护竣工记录.pdf', pages: 3 },
    { key: 'ht', label: '服务合同（2 页）', fileName: '服务合同-2026.pdf', pages: 2 },
  ],
  receipt: [
    { key: 'multi', label: '单份多页发票（2 页）', fileName: '增值税发票-多页.pdf', pages: 2 },
    { key: 'single', label: '单页票据（1 页）', fileName: '单页票据.pdf', pages: 1 },
  ],
}
const uploadCategories = computed(() => UPLOAD_CATEGORIES[uploadCard.value])
const uploadSamples = computed(() => UPLOAD_SAMPLES[uploadCard.value])
const uploadTitle = computed(() => (uploadCard.value === 'receipt' ? '上传票据' : '上传单据'))
const uploadCategoryLabel = computed(() => (uploadCard.value === 'receipt' ? '票据类型' : '单据分类'))

let uploadSeq = 0
const todayStr = () => new Date().toISOString().slice(0, 10)
const nowText = () => new Date().toISOString().slice(0, 16).replace('T', ' ')
const nextSerial = (prefix: string, card: CardKey) =>
  `${prefix}-2026-${String(rows.value.filter((r) => r.card === card).length + 1).padStart(3, '0')}`

function pushHistory(fileName: string, category: string, pages: number) {
  rows.value.unshift({
    id: `h-up-${++uploadSeq}`,
    card: 'history', archived: false, 名称: '', 编号: '', 金额: 0, 日期: '', 状态: '', 附件: [],
    文件名: fileName, 归属分类: category, 页数: pages,
    解析状态: '已完成', 提取状态: '提取成功', 上传时间: nowText(),
  })
}

function onUploadDone(payload: { category: string; sample: UploadSample }) {
  const { category, sample } = payload
  if (uploadCard.value === 'doc') {
    rows.value.unshift({
      id: `d-up-${++uploadSeq}`,
      card: 'doc', archived: false,
      名称: sample.fileName.replace(/\.[^.]+$/, ''),
      编号: nextSerial('DOC', 'doc'),
      金额: 0, 日期: todayStr(), 状态: '正常',
      附件: [{ name: sample.fileName }],
      所属公司: '重庆星达铜业有限公司',
      备注: `模拟上传 · ${category} · ${sample.pages} 页（整本单条，不分页）`,
    })
    subView.value = 'active'
    pushHistory(sample.fileName, cardLabel('doc'), sample.pages)
    MessagePlugin.success(`已上传并提取「${sample.fileName}」`)
    return
  }

  // 票据分页：多页来源自动拆单，单页来源只有一条（且不挂 P1）
  const pages: ReceiptPage[] = splitReceiptPages(sample.pages)
  pages.forEach((p) => {
    rows.value.unshift({
      id: `r-up-${++uploadSeq}`,
      card: 'receipt', archived: false,
      sub: category.includes('行程') ? 'trip' : 'vat',
      名称: pages.length > 1 ? `${sample.fileName.replace(/\.[^.]+$/, '')}（第 ${p.pageNo} 页）` : sample.fileName.replace(/\.[^.]+$/, ''),
      编号: nextSerial('FP', 'receipt'),
      金额: 0, 日期: todayStr(), 状态: '正常',
      附件: [{ name: sample.fileName }],
      pageNo: p.pageNo, pageCount: p.pageCount,
      pageLabel: receiptPageLabel(p.pageNo, p.pageCount),
      所属公司: '重庆星达铜业有限公司',
      备注: pages.length > 1 ? `同源文件第 ${p.pageNo} / ${p.pageCount} 页` : '单页票据',
    })
  })
  subView.value = category.includes('行程') ? 'trip' : 'vat'
  pushHistory(sample.fileName, cardLabel('receipt'), sample.pages)
  MessagePlugin.success(pages.length > 1
    ? `已拆分为 ${pages.length} 条票据记录`
    : '已上传 1 条票据记录')
}

// ---------------------------------------------------------------------------
// 历史记录：重试 / 删除（⋮ 菜单必须走 `manual` 受控形态）
// ---------------------------------------------------------------------------
const histDelId = ref('')
function histMenuOptions(row: DemoRow) {
  const done = row['解析状态'] === '已完成' && row['提取状态'] === '提取成功'
  return [
    { content: '重试', value: 'retry', disabled: done },
    { content: '删除', value: 'delete', theme: 'error' },
  ]
}
function onHistMenu(row: DemoRow, value: string) {
  if (value === 'retry') { retryHistoryTask(row); return }
  if (value === 'delete') histDelId.value = row.id
}
function retryHistoryTask(row: DemoRow) {
  if (row['解析状态'] === '已完成' && row['提取状态'] === '提取成功') return
  row['解析状态'] = '解析中'
  row['提取状态'] = '提取中'
  window.setTimeout(() => {
    row['解析状态'] = '已完成'
    row['提取状态'] = '提取成功'
    MessagePlugin.success('重新提取完成')
  }, 900)
}
function deleteHistoryTask(row: DemoRow) {
  rows.value = rows.value.filter((r) => r.id !== row.id)
  histDelId.value = ''
  MessagePlugin.success('已删除任务记录')
}

function exportHeaders(): string[] {
  return curFields.value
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
// 设置抽屉：子分类胶囊 + 纵向字段分区 + 草稿隔离
// ---------------------------------------------------------------------------
const settingsGroup = ref<string>('active')
const advancedSub = ref<SubKey>('active')
const extractMode = ref(false)
const advancedMode = ref(false)
const settingsDrafts = ref<Record<string, DemoField[]>>({ active: [], archived: [] })
const settingsRules = ref<Record<string, Record<string, string>>>({ active: {}, archived: {} })
const settingsPrompts = ref<Record<string, string>>({ active: '', archived: '' })
const dragKey = ref('')
const delName = ref('')

/** 当前分组一定是某个子分类（高级分组不渲染字段列表）。 */
const activeDraft = computed<DemoField[]>(() => settingsDrafts.value[settingsGroup.value] || [])
const draftRules = computed<Record<string, string>>(() => settingsRules.value[settingsGroup.value] || {})

const settingsTabs = computed(() => {
  const tabs = subDefsOf(activeCard.value).map((s) => ({
    key: s.key as string,
    label: s.label,
    count: (settingsDrafts.value[s.key] || []).length,
  }))
  if (advancedMode.value) tabs.push({ key: 'advanced', label: '高级', count: 1 })
  return tabs
})

/** 与「设置 · 能耗」一致的变量插槽（顺序也一致，来自 demoSettings，生产同款契约）。 */
const PROMPT_PLACEHOLDER = '你是一个单据信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON，未找到的字段输出 null，不臆造内容。'
/** 「示例模板」按能耗同款内容填充（含两个插槽）。 */
const PROMPT_EXAMPLE = `你是一个单据信息提取助手。请从以下文档中提取结构化信息：{{document_text}}

需要提取的字段如下（{{fields_schema}}）：
- 严格按字段名输出 JSON 对象
- 未找到的字段输出 null，不要臆造内容
- 日期统一为 YYYY-MM-DD
- 金额与数字保留原文精度`

const promptWrapEl = ref<HTMLElement | null>(null)

const promptModel = computed<string>({
  get: () => settingsPrompts.value[advancedSub.value] || '',
  set: (v: string) => { settingsPrompts.value[advancedSub.value] = v },
})

/** 当前模板缺哪些必需占位变量（空数组 = 完整，可直接交给后端提取器）。 */
const promptMissing = computed(() => missingPromptSlots(promptModel.value))

/** 点击变量胶囊：插到光标处（无光标则追加），并把光标移到插入内容之后。 */
function insertPromptSlot(slot: string) {
  const cur = promptModel.value || ''
  const ta = promptWrapEl.value?.querySelector('textarea') as HTMLTextAreaElement | null
  if (!ta) { promptModel.value = cur + slot; return }
  const start = ta.selectionStart ?? cur.length
  const end = ta.selectionEnd ?? cur.length
  promptModel.value = cur.slice(0, start) + slot + cur.slice(end)
  void nextTick(() => {
    ta.focus()
    const pos = start + slot.length
    ta.setSelectionRange(pos, pos)
  })
}

function applyPromptExample() {
  promptModel.value = PROMPT_EXAMPLE
}

/** 恢复默认：按当前子分类启用的字段 + 规则重新生成（与打开高级模式时同一份实现）。 */
function resetPromptTemplate() {
  const tpl = buildPromptFor(advancedSub.value)
  if (!tpl) {
    MessagePlugin.warning('当前子分类没有启用字段，无法生成默认模板')
    return
  }
  settingsPrompts.value[advancedSub.value] = tpl
  MessagePlugin.success('已恢复默认模板')
}

/** 当前子分类的自动 Prompt（真实字段 / 类型 / 正则，不是写死的句子）。 */
function buildPromptFor(sub: SubKey): string {
  return buildExtractPrompt({
    scopeLabel: subLabelOf(sub),
    fields: settingsDrafts.value[sub] || [],
    rules: settingsRules.value[sub] || {},
  })
}

/** 字段行 → 生产列表行模型；基础 / 扩展之间插入分区小标题。 */
const draftFieldRows = computed<StandardFieldRow[]>(() => {
  const rows: StandardFieldRow[] = []
  for (const sec of splitFieldSections(activeDraft.value)) {
    if (!sec.fields.length) continue
    rows.push({
      key: `__section_${sec.key}`,
      kind: 'header',
      title: sec.label,
      count: sec.fields.length,
      origin: 'section',
    })
    for (const f of sec.fields) {
      rows.push({
        key: f.name,
        kind: 'field',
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
        refSource: f.refSource,
      } as unknown as StandardFieldRow)
    }
  }
  return rows
})

function openSettings() {
  if (activeCard.value === 'history') return
  settingsVisible.value = true
  extractMode.value = false
  advancedMode.value = false
  settingsGroup.value = subView.value
  advancedSub.value = subView.value
  const defs = subDefsOf(activeCard.value)
  settingsDrafts.value = Object.fromEntries(defs.map((s) => [
    s.key, cloneFields(fieldsByState.value[`${activeCard.value}:${s.key}`] || []),
  ]))
  settingsRules.value = Object.fromEntries(defs.map((s) => [
    s.key, { ...(rulesByState.value[`${activeCard.value}:${s.key}`] || {}) },
  ]))
  settingsPrompts.value = Object.fromEntries(defs.map((s) => [
    s.key, promptByState.value[`${activeCard.value}:${s.key}`] || '',
  ]))
  dragKey.value = ''
  delName.value = ''
}

function pickSettingsGroup(key: string) {
  if (key === 'advanced') {
    if (settingsGroup.value !== 'advanced') advancedSub.value = settingsGroup.value as SubKey
    settingsGroup.value = 'advanced'
    return
  }
  settingsGroup.value = key
}

/** 打开高级模式：末尾追加「高级」并**自动把焦点切过去**，同时按当前子分类重算 Prompt。 */
watch(advancedMode, (on) => {
  if (on) {
    advancedSub.value = settingsGroup.value === 'advanced' ? advancedSub.value : (settingsGroup.value as SubKey)
    settingsGroup.value = 'advanced'
    settingsPrompts.value[advancedSub.value] = buildPromptFor(advancedSub.value)
    return
  }
  if (settingsGroup.value === 'advanced') settingsGroup.value = advancedSub.value
})

function findDraft(name: string) { return activeDraft.value.find((f) => f.name === name) }
const onLabelChange = (row: any, v: string) => { const f = findDraft(row.name); if (f) f.label = v }
const onTypeChange = (row: any, v: string) => { const f = findDraft(row.name); if (f) f.dataType = v }
const onWidthChange = (row: any, v: number) => { const f = findDraft(row.name); if (f) f.width = v }
const onRequiredChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.required = v }
const onDefaultChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.isDefault = v }
const onEnabledChange = (row: any, v: boolean) => { const f = findDraft(row.name); if (f) f.enabled = v }
const onRuleChange = (row: any, v: string) => {
  const sub = settingsGroup.value as SubKey
  settingsRules.value[sub] = { ...settingsRules.value[sub], [row.name]: v }
}

function onFieldMenu(row: any, value: string) {
  if (value === 'copy') { onCopyField(row); return }
  if (value === 'delete') {
    const f = findDraft(row.name)
    if (!f || f.locked) return
    delName.value = row.name
  }
}
function onFieldRemove(row: any) {
  const f = findDraft(row.name)
  delName.value = ''
  if (!f || f.locked) return
  const sub = settingsGroup.value as SubKey
  settingsDrafts.value[sub] = activeDraft.value.filter((x) => x.name !== row.name)
}
function onCopyField(row: any) {
  const src = findDraft(row.name)
  if (!src) return
  const sub = settingsGroup.value as SubKey
  const taken = activeDraft.value.map((f) => f.name)
  const name = nextCopyFieldName(src.name, taken)
  settingsDrafts.value[sub] = [
    ...activeDraft.value,
    {
      ...src, name, label: `${src.label}副本`, width: 0, refSource: undefined,
      locked: false, lockReason: undefined, isDefault: false,
    },
  ]
}

/** 拖拽重排：按当前数组里的真实下标移动（分区只是视觉分段，底层是一条数组）。 */
function onFieldDrop(target: any) {
  const list = [...activeDraft.value]
  const from = list.findIndex((f) => f.name === dragKey.value)
  const to = list.findIndex((f) => f.name === target?.name)
  dragKey.value = ''
  if (from < 0 || to < 0 || from === to) return
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  settingsDrafts.value[settingsGroup.value as SubKey] = list
}

/** 跨卡片引用候选（内存态，零请求）：取另一张卡片两个子分类的启用字段并去重。 */
const refOptions = computed<DemoRefOption[]>(() => {
  // 引用候选只在「表单台账 ↔ 单据档案」之间互通（票据/台账没有可引用的主数据字段）
  const other: 'form' | 'doc' = activeCard.value === 'form' ? 'doc' : 'form'
  const seen = new Set<string>()
  const out: DemoRefOption[] = []
  for (const def of SUB_DEFS[other]) {
    for (const f of fieldsByState.value[`${other}:${def.key}`] || []) {
      if (!f.enabled) continue
      const key = `ref:${other}:${f.name}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ key, label: f.label, name: f.name, card: other, dataType: f.dataType })
    }
  }
  return out
})
const draftRefKeys = computed(() => activeDraft.value.filter((f) => f.refSource).map((f) => f.name))

function onRefSelect(o: DemoRefOption) {
  if (findDraft(o.key)) return
  const sub = settingsGroup.value as SubKey
  settingsDrafts.value[sub] = [
    ...activeDraft.value,
    {
      ...mkField(o.key, o.dataType, { isDefault: false }),
      label: o.label,
      group: 'ext',
      refSource: { card: o.card, field: o.name },
    },
  ]
}

/** 保存：两个子分类的字段 / 可见列 / 规则 / Prompt 一次性落库。 */
function onSettingsSaved() {
  const card = activeCard.value
  for (const def of subDefsOf(card)) {
    const key = `${card}:${def.key}` as StateKey
    const next = settingsDrafts.value[def.key] || []
    fieldsByState.value[key] = next
    visibleByState.value[key] = next.filter((f) => f.enabled && f.isDefault).map((f) => f.name)
    rulesByState.value[key] = { ...settingsRules.value[def.key] }
    promptByState.value[key] = settingsPrompts.value[def.key]
  }
}

// ---------------------------------------------------------------------------
// 编辑抽屉：表单列数自适应 + 附件网格 + iframe 源文件预览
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

const drawerFormFields = computed(() => curFields.value
  .filter((f) => f.enabled)
  .map((f) => ({
    name: f.name,
    label: f.label,
    dataType: f.dataType,
    required: !!f.required,
    group: f.group,
    refSource: f.refSource,
  })))

/** 表单按字段自身的 base/ext 分组拆成两段，各自带绿竖条标题。 */
const baseFormFields = computed(() => drawerFormFields.value.filter((f) => f.group !== 'ext'))
const extFormFields = computed(() => drawerFormFields.value.filter((f) => f.group === 'ext'))

/** 表单容器实测宽度 → 2 / 3 / 1 列（预览展开强制单列）。 */
const formWrapEl = ref<HTMLElement | null>(null)
const formWidth = ref(0)
let formRo: ResizeObserver | null = null
const formCols = computed<FormColumns>(() => formColumnsOf(formWidth.value, previewOpen.value))
const attachCols = computed(() => attachmentColumnsOf(formCols.value))

function bindFormRo() {
  formRo?.disconnect()
  const el = formWrapEl.value
  if (!el) return
  formWidth.value = el.clientWidth
  formRo = new ResizeObserver(() => { formWidth.value = formWrapEl.value?.clientWidth || 0 })
  formRo.observe(el)
}

watch(recordVisible, async (v) => {
  if (!v) { formRo?.disconnect(); formRo = null; formWidth.value = 0; return }
  await nextTick()
  bindFormRo()
})

// 分栏切换会重建插槽内容，元素引用变了必须重绑
watch(previewOpen, async () => {
  if (!recordVisible.value) return
  await nextTick()
  bindFormRo()
})

/**
 * 必填红 `*`（第 92 轮）。
 *
 * 生产 `StandardDetailForm` 的字段定义没有 required 语义（它是纯渲染器），
 * 而 §12 又不允许为了 Demo 去改共享表单，所以这里按当前配置**生成一段样式表**：
 * 只对 `data-sdf-field` 命中必填字段的 label 追加伪元素星号。
 * 配置一变（勾掉必填 / 改字段名 / 切卡片）样式表随之重建，抽屉立刻同步。
 */
const requiredCss = computed(() => {
  const names = drawerFormFields.value.filter((f) => f.required).map((f) => f.name)
  if (!names.length) return ''
  return names
    .map((n) => `.t-drawer--open [data-sdf-field="${n}"] .t-form__label::before{content:'*';color:var(--td-error-color);margin-right:2px}`)
    .join('\n')
})

const REQUIRED_STYLE_ID = 'demo-required-asterisk'
function applyRequiredCss() {
  if (typeof document === 'undefined') return
  let el = document.getElementById(REQUIRED_STYLE_ID) as HTMLStyleElement | null
  if (!requiredCss.value) { el?.remove(); return }
  if (!el) {
    el = document.createElement('style')
    el.id = REQUIRED_STYLE_ID
    document.head.appendChild(el)
  }
  el.textContent = requiredCss.value
}
watch(requiredCss, applyRequiredCss, { immediate: true })

/** 真实示例 PDF（随前端静态资源发布，零后端请求）。 */
const samplePdfUrl = `${import.meta.env.BASE_URL}demo-sample.pdf`
/** 单据档案：整本按宽度自适应（`#view=FitH`，最窄抽屉也不出现横向滚动条）。 */
const samplePdfSrc = pdfSrcOf(samplePdfUrl)
/** 票据分页：当前记录的来源页码（单页记录也是第 1 页）。 */
const currentPageNo = ref(1)
const receiptPdfSrc = computed(() => pdfSrcOf(samplePdfUrl, currentPageNo.value))
/** 编辑抽屉底部「源文件预览」的实际地址（单据档案整本 / 票据分页对应页）。 */
const sourceFileSrc = computed(() => (activeCard.value === 'receipt' ? receiptPdfSrc.value : samplePdfSrc))
const sourceFileName = computed(() => {
  const base = String(formModel.value['名称'] || '未命名源文件')
  return activeCard.value === 'receipt' ? `${base} · 第 ${currentPageNo.value} 页` : base
})

/** 单据档案的明细子表（数量 × 单价 → 主表金额）。 */
const detailLines = ref<DetailLine[]>([])

function hydrate(row?: DemoRow) {
  const next: Record<string, any> = {}
  for (const f of curFields.value.filter((x) => x.enabled)) {
    if (f.dataType === 'attachment') {
      const src = f.refSource ? [] : (Array.isArray(row?.[f.name]) ? row![f.name] : [])
      next[f.name] = src.map((a: any) => ({ ...a }))
    } else {
      next[f.name] = valueOf(row || ({} as DemoRow), f) ?? ''
    }
  }
  formModel.value = next
  detailLines.value = (row?.details || []).map((l) => ({ ...l }))
  currentPageNo.value = Number(row?.pageNo || 1)
}

/** 明细合计回填主表金额（无明细时保持主表原值，不把单金额单据清零）。 */
function onDetailTotal(total: number) {
  if (activeCard.value !== 'doc' || !recordVisible.value) return
  if (!detailLines.value.length) return
  formModel.value['金额'] = total
  if (formErrors.value['金额']) {
    const next = { ...formErrors.value }
    delete next['金额']
    formErrors.value = next
  }
}

function resetDrawerState() {
  formErrors.value = {}
  previewOpen.value = false
  previewIndex.value = 0
  sourceOpen.value = false
}

function openCreate() {
  editingId.value = ''
  hydrate()
  resetDrawerState()
  recordVisible.value = true
}

function openEdit(row: DemoRow) {
  editingId.value = row.id
  hydrate(row)
  resetDrawerState()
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
  const enabled = curFields.value.filter((f) => f.enabled)
  const errors = validateForm(
    enabled.map((f) => ({ name: f.name, dataType: f.dataType, required: !!f.required })),
    formModel.value,
  )
  formErrors.value = errors
  if (!isValid(errors)) { MessagePlugin.warning('请检查标红字段'); return }

  saving.value = true
  const editing = rows.value.find((r) => r.id === editingId.value)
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
  // 明细子表（单据档案）与分页锚点（票据分页）都是卡片私有结构，随行保存
  if (card === 'doc') payload.details = detailLines.value.map((l) => ({ ...l }))
  if (card === 'receipt') {
    payload.sub = editing?.sub || (subView.value === 'trip' ? 'trip' : 'vat')
    payload.pageNo = editing?.pageNo || 1
    payload.pageCount = editing?.pageCount || 1
    payload.pageLabel = editing?.pageLabel || ''
  }
  const idx = rows.value.findIndex((r) => r.id === payload.id)
  if (idx >= 0) rows.value.splice(idx, 1, payload)
  else rows.value.unshift(payload)
  saving.value = false
  recordVisible.value = false
  MessagePlugin.success('已保存')
}

// 表单字段值变化（StandardDetailForm 直接写 form 对象，这里只做生日联动）
watch(formModel, (m) => {
  if (!m) return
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
const printSubtitle = computed(() => `${cardLabel(activeCard.value)} · ${subLabelOf(subView.value)}`)
const printFootText = computed(() => (printRows.value.length ? `共 ${printRows.value.length} 条` : ''))

function openPrint() {
  const target = selectedKeys.value.length ? selectedRows.value : filteredRows.value
  if (!target.length) { MessagePlugin.warning('当前无数据可打印'); return }
  const fields = curFields.value.filter((f) => f.enabled && f.dataType !== 'attachment')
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

onBeforeUnmount(() => {
  document.getElementById(REQUIRED_STYLE_ID)?.remove()
  ro?.disconnect()
  ro = null
  formRo?.disconnect()
  formRo = null
})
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
/* 合计单元格与数据列同向右对齐（td 本身拿不到列 align，见 tableColumns 的 foot） */
.demo-page :deep(.demo-foot-num) { display: block; text-align: right; }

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

/* 票据分页标（P1 / P2）：中性胶囊，与状态彩字区分开 */
.demo-page-tag {
  display: inline-block;
  padding: 0 7px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 3px;
  background: var(--td-bg-color-container-hover);
  color: var(--td-text-color-secondary);
  font-size: 11px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
/* 历史台账操作列：⋮ 紧凑居中 */
.demo-page :deep(.row-more-btn) { vertical-align: middle; }

/* ---- 设置抽屉 ---- */
.demo-settings { display: flex; flex-direction: column; gap: 12px; }

/* 工具栏：胶囊在左，两个开关在同一行右侧 —— 不再单独堆一行 */
.demo-settings-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.demo-settings-switches {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
.demo-settings-switches .demo-settings-label + .t-switch { margin-right: 8px; }
.demo-settings-label { font-size: 13px; color: var(--td-text-color-secondary); }

/* 胶囊条：样式来自 StandardFieldConfigList 的全局块（.demo-groups .sfcf-group-tab），
   这里只补容器语义色变量，保证与生产同值。 */
.demo-groups {
  --sfcf-line: #ebeef5;
  --sfcf-card: #fff;
  --sfcf-brand: #00a870;
  --sfcf-bg: #f7f8fa;
  flex: 1 1 auto;
  min-width: 0;
}

/* 字段行的分区小标题：轻量、无描边，只做「基础字段 / 扩展字段」的视觉分段 */
.demo-settings :deep(.sfcf-origin--section) {
  padding: 2px 2px 0;
  background: transparent;
  border-left: 0;
  border-radius: 0;
  font-size: 12px;
  color: var(--td-text-color-secondary);

  .sfcf-origin-title { font-weight: 600; color: var(--td-text-color-primary); }
  .sfcf-origin-count { background: var(--td-bg-color-secondarycontainer); }
}

.demo-advanced { display: flex; flex-direction: column; gap: 8px; min-height: 320px; }

/* 变量工具条：与「设置 · 能耗 → 提取规则 → 高级」同构 */
.demo-slot-tags {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.demo-slot-tag {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--td-brand-color);
  border-radius: 3px;
  color: var(--td-brand-color);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  user-select: none;
  &:hover { background: var(--td-brand-color-1); }
}
.demo-slot-hint { font-size: 12px; color: var(--td-text-color-placeholder); }
.demo-example-btn { margin-left: auto; }
.demo-prompt-wrap { min-width: 0; }
.demo-prompt-area :deep(textarea),
.demo-prompt-area textarea {
  font-family: Consolas, Monaco, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.7;
}
.demo-advanced-actions { display: flex; justify-content: flex-end; gap: 8px; }
.demo-advanced-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--td-text-color-primary);
}
.demo-advanced-scope {
  padding: 0 6px;
  height: 20px;
  line-height: 20px;
  border-radius: 4px;
  background: var(--td-brand-color-1);
  color: var(--td-brand-color-7);
  font-size: 11px;
  font-weight: 400;
}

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
  padding-top: 10px;
  border-top: 1px dashed var(--td-component-stroke);
}

/* ---- 编辑抽屉 ---- */
.demo-form-wrap { display: flex; flex-direction: column; gap: 14px; min-height: 0; }

/* 3 列：仅本页覆盖，不改生产 StandardDetailForm */
.demo-form-wrap[data-cols='3'] :deep(.sdf-grid) {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  column-gap: 16px;
}
.demo-form-wrap[data-cols='1'] :deep(.sdf-grid) { column-gap: 0; }

/*
 * 附件网格：列数与表单列数联动，且**与上方输入框逐像素对齐**（第 92 轮）。
 *
 * 表单每列的结构是 `[Label 84px][gap 8px][控件]`，列间距 G = 20（2 列）/ 16（3 列）。
 * 附件区整体是一个跨列的 form-item，控件起点正好等于第 1 列控件的左缘；
 * 因此相邻附件卡的左缘间距必须是 `控件宽 + G + Label + gap`，即
 * `column-gap = G + L + g`（2 列 112 / 3 列 108）。
 * 这样每张卡的宽高与同一列的输入框完全相等，左右边缘严丝合缝。
 */
.demo-attach {
  display: grid;
  gap: 8px;
  width: 100%;
  /* 最多显示约 4 行（4×34 + 3×8 = 160），超出内部滚动，避免几十个附件把抽屉撑爆 */
  max-height: 164px;
  overflow-y: auto;
  scrollbar-width: thin;
  padding-right: 2px;
}
.demo-attach.is-cols-1 { grid-template-columns: minmax(0, 1fr); column-gap: 0; }
.demo-attach.is-cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 112px; }
.demo-attach.is-cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 108px; }
.demo-attach::-webkit-scrollbar { width: 6px; }
.demo-attach::-webkit-scrollbar-thumb {
  background: var(--td-component-border);
  border-radius: 3px;
}

.demo-attach-card {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  height: 34px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-container);
}
.demo-attach-icon { flex: 0 0 auto; color: var(--td-text-color-secondary); }
.demo-attach-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
}
.demo-attach-ops { display: flex; align-items: center; gap: 0; flex: 0 0 auto; }
.demo-icon-btn { color: var(--td-text-color-secondary); }
.demo-attach-empty { font-size: 12px; color: var(--td-text-color-placeholder); grid-column: 1 / -1; }

.demo-source { border-top: 1px dashed var(--td-component-stroke); padding-top: 10px; }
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

/* ---- 源文件预览：对齐原项目知识库文档详情抽屉的框架结构 ---- */
.demo-src-frame {
  margin-top: 10px;
  border: 1px solid var(--td-component-stroke);
  border-radius: 8px;
  overflow: hidden;
  background: var(--td-bg-color-secondarycontainer);
}
.demo-src-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 8px 6px 12px;
  background: var(--td-bg-color-container);
  border-bottom: 1px solid var(--td-component-stroke);
}
.demo-src-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--td-text-color-primary);
}
/**
 * 源文件预览舞台（第 93 轮）：
 *  · 不再自造缩放 —— 交互全部交给浏览器原生 PDF 工具栏，这里只给一个固定高度的框；
 *  · `overflow: hidden` 是关键：iframe 已经按 `#view=FitH` 适应宽度，
 *    再套一层 auto 会被 iframe 的 1px 边框/滚动条撑出底部横向滚动条（真机踩过）。
 */
.demo-src-stage {
  height: 460px;
  padding: 0;
  overflow: hidden;
  background: var(--td-bg-color-secondarycontainer);
}
.demo-src-iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: #fff;
}

/* 高级模板缺失必需变量时的轻量提醒（13px，品牌红，不抢正文） */
.demo-prompt-warn {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--td-error-color-1, #fff0ed);
  color: var(--td-error-color-6, #d54941);
  font-size: 12px;
  line-height: 18px;
}

/* ---- 附件预览（左栏） ---- */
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
