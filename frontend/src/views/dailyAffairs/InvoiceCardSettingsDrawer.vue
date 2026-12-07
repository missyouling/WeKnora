<!--
  发票卡片设置抽屉（第 98 轮）。

  设计契约（与产品定版逐条对应）：
    ① 一卡一设：标题 = `{当前卡片名}设置`，内容只服务这一张卡片；
    ② 一胶囊一标签：抽屉内的胶囊分组 = 该卡片下的分类行（`fleet_categories.group_id`），
       与页面工具栏上方的方块标签 1:1 对应，顺序同源（后端 sort_order）；
    ③ 打开即定位：调用方传 `activeCategory`（当前所在子标签），抽屉自动聚焦该胶囊；
    ④ 视觉复用 Demo「表单台账设置」：浅灰圆角容器 + 白色圆角卡片行无横线 +
       同排左侧胶囊 & 右侧「提取规则 / 高级模式」开关（每次打开默认关闭）+
       「高级」含 {{fields_schema}} / {{document_text}} 双变量模板 +
       底部跨分类引用搜索 + 底部唯一「取消 / 保存」；
    ⑤ 不渲染「必填」列（StandardFieldConfigList 已整体移除该列）。

  为什么新建组件而不是继续用 FleetCertPanel：
    FleetCertPanel 的胶囊维度是 `subs.group`（一个分类内部的业务分组），
    而本轮的胶囊维度是**分类本身**（一张卡片下的多个分类）。两者语义不同，
    强行复用会把「分组」与「分类」两个概念混在一处，六同步必然漂移。
    字段行渲染仍 100% 复用 `StandardFieldConfigList`，视觉与交互与其它模块同源。
-->
<template>
  <StandardSettingDrawer v-model:visible="drawerVisible" :title="`${cardLabel}设置`"
    :storage-key="storageKey" :show-extract-rule="true" :content-ref="contentRef" @saved="noop">
    <template #content>
      <div class="ics" data-invoice-card-settings :data-ics-card="cardLabel">
        <!-- 工具栏：左侧胶囊分组（含末尾 + 新增），右侧两个开关 -->
        <div class="ics-toolbar">
          <div class="ics-groups demo-groups" data-ics-groups>
            <template v-for="g in groups" :key="g.id">
              <span v-if="renamingId === g.id" class="ics-rename-wrap">
                <t-input v-model="renameValue" size="small" class="ics-rename-input"
                  :data-ics-rename-input="g.name" @enter="confirmRename(g)" @blur="confirmRename(g)" />
              </span>
              <button v-else type="button" class="sfcf-group-tab"
                :class="{ active: g.name === activeGroup }" :data-ics-group="g.name"
                :title="`${g.name} · 双击重命名`"
                @click="pickGroup(g.name)" @dblclick.stop="startRename(g)">
                {{ g.name }}
                <span class="sfcf-group-count">{{ g.fieldCount }}</span>
                <span v-if="canDeleteGroup(g)" class="ics-group-del" title="删除分组" @click.stop="askDeleteGroup(g)">
                  <t-icon name="close" size="11px" />
                </span>
              </button>
            </template>
            <!-- 新增胶囊分组：末尾轻量 + -->
            <button type="button" class="sfcf-group-tab ics-group-add" data-ics-add-group
              title="新增分组" @click="startAddGroup">
              <t-icon name="add" size="13px" />
            </button>
            <span v-if="addingGroup" class="ics-rename-wrap">
              <t-input v-model="newGroupName" size="small" class="ics-rename-input" data-ics-new-group
                placeholder="分组名称" @enter="confirmAddGroup" @blur="confirmAddGroup" />
            </span>
          </div>
          <div class="ics-switches">
            <span class="ics-switch-label">提取规则</span>
            <t-switch v-model="extractMode" size="small" data-ics-extract-toggle />
            <span class="ics-switch-label">高级模式</span>
            <t-switch v-model="advancedMode" size="small" data-ics-advanced-toggle />
          </div>
        </div>

        <!-- 字段列表：生产组件，无「必填」列 -->
        <StandardFieldConfigList v-if="!advancedMode" :fields="fieldRows" :groups="[]"
          :show-extract-rule="extractMode" :rules="draftRules" :data-type-options="dataTypeOptions"
          :dragging-key="dragName" :del-name="delName"
          @label-change="onLabelChange" @type-change="onTypeChange" @width-change="onWidthChange"
          @default-change="onDefaultChange" @enabled-change="onEnabledChange"
          @rule-change="onRuleChange" @menu="onFieldMenu" @remove="onFieldRemove"
          @del-visible="delName = $event"
          @drag-start="dragName = $event?.name || ''" @drag-end="dragName = ''" @drop="onFieldDrop">
          <template #name="{ row }">
            <div v-if="row.fd?.source" class="ics-ref-row" :data-ics-ref-row="row.name">
              <span class="ics-ref-badge">{{ row.fd.source.category }}</span>
              <t-input :model-value="row.label" size="small" placeholder="显示名称"
                @update:model-value="(v: string) => onLabelChange(row, v)" />
            </div>
            <t-input v-else :model-value="row.label" size="small" placeholder="字段名"
              :disabled="row.locked" @update:model-value="(v: string) => onLabelChange(row, v)" />
          </template>
        </StandardFieldConfigList>

        <!-- 高级 Prompt 模板：与「设置 · 能耗 → 提取规则 → 高级」同构 -->
        <div v-else class="ics-advanced" data-ics-advanced>
          <div class="ics-advanced-title">
            高级 Prompt 模板
            <span class="ics-advanced-scope">{{ activeGroup || '未选择分组' }}</span>
          </div>
          <div class="ics-slots">
            <span v-for="slot in PROMPT_SLOTS" :key="slot" class="ics-slot" role="button" tabindex="0"
              :data-ics-slot="slot" @click="insertSlot(slot)" @keydown.enter="insertSlot(slot)">{{ slot }}</span>
            <span class="ics-slot-hint">点击插入变量</span>
            <t-button variant="text" size="small" data-ics-prompt-reset @click="resetPrompt">恢复默认模板</t-button>
          </div>
          <div ref="promptWrapEl" class="ics-prompt-wrap">
            <t-textarea v-model="promptModel" class="ics-prompt" :autosize="{ minRows: 8, maxRows: 20 }"
              :placeholder="PROMPT_PLACEHOLDER" data-ics-prompt />
          </div>
          <div v-if="promptMissing.length" class="ics-prompt-warn" data-ics-prompt-warn>
            <t-icon name="error-circle-filled" size="14px" />
            模板缺少必需变量 {{ promptMissing.join(' / ') }}，保存后该部分内容不会注入提示词
          </div>
        </div>

        <!-- 跨分类引用搜索：模块内任意其它分类的字段均可引用 -->
        <div v-if="!advancedMode" class="ics-ref-search" data-ics-ref>
          <SourceFieldPicker :exclude="refExclude" :source-scope="'invoice'" :categories="refCategories"
            placeholder="搜索并引用模块内其它分类的字段" @select="onRefSelect" />
        </div>
      </div>
    </template>
  </StandardSettingDrawer>

  <!-- 删除分组二次确认（全站唯一 CompactConfirm） -->
  <CompactConfirm manual :visible="deleteGroupVisible" placement="top"
    :content="`确定删除分组「${deleteTarget?.name || ''}」？该分组下的字段配置将一并清除。`"
    @confirm="doDeleteGroup" @cancel="deleteGroupVisible = false"
    @update:visible="(v: boolean) => { if (!v) deleteGroupVisible = false }">
    <span class="ics-confirm-anchor" />
  </CompactConfirm>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import StandardFieldConfigList, { type StandardFieldRow } from '@/components/business/StandardFieldConfigList.vue'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import SourceFieldPicker from './SourceFieldPicker.vue'
import {
  listFleetCategories, updateFleetCategory, createFleetCategory, deleteFleetCategory,
  getExtractConfig, saveExtractConfig, type ExtractFieldConfig,
} from '@/api/fleet'
import {
  fromSubsPayload, toSubsPayload, copyFieldUniqueName,
  type EditableField,
} from './fleetCategorySubs'
import { buildExtractPrompt, missingPromptSlots, PROMPT_SLOTS } from './demo/demoSettings'
import type { InvoiceCard } from './invoiceCards'

const props = withDefaults(defineProps<{
  visible: boolean
  kbId?: string
  /** 当前卡片（含 id / 名称 / 胶囊列表）。 */
  card?: InvoiceCard | null
  /** 打开时自动聚焦的分类（页面当前子标签）。 */
  activeCategory?: string
  /** 历史记录卡走 scope=invoice-history，单一分类，无胶囊分组。 */
  historyScope?: boolean
}>(), {
  kbId: '',
  card: null,
  activeCategory: '',
  historyScope: false,
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'saved'): void
  (e: 'cards-changed'): void
  /** 列宽实时预览：把当前草稿的宽度映射交给页面即时应用。 */
  (e: 'width-preview', payload: { category: string; widths: Record<string, number> }): void
}>()

const drawerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})
const storageKey = computed(() => props.historyScope
  ? 'weknora-invoice-history-settings-width'
  : 'weknora-invoice-card-settings-width')
const cardLabel = computed(() => String(props.card?.label || '发票'))
const scope = computed(() => (props.historyScope ? 'invoice-history' : 'invoice'))

const dataTypeOptions = [
  { label: '单行文本', value: 'text' }, { label: '多行文本', value: 'textarea' },
  { label: '数字', value: 'number' }, { label: '金额', value: 'amount' },
  { label: '日期', value: 'date' }, { label: '数组', value: 'array' },
  { label: '明细', value: 'items' },
]

interface GroupDef {
  id: string
  name: string
  fieldCount: number
  recordCount: number
}

const groups = ref<GroupDef[]>([])
const activeGroup = ref('')
const allCats = ref<any[]>([])
/** 每个分类的字段草稿（按分类名索引）。 */
const drafts = ref<Record<string, EditableField[]>>({})
/** 每个分类的提取规则草稿。 */
const rules = ref<Record<string, Record<string, string>>>({})
const prompts = ref<Record<string, string>>({})
const advancedFlags = ref<Record<string, boolean>>({})
const loadedKeys = ref<Record<string, boolean>>({})
/** 打开时各分组 subs 的 JSON 快照（保存时用于判断「这一组是否真的改过」）。 */
const baseline = ref<Record<string, string>>({})
/** 提取规则/高级模板的快照：没改过就不重复 POST（否则一次保存刷 4~6 个配置版本）。 */
const ruleBaseline = ref<Record<string, string>>({})
const extractMode = ref(false)
const advancedMode = ref(false)
const dragName = ref('')
const delName = ref('')
const addingGroup = ref(false)
const newGroupName = ref('')
const renamingId = ref('')
const renameValue = ref('')
const deleteGroupVisible = ref(false)
const deleteTarget = ref<GroupDef | null>(null)
const promptWrapEl = ref<HTMLElement | null>(null)

const PROMPT_PLACEHOLDER = '你是一个单据信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON，未找到的字段输出 null，不臆造内容。'

const activeDraft = computed<EditableField[]>(() => drafts.value[activeGroup.value] || [])
const draftRules = computed<Record<string, string>>(() => rules.value[activeGroup.value] || {})
const promptModel = computed<string>({
  get: () => prompts.value[activeGroup.value] || '',
  set: (v: string) => { prompts.value[activeGroup.value] = v },
})
const promptMissing = computed(() => missingPromptSlots(promptModel.value))

/** 引用候选：模块内其它分类（排除当前分类自身）。 */
const refCategories = computed(() => {
  const names = allCats.value
    .filter((c: any) => c.enabled !== false)
    .map((c: any) => String(c.name || ''))
    .filter((n) => n && n !== activeGroup.value)
  return names
})
const refExclude = computed(() => activeDraft.value
  .filter((f) => f.source)
  .map((f) => `${f.source?.category}__${f.source?.field}`))

// ---------------------------------------------------------------------------
// 加载：分类 → 草稿 → 提取规则
// ---------------------------------------------------------------------------
async function loadAll() {
  try {
    const res: any = await listFleetCategories({ scope: scope.value })
    const list: any[] = Array.isArray(res?.data) ? res.data : []
    allCats.value = list.filter((c) => c && c.enabled !== false && !c.deleted_at)
  } catch {
    allCats.value = []
  }
  // 胶囊分组 = 本卡片下的分类（历史记录卡只有单一分类）
  //
  // 顺序与去重都以 `props.card.tabs` 为准（后端 invoice-cards 已按 sort_order 排好并去重），
  // 而不是直接按 group_id 过滤分类列表 —— 同一张卡片下可能存在多条同名分类行
  // （历史版本保存时新建而非更新），按 group_id 直接过滤会渲染出多个同名胶囊，
  // 且它们的草稿互相覆盖。
  const cardId = String(props.card?.id || '')
  const tabNames = props.card?.tabs || []
  const mine: any[] = []
  if (props.historyScope) {
    if (allCats.value.length) mine.push(allCats.value[0])
  } else {
    for (const n of tabNames) {
      const hit = allCats.value.find((c) => String(c.group_id || '') === cardId && String(c.name || '') === n)
      if (hit) mine.push(hit)
    }
    // tabs 尚未到达（首屏兜底卡）时退回按 group_id 过滤
    if (!mine.length && cardId) {
      const seen = new Set<string>()
      for (const c of allCats.value) {
        const n = String(c.name || '')
        if (String(c.group_id || '') !== cardId || !n || seen.has(n)) continue
        seen.add(n)
        mine.push(c)
      }
    }
  }
  groups.value = mine.map((c) => ({
    id: String(c.id || c.name),
    name: String(c.name || ''),
    fieldCount: Array.isArray(c.subs) ? c.subs.filter((s: any) => s?.enabled !== false).length : 0,
    recordCount: Number(props.card?.recordCounts?.[String(c.name || '')] || 0),
  }))
  // 草稿：每个分类一份独立副本（取消即整体丢弃）
  const nextDrafts: Record<string, EditableField[]> = {}
  for (const c of mine) {
    nextDrafts[String(c.name)] = fromSubsPayload(c.subs)
  }
  drafts.value = nextDrafts
  // 打开时的基线快照：保存时只提交**真正改过**的分组，
  // 否则每次保存都会把全卡 4~5 个分类各写一次（真机上一次保存 6 个 PUT）。
  baseline.value = Object.fromEntries(
    Object.entries(nextDrafts).map(([k, v]) => [k, JSON.stringify(toSubsPayload(v))]),
  )
  rules.value = {}
  prompts.value = {}
  advancedFlags.value = {}
  loadedKeys.value = {}
  // 打开时自动聚焦当前子标签
  const want = String(props.activeCategory || '').trim()
  activeGroup.value = groups.value.some((g) => g.name === want)
    ? want
    : (groups.value[0]?.name || '')
  if (activeGroup.value) void loadRules(activeGroup.value)
}

/** 拉取某分类的提取规则（规则/高级模板只在打开该胶囊时请求一次）。 */
async function loadRules(category: string) {
  const key = `${scope.value}|${category}`
  if (loadedKeys.value[key]) return
  loadedKeys.value[key] = true
  const kb = String(props.kbId || '').trim()
  if (!kb || !category) return
  try {
    const res: any = await getExtractConfig(kb, scope.value, category)
    const data = res?.data || res || {}
    const map: Record<string, string> = {}
    for (const f of (Array.isArray(data.fields) ? data.fields : [])) {
      if (f?.name) map[String(f.name)] = String(f.regex || '')
    }
    rules.value = { ...rules.value, [category]: map }
    advancedFlags.value = { ...advancedFlags.value, [category]: !!data.advanced_enabled }
    prompts.value = { ...prompts.value, [category]: String(data.prompt_template || '') }
    ruleBaseline.value = { ...ruleBaseline.value, [category]: ruleSnapOf(category) }
  } catch {
    rules.value = { ...rules.value, [category]: {} }
    prompts.value = { ...prompts.value, [category]: '' }
    ruleBaseline.value = { ...ruleBaseline.value, [category]: ruleSnapOf(category) }
  }
}

/** 规则草稿的指纹（正则 + 高级开关 + 模板），用于判断是否需要重新 POST。 */
function ruleSnapOf(category: string): string {
  const map = rules.value[category] || {}
  const keys = Object.keys(map).sort()
  return JSON.stringify({
    r: keys.map((k) => [k, map[k]]),
    a: !!advancedFlags.value[category],
    p: prompts.value[category] || '',
  })
}

watch(() => props.visible, (v) => {
  if (!v) return
  extractMode.value = false
  advancedMode.value = false
  addingGroup.value = false
  renamingId.value = ''
  deleteGroupVisible.value = false
  void loadAll()
}, { immediate: true })

function pickGroup(name: string) {
  if (name === activeGroup.value) return
  activeGroup.value = name
  advancedMode.value = false
  void loadRules(name)
}

// ---------------------------------------------------------------------------
// 胶囊分组：新增 / 重命名 / 删除
// ---------------------------------------------------------------------------
function startAddGroup() {
  addingGroup.value = true
  newGroupName.value = ''
}
async function confirmAddGroup() {
  const name = newGroupName.value.trim()
  addingGroup.value = false
  newGroupName.value = ''
  if (!name) return
  if (groups.value.some((g) => g.name === name)) {
    MessagePlugin.warning('分组名称已存在')
    return
  }
  try {
    // 后端在 scope=invoice 下自动补齐标准字段与系统字段，新分组立即可用
    const res: any = await createFleetCategory({
      scope: scope.value, group_id: String(props.card?.id || ''), name, enabled: true,
    })
    const created = res?.data || res
    groups.value = [...groups.value, {
      id: String(created?.id || name), name,
      fieldCount: Array.isArray(created?.subs) ? created.subs.length : 0, recordCount: 0,
    }]
    drafts.value = { ...drafts.value, [name]: fromSubsPayload(created?.subs) }
    activeGroup.value = name
    MessagePlugin.success('分组已创建')
    emit('cards-changed')
  } catch (e: any) {
    MessagePlugin.error(e?.message || '创建分组失败')
  }
}
function startRename(g: GroupDef) {
  renamingId.value = g.id
  renameValue.value = g.name
}
async function confirmRename(g: GroupDef) {
  const name = renameValue.value.trim()
  renamingId.value = ''
  if (!name || name === g.name) return
  if (groups.value.some((x) => x.name === name)) {
    MessagePlugin.warning('分组名称已存在')
    return
  }
  try {
    // 改名必须同时提交 subs：后端把 name 与 subs 视为同一次保存的完整状态
    const subs = toSubsPayload(drafts.value[g.name] || [])
    await updateFleetCategory(g.id, { name, subs, enabled: true })
    // 本地迁移草稿键
    drafts.value = { ...drafts.value, [name]: drafts.value[g.name] || [] }
    delete drafts.value[g.name]
    rules.value = { ...rules.value, [name]: rules.value[g.name] || {} }
    groups.value = groups.value.map((x) => (x.id === g.id ? { ...x, name } : x))
    if (activeGroup.value === g.name) activeGroup.value = name
    MessagePlugin.success('分组已重命名')
    emit('cards-changed')
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重命名失败')
  }
}
/** 只允许删除「非最后一个」且「无记录」的分组。 */
function canDeleteGroup(g: GroupDef): boolean {
  return groups.value.length > 1 && Number(g.recordCount || 0) === 0
}
function askDeleteGroup(g: GroupDef) {
  if (Number(g.recordCount || 0) > 0) {
    MessagePlugin.warning(`分组「${g.name}」下存在记录，无法删除`)
    return
  }
  if (groups.value.length <= 1) {
    MessagePlugin.warning('至少保留一个分组')
    return
  }
  deleteTarget.value = g
  deleteGroupVisible.value = true
}
async function doDeleteGroup() {
  const g = deleteTarget.value
  deleteGroupVisible.value = false
  deleteTarget.value = null
  if (!g) return
  try {
    await deleteFleetCategory(g.id)
    groups.value = groups.value.filter((x) => x.id !== g.id)
    if (activeGroup.value === g.name) activeGroup.value = groups.value[0]?.name || ''
    MessagePlugin.success('分组已删除')
    emit('cards-changed')
  } catch (e: any) {
    MessagePlugin.error(e?.message || '删除失败')
  }
}

// ---------------------------------------------------------------------------
// 字段编辑
// ---------------------------------------------------------------------------
function findField(name: string) {
  return activeDraft.value.find((f) => f.name === name)
}
function onLabelChange(row: any, v: string) {
  const f = findField(row.name)
  if (f && !row.locked) f.label = v
}
function onTypeChange(row: any, v: string) {
  const f = findField(row.name)
  if (f && !row.locked) f.dataType = v
}
function onWidthChange(row: any, v: number) {
  const f = findField(row.name)
  if (!f) return
  f.width = Number(v) || 0
  // 列宽实时预览：把当前分类的宽度映射交给页面立即生效
  emit('width-preview', {
    category: activeGroup.value,
    widths: Object.fromEntries(activeDraft.value.map((x) => [x.name, Number(x.width) || 0])),
  })
}
function onDefaultChange(row: any, v: boolean) {
  const f = findField(row.name)
  if (f) f.isDefault = v
}
function onEnabledChange(row: any, v: boolean) {
  const f = findField(row.name)
  if (f && !row.locked) f.enabled = v
}
function onRuleChange(row: any, v: string) {
  const cat = activeGroup.value
  rules.value = { ...rules.value, [cat]: { ...(rules.value[cat] || {}), [row.name]: v } }
}
function onFieldMenu(row: any, value: string) {
  const f = findField(row.name)
  if (!f) return
  if (value === 'copy') {
    const taken = activeDraft.value.flatMap((x) => [x.name, x.label || ''])
    const nm = copyFieldUniqueName(String(f.label || f.name), taken)
    const at = activeDraft.value.findIndex((x) => x.name === f.name)
    const draft: EditableField = {
      name: nm, enabled: !!f.enabled, isDefault: !!f.isDefault,
      dataType: f.dataType || 'text', width: Number(f.width) || 0,
      subFields: Array.isArray(f.subFields) ? f.subFields.map((s) => ({ ...s })) : undefined,
    }
    const list = [...activeDraft.value]
    list.splice(at >= 0 ? at + 1 : list.length, 0, draft)
    drafts.value = { ...drafts.value, [activeGroup.value]: list }
    MessagePlugin.success('已复制字段，可直接改名')
    return
  }
  if (value === 'set-builtin' || value === 'unset-builtin') {
    f.builtin = value === 'set-builtin'
    MessagePlugin.success(f.builtin ? '已设为内置字段，保存后生效' : '已取消内置，保存后生效')
    return
  }
  if (value === 'delete') {
    if (row.locked || f.builtin) {
      MessagePlugin.warning('内置字段不可删除，可先取消内置')
      return
    }
    delName.value = row.name
  }
}
function onFieldRemove(row: any) {
  delName.value = ''
  const f = findField(row.name)
  if (!f || f.builtin) return
  drafts.value = {
    ...drafts.value,
    [activeGroup.value]: activeDraft.value.filter((x) => x.name !== row.name),
  }
}
function onFieldDrop(target: any) {
  const list = [...activeDraft.value]
  const from = list.findIndex((f) => f.name === dragName.value)
  const to = list.findIndex((f) => f.name === target?.name)
  dragName.value = ''
  if (from < 0 || to < 0 || from === to) return
  const [item] = list.splice(from, 1)
  list.splice(to, 0, item)
  drafts.value = { ...drafts.value, [activeGroup.value]: list }
}
function onRefSelect(o: any) {
  const cat = activeGroup.value
  const taken = activeDraft.value.map((f) => f.name)
  const name = copyFieldUniqueName(String(o.name || o.field || '字段'), taken)
  const draft: EditableField = {
    name, label: String(o.name || o.field || ''), enabled: true, isDefault: false,
    dataType: String(o.dataType || 'text'), width: 0,
    source: { category: String(o.category || ''), field: String(o.field || ''), mode: 'field' },
  }
  drafts.value = { ...drafts.value, [cat]: [...activeDraft.value, draft] }
  MessagePlugin.success('已引用字段，可改别名')
}

/** 字段行模型（与生产字段列表同构，无必填列）。 */
const fieldRows = computed<StandardFieldRow[]>(() => activeDraft.value.map((f, i) => ({
  key: `f-${f.name}-${i}`,
  kind: 'field' as const,
  fd: f,
  name: f.name,
  label: String(f.label || f.name),
  dataType: String(f.dataType || 'text'),
  width: Number(f.width) || 0,
  isDefault: !!f.isDefault,
  enabled: !!f.enabled,
  locked: !!f.builtin,
  builtinToggle: !!f.builtin,
  deletable: !f.builtin,
  itemsToggle: f.dataType === 'items',
  menuOptions: undefined,
})))

// ---------------------------------------------------------------------------
// 高级 Prompt
// ---------------------------------------------------------------------------
function insertSlot(slot: string) {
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
function resetPrompt() {
  const tpl = buildExtractPrompt({
    scopeLabel: activeGroup.value,
    // PromptField 要求 label 非空：草稿里 label 可能缺省，这里补成字段名
    fields: activeDraft.value.map((f) => ({
      name: f.name,
      label: String(f.label || f.name),
      dataType: f.dataType,
      enabled: !!f.enabled,
    })),
    rules: draftRules.value,
  })
  if (!tpl) {
    MessagePlugin.warning('当前分组没有启用字段，无法生成默认模板')
    return
  }
  promptModel.value = tpl
  MessagePlugin.success('已恢复默认模板')
}

// ---------------------------------------------------------------------------
// 保存 / 取消
// ---------------------------------------------------------------------------
const saving = ref(false)
async function saveAll(): Promise<boolean> {
  if (saving.value) return false
  saving.value = true
  try {
    for (const g of groups.value) {
      const fields = drafts.value[g.name]
      if (!fields) continue
      const subs = toSubsPayload(fields)
      // 只提交真正改过的分组：一次打开改一个字段就只写一个分类，
      // 避免「保存一次 = 全卡 N 个 PUT」（真机实测 6 个请求）。
      const snap = JSON.stringify(subs)
      const changed = baseline.value[g.name] !== snap
      if (changed) {
        await updateFleetCategory(g.id, { name: g.name, subs, enabled: true })
        baseline.value = { ...baseline.value, [g.name]: snap }
      }
      // 提取规则随字段一并落库（只写用户真正打开过、且确实配置了规则的分组）
      if (loadedKeys.value[`${scope.value}|${g.name}`]) {
        const snapRule = ruleSnapOf(g.name)
        if (snapRule !== ruleBaseline.value[g.name]) {
          await saveExtractConfig(String(props.kbId || ''), {
            scope: scope.value,
            cert_type: g.name,
            fields: buildRuleFields(g.name, fields),
            advanced_enabled: !!advancedFlags.value[g.name] || advancedMode.value,
            prompt_template: prompts.value[g.name] || '',
          })
          ruleBaseline.value = { ...ruleBaseline.value, [g.name]: snapRule }
        }
      }
    }
    MessagePlugin.success('设置已保存')
    emit('saved')
    emit('cards-changed')
    return true
  } catch (e: any) {
    MessagePlugin.error(e?.message || '保存失败')
    return false
  } finally {
    saving.value = false
  }
}
/** 由草稿生成提取规则字段（名称/顺序/类型取 subs，正则取草稿）。 */
function buildRuleFields(category: string, fields: EditableField[]): ExtractFieldConfig[] {
  const map = rules.value[category] || {}
  return fields
    .filter((f) => f.enabled)
    .map((f) => ({
      name: f.name,
      label: String(f.label || f.name),
      enabled: true,
      regex: String(map[f.name] || ''),
    } as ExtractFieldConfig))
}

/** 抽屉底栏「保存」由 StandardSettingDrawer 的 contentRef 委托调用（见 saveAll）。 */
function noop() { /* 内容区不需要 @saved */ }

/**
 * 交给 StandardSettingDrawer 的保存委托句柄。
 *
 * 抽屉底栏的「保存」按钮在 StandardSettingDrawer 内部，插槽内容无法直接接管它的
 * click；通过 `content-ref` 传入本组件暴露的方法后，底栏保存会先 `await saveAll()`
 * 再关抽屉 —— 这样「唯一保存按钮」与「统一落库」两个要求同时成立。
 */
const contentRef = { saveAll }

defineExpose({ saveAll, activeGroup })
</script>

<style lang="less" scoped>
.ics {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 2px 12px;
}
.ics-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  /* 第 98 轮：必须同排 —— 胶囊多时只允许左侧横向滚动，绝不换行把开关挤到第二行 */
  flex-wrap: nowrap;
}
.ics-groups {
  flex: 1 1 auto;
  min-width: 0;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}
.ics-groups::-webkit-scrollbar { display: none; }
.ics-groups .sfcf-group-tab { flex: 0 0 auto; }
.ics-group-add { padding: 0 8px; color: var(--td-text-color-secondary); }
.ics-group-del {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  margin-left: 2px;
  border-radius: 50%;
  color: currentColor;
  opacity: 0.55;
  &:hover { opacity: 1; background: rgba(0, 0, 0, 0.08); }
}
.ics-switches {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.ics-switch-label { font-size: 13px; color: var(--td-text-color-secondary); }
.ics-switch-label + :deep(.t-switch) { margin-right: 8px; }
.ics-rename-wrap { display: inline-flex; }
.ics-rename-input { width: 120px; }
.ics-ref-row { display: flex; align-items: center; gap: 6px; }
.ics-ref-badge {
  flex: none;
  padding: 0 6px;
  height: 20px;
  line-height: 20px;
  border-radius: 4px;
  background: var(--td-brand-color-1, #e8f8f0);
  color: var(--td-brand-color-7, #046a37);
  font-size: 11px;
}
.ics-advanced { display: flex; flex-direction: column; gap: 10px; }
.ics-advanced-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--td-text-color-primary);
}
.ics-advanced-scope { font-weight: 400; color: var(--td-text-color-secondary); }
.ics-slots { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ics-slot {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 11px;
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-secondary);
  font-size: 12px;
  cursor: pointer;
  font-family: var(--td-font-family-mono, monospace);
  &:hover { color: var(--td-brand-color); }
}
.ics-slot-hint { font-size: 12px; color: var(--td-text-color-placeholder); }
.ics-prompt-wrap { width: 100%; }
.ics-prompt { width: 100%; }
.ics-prompt-warn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--td-warning-color-1);
  color: var(--td-warning-color);
  font-size: 12px;
}
.ics-ref-search { margin-top: 2px; }
.ics-confirm-anchor { display: block; width: 0; height: 0; }
</style>
