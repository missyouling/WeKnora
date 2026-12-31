<!--
  发票转移归属分类弹窗（第 115 轮任务 6；第 115.6 轮与浮动栏按钮文案统一为「分组」）。

  为什么独立成组件（§0.3 + §4.3）：
    InvoiceManagement.vue 已 3965 行，把二级分组下拉、字段差异提示、异销售方警示
    全塞进页面会让主文件继续膨胀。这里封装成独立弹窗，页面只留「打开 + 传参 + 收结果」。

  交互契约（与需求逐条对应）：
    ① 目标分类用 **二级分组下拉**：第一级 = 卡片（能耗发票 / 通行费发票 / 其它票据），
       第二级 = 该卡片下的分类胶囊。避免 9+ 个分类平铺成一长串。
    ② 单条转移 == 编辑抽屉改归属保存：只改这一份文件的四键。
    ③ 多条转移 / 同销售方全迁（M > 1）：前后端双重校验字段数量 + 类型一致性，
       不一致时**禁用确定**并给出差异明细。
    ④ 存在不同销售方时给出防误转警示（同销售方全迁只动一个销售方，别误伤其它）。
    ⑤ 完成后由页面强制刷新分类字典与列表（避免「左侧标签变了、下拉还是旧值」）。

  视觉：完全复用 TDesign 令牌与既有 `t-dialog` 形态，不引入新色值/图标/动效/阴影。
-->
<template>
  <t-dialog v-model:visible="visible" :header="dialogHeader" :width="560" :confirm-btn="confirmBtn"
    :cancel-btn="{ content: '取消', variant: 'outline' }" :close-on-overlay-click="false"
    :destroy-on-close="true" data-invoice-transfer-dialog @confirm="submit" @cancel="close">
    <div class="ivt">
      <!-- 来源摘要：条数 + 是否跨文件 -->
      <div class="ivt-summary" data-ivt-summary>
        <span class="ivt-summary-label">待转移</span>
        <span class="ivt-summary-value">{{ sourceSummary }}</span>
      </div>

      <!-- 目标分类：二级分组下拉 -->
      <div class="ivt-field">
        <label class="ivt-label">目标分类</label>
        <t-select v-model="targetCategory" :options="categoryGroups" filterable :clearable="false"
          placeholder="选择目标分类" :loading="loadingCats" data-ivt-target>
          <template #option="{ option }">
            <span class="ivt-opt" :class="{ 'is-group': option.group }">{{ option.label }}</span>
          </template>
        </t-select>
      </div>

      <!-- 同销售方全迁：仅当该分类下存在销售方聚合且 M > 1 时出现 -->
      <div v-if="sellerOptions.length > 0" class="ivt-field">
        <label class="ivt-label">转移范围</label>
        <t-radio-group v-model="scopeMode" data-ivt-scope>
          <t-radio value="selected">仅所选发票（{{ selectedCount }} 张）</t-radio>
          <t-radio v-for="s in sellerOptions" :key="s.key" :value="`seller:${s.key}`">
            同销售方全迁：{{ s.label }}（共 {{ s.count }} 张）
          </t-radio>
        </t-radio-group>
      </div>

      <!-- 异销售方警示 -->
      <div v-if="showMixedSellerWarning" class="ivt-alert is-warning" data-ivt-seller-warning>
        <t-icon name="error-circle" size="14px" />
        <span>所选发票来自 {{ mixedSellerCount }} 个不同销售方。全迁只作用于选定的销售方，其余销售方的票将保持原分类。</span>
      </div>

      <!-- 字段结构差异提示 -->
      <div v-if="schemaMismatch" class="ivt-alert is-error" data-ivt-schema-warning>
        <t-icon name="error-circle" size="14px" />
        <div class="ivt-alert-body">
          <div class="ivt-alert-title">{{ schemaMismatch.reason }}</div>
          <ul v-if="schemaMismatch.only_in_source?.length || schemaMismatch.only_in_target?.length || schemaMismatch.type_diffs?.length"
            class="ivt-alert-list">
            <li v-if="schemaMismatch.only_in_source?.length">
              仅来源有：{{ schemaMismatch.only_in_source.join('、') }}
            </li>
            <li v-if="schemaMismatch.only_in_target?.length">
              仅目标有：{{ schemaMismatch.only_in_target.join('、') }}
            </li>
            <li v-for="d in schemaMismatch.type_diffs || []" :key="d.name">
              类型不一致：{{ d.name }}（{{ d.source_type }} → {{ d.target_type }}）
            </li>
          </ul>
        </div>
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { listFleetCategories } from '@/api/fleet'
import { listInvoiceSellerCounts, batchTransferInvoices } from '@/api/knowledge-base'

interface Props {
  kbId: string
  /** 当前所选行（每行 = 一张票 + 它所属的源文件）。 */
  rows: Array<Record<string, any>>
  /** 当前所在分类（来源分类），用于字段结构比对。 */
  sourceCategory: string
}

const props = defineProps<Props>()
const emit = defineEmits<{ (e: 'done'): void }>()

const visible = ref(false)
const loadingCats = ref(false)
const submitting = ref(false)
const targetCategory = ref('')
const scopeMode = ref<'selected' | string>('selected')
const allCategories = ref<any[]>([])

/** 卡片分组（用于二级下拉的第一级）。 */
const categoryGroups = computed(() => {
  const byGroup = new Map<string, any[]>()
  for (const c of allCategories.value) {
    const g = String(c.group_name || c.card_label || '未分组')
    if (!byGroup.has(g)) byGroup.set(g, [])
    byGroup.get(g)!.push(c)
  }
  const out: any[] = []
  for (const [g, list] of byGroup) {
    out.push({ label: g, value: `__group__${g}`, group: true, disabled: true })
    for (const c of list) out.push({ label: String(c.name), value: String(c.name) })
  }
  return out
})

const selectedCount = computed(() => props.rows.length)

const sourceSummary = computed(() => {
  const files = new Set(props.rows.map((r) => String(r.knowledge_id || r.knowledgeId || '')))
  const n = props.rows.length
  return files.size > 1 ? `${n} 张发票 · 来自 ${files.size} 份文件` : `${n} 张发票 · 1 份文件`
})

const dialogHeader = computed(() => (targetCategory.value ? `转移至「${targetCategory.value}」` : '转移归属分类'))

/** 确定按钮：字段不一致或未选分类时禁用。 */
const confirmBtn = computed(() => ({
  content: '确定转移',
  theme: 'primary' as const,
  loading: submitting.value,
  disabled: !targetCategory.value || !!schemaMismatch.value || submitting.value,
}))

/** 销售方聚合（同分类下全量，不受当前搜索/分页影响）。 */
const sellerCounts = ref<any[]>([])

/** 从列表行取销售方聚合键：列表行是 camelCase（sellerTaxNo/sellerName），兼容 snake_case。 */
function rowSellerKey(r: Record<string, any>): string {
  return String(r.sellerTaxNo || r.seller_tax_no || '').trim() ||
    String(r.sellerName || r.seller_name || '').trim()
}

/** 当前所选发票对应的去重销售方 key（税号优先，名称兜底）。 */
const selectedSellerKeys = computed(() => {
  const set = new Set<string>()
  for (const r of props.rows) {
    const k = rowSellerKey(r)
    if (k) set.add(k)
  }
  return set
})

/** 转移范围候选项：优先展示当前所选销售方，且显示其在源分类下的真实有效张数。 */
const sellerOptions = computed(() => {
  const byKey = new Map<string, { key: string; label: string; count: number }>()
  for (const s of sellerCounts.value) {
    const key = String(s.seller_key || '')
    if (!key) continue
    byKey.set(key, {
      key,
      label: String(s.seller_name || s.seller_tax_no || '未知销售方'),
      count: Number(s.count),
    })
  }
  const prioritized: Array<{ key: string; label: string; count: number }> = []
  for (const k of selectedSellerKeys.value) {
    const hit = byKey.get(k)
    if (hit) {
      prioritized.push(hit)
      byKey.delete(k)
    } else {
      const row = props.rows.find((r) => rowSellerKey(r) === k)
      if (row) {
        prioritized.push({ key: k, label: String(row.sellerName || row.seller_name || row.sellerTaxNo || row.seller_tax_no || '未知销售方'), count: 1 })
      }
    }
  }
  const rest = [...byKey.values()].filter((s) => s.count > 1).sort((a, b) => b.count - a.count)
  return [...prioritized, ...rest]
})

/** 所选行里出现的销售方数量（用于异销售方警示）。 */
const mixedSellerCount = computed(() => {
  const set = new Set<string>()
  for (const r of props.rows) {
    const k = rowSellerKey(r)
    if (k) set.add(k)
  }
  return set.size
})

const showMixedSellerWarning = computed(() => {
  // 仅在「选择全迁某个销售方」且所选行横跨多个销售方时提示：
  // 此时用户很可能以为会把所选全部票都迁走，实际只迁一个销售方。
  return scopeMode.value.startsWith('seller:') && mixedSellerCount.value > 1
})

/** 字段结构差异（由后端 409 的 detail 回填，或前端预校验得出）。 */
const schemaMismatch = ref<any>(null)

/** 前端预校验：来源分类与目标分类的字段结构是否一致。 */
function precheckSchema(): any {
  const src = allCategories.value.find((c) => String(c.name) === props.sourceCategory)
  const dst = allCategories.value.find((c) => String(c.name) === targetCategory.value)
  if (!src || !dst) return null
  const fieldsOf = (c: any) =>
    (Array.isArray(c.subs) ? c.subs : [])
      .filter((s: any) => s?.enabled !== false)
      .map((s: any) => ({ name: String(s.name || ''), data_type: String(s.data_type || 'text') }))
      .filter((s: any) => s.name)
  const sf = fieldsOf(src)
  const df = fieldsOf(dst)
  if (sf.length !== df.length) {
    return { reason: `「${src.name}」有 ${sf.length} 个字段，「${dst.name}」有 ${df.length} 个字段，数量不一致不允许迁移` }
  }
  const dMap = new Map(df.map((f: any) => [f.name, f.data_type]))
  const onlyInSource: string[] = []
  const typeDiffs: any[] = []
  for (const f of sf) {
    if (!dMap.has(f.name)) { onlyInSource.push(f.name); continue }
    if (dMap.get(f.name) !== f.data_type) {
      typeDiffs.push({ name: f.name, source_type: f.data_type, target_type: dMap.get(f.name) })
    }
  }
  const sSet = new Set(sf.map((f: any) => f.name))
  const onlyInTarget = df.filter((f: any) => !sSet.has(f.name)).map((f: any) => f.name)
  if (onlyInSource.length || onlyInTarget.length || typeDiffs.length) {
    return {
      reason: `「${src.name}」与「${dst.name}」字段构成不同，迁移会造成字段值失联`,
      only_in_source: onlyInSource, only_in_target: onlyInTarget, type_diffs: typeDiffs,
    }
  }
  return null
}

watch(targetCategory, () => { schemaMismatch.value = precheckSchema() })

/** 加载分类（含卡片分组信息）。 */
async function loadCategories() {
  if (!props.kbId) return
  loadingCats.value = true
  try {
    const res: any = await listFleetCategories({ scope: 'invoice' })
    const list: any[] = Array.isArray(res?.data) ? res.data : []
    allCategories.value = list.filter((c) => c && c.enabled !== false && !c.deleted_at)
  } catch {
    allCategories.value = []
  } finally {
    loadingCats.value = false
  }
}

/** 加载销售方聚合（只统计来源分类下的票）。 */
async function loadSellers() {
  if (!props.kbId || !props.sourceCategory) return
  try {
    const res: any = await listInvoiceSellerCounts(props.kbId, props.sourceCategory)
    sellerCounts.value = Array.isArray(res?.data) ? res.data : []
  } catch {
    sellerCounts.value = []
  }
}

/** 打开弹窗（页面通过 ref 调用）。 */
async function open() {
  visible.value = true
  targetCategory.value = ''
  scopeMode.value = 'selected'
  schemaMismatch.value = null
  await Promise.all([loadCategories(), loadSellers()])
}

function close() {
  visible.value = false
}

/** 提交转移。 */
async function submit() {
  if (!targetCategory.value || schemaMismatch.value || submitting.value) return
  submitting.value = true
  try {
    const sellerKey = scopeMode.value.startsWith('seller:') ? scopeMode.value.slice('seller:'.length) : ''
    const selectedSeller = sellerOptions.value.find((s) => s.key === sellerKey)
    const transferMode: 'single' | 'same_seller' = sellerKey ? 'same_seller' : 'single'
    const payload = {
      knowledge_ids: Array.from(new Set(props.rows.map((r) => String(r.knowledge_id || r.knowledgeId || '')).filter(Boolean))),
      transfer_mode: transferMode,
      source_category: props.sourceCategory,
      target_category: targetCategory.value,
      ...(sellerKey ? { seller_key: sellerKey, seller_name: selectedSeller?.label || '' } : {}),
    }
    const res: any = await batchTransferInvoices(props.kbId, payload)
    const data = res?.data || {}
    MessagePlugin.success(sellerKey
      ? `已将「${selectedSeller?.label || '该销售方'}」共 ${data.invoices ?? 0} 张发票（${data.files ?? 0} 份文件）转移至「${targetCategory.value}」`
      : `已转移 ${data.invoices ?? payload.knowledge_ids.length} 张发票至「${targetCategory.value}」`)
    visible.value = false
    emit('done')
  } catch (e: any) {
    // 后端 409 的 detail 是字段差异明细，直接回填到提示条上，让用户知道差在哪
    const detail = e?.response?.data?.error?.detail
    if (detail && detail.reason) {
      schemaMismatch.value = detail
      MessagePlugin.error(detail.reason)
    } else {
      const msg = e?.response?.data?.error?.message || e?.message || '转移失败'
      MessagePlugin.error(msg)
    }
  } finally {
    submitting.value = false
  }
}

defineExpose({ open })
</script>

<style lang="less" scoped>
.ivt {
  display: flex;
  flex-direction: column;
  gap: var(--td-comp-margin-l);
}
.ivt-summary {
  display: flex;
  align-items: baseline;
  gap: var(--td-comp-margin-s);
  padding: var(--td-comp-paddingTB-s) var(--td-comp-paddingLR-m);
  background: var(--td-bg-color-container-hover);
  border-radius: var(--td-radius-default);
}
.ivt-summary-label {
  font-size: var(--td-font-size-body-small);
  color: var(--td-text-color-secondary);
}
.ivt-summary-value {
  font-size: var(--td-font-size-body-medium);
  color: var(--td-text-color-primary);
  font-weight: 500;
}
.ivt-field {
  display: flex;
  flex-direction: column;
  gap: var(--td-comp-margin-s);
}
.ivt-label {
  font-size: var(--td-font-size-body-small);
  color: var(--td-text-color-secondary);
}
.ivt-opt.is-group {
  font-weight: 600;
  color: var(--td-text-color-primary);
  cursor: default;
}
.ivt-alert {
  display: flex;
  align-items: flex-start;
  gap: var(--td-comp-margin-s);
  padding: var(--td-comp-paddingTB-s) var(--td-comp-paddingLR-m);
  border-radius: var(--td-radius-default);
  font-size: var(--td-font-size-body-small);
  line-height: 1.6;
}
.ivt-alert.is-warning {
  background: var(--td-warning-color-1);
  color: var(--td-warning-color-7);
}
.ivt-alert.is-error {
  background: var(--td-error-color-1);
  color: var(--td-error-color-7);
}
.ivt-alert-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ivt-alert-title {
  font-weight: 500;
}
.ivt-alert-list {
  margin: 0;
  padding-left: 16px;
}
</style>
