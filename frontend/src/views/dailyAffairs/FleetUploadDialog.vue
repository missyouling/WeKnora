<template>
  <t-dialog :visible="visible" :header="dialogTitle" width="640px" :footer="false" placement="center"
    class="fleet-upload-dialog" @close="onClose" @update:visible="(v: boolean) => (v || onClose())">
    <div class="fu-body">
      <!-- 证照类型选择：必填靠 Label 前的红色星号表达，不再挂一整句解释文案 -->
      <div v-if="!lockType" class="fu-type-row">
        <span class="fu-type-label"><em class="fu-required">*</em>{{ typeFieldLabel }}</span>
        <t-select v-model="selectedType" :options="typeOptions" :placeholder="typeFieldLabel"
          class="fu-type-select" style="width: 220px" />
      </div>
      <!-- 第 97 轮：发票改为「按当前所在分类自动归属」，弹窗内不再给分类下拉。
           只留一行轻量归属提示，让用户上传前能确认自己传到了哪个标签页。 -->
      <div v-else class="fu-target-row" data-demo-upload-target>
        <span class="fu-target-label">上传至</span>
        <span class="fu-target-value">{{ lockedTypeName || certTypeName || '--' }}</span>
      </div>

      <!-- 第 117-B12.3 轮：移除常驻「上传模式」选择条。
           默认直接上传并查重；只有真的命中重复时才弹出冲突选择框（跳过 / 覆盖更新）。 -->

      <!-- 拖拽/点击选择区 -->
      <div class="fu-dropzone" :class="{ 'fu-dropzone--over': dragOver }" @click="pickFiles"
        @dragover.prevent="dragOver = true" @dragleave.prevent="dragOver = false" @drop.prevent="onDrop">
        <t-icon name="upload" size="28px" class="fu-drop-icon" />
        <div class="fu-drop-title">点击选择或拖拽文件到此处</div>
        <!-- 第 103 轮：发票支持中国数电发票官方 .xml（其余 scope 仍只收图片/PDF） -->
        <div class="fu-drop-sub">{{ isInvoice ? '支持 PDF / XML / JPG / PNG / WEBP / BMP，可多选' : '支持 PDF / JPG / PNG / WEBP / BMP，可多选' }}</div>
        <input ref="fileInputRef" type="file" multiple :accept="acceptAttr" hidden
          @change="onInputChange" />
      </div>

      <!-- 文件列表 -->
      <div v-if="tasks.length" class="fu-list">
        <div v-for="t in tasks" :key="t.key" class="fu-item" :class="{ 'fu-item--failed': t.status === 'failed' }">
          <t-icon :name="taskIcon(t)" size="18px" class="fu-item-icon" :style="{ color: taskColor(t) }" />
          <div class="fu-item-main">
            <div class="fu-item-head">
              <span class="fu-item-name" :title="t.name">{{ t.name }}</span>
              <span class="fu-item-size">{{ fmtSize(t.size) }}</span>
            </div>
            <div class="fu-item-progress">
              <template v-if="t.status === 'success'">
                <span class="fu-item-status fu-item-status--ok">提取完成</span>
              </template>
              <template v-else-if="t.status === 'duplicate'">
                <span class="fu-item-status fu-item-status--dup">{{ t.msg || '知识库中已有相同文件' }}</span>
              </template>
              <template v-else-if="t.status === 'conflict'">
                <span class="fu-item-status fu-item-status--dup">{{ t.msg || '检测到重复文件，请在上方弹窗选择处理方式' }}</span>
              </template>
              <template v-else-if="t.status === 'recovered'">
                <span class="fu-item-status fu-item-status--ok">已重新提取：{{ t.msg || '' }}</span>
              </template>
              <template v-else-if="t.status === 'failed'">
                <span class="fu-item-status fu-item-status--err">{{ t.msg || '提取失败' }}</span>
              </template>
              <template v-else>
                <t-progress :percentage="t.progress" :label="false" size="small" />
                <span class="fu-item-label">{{ taskLabel(t) }}</span>
              </template>
            </div>
          </div>
          <t-button variant="text" size="small" shape="square" class="fu-item-del" title="删除该上传任务"
            @click.stop="removeTask(t.key)">
            <template #icon><t-icon name="close" size="16px" /></template>
          </t-button>
        </div>
      </div>

      <!-- 底部操作 -->
      <div class="fu-footer">
        <t-button variant="outline" size="small" @click="onClose">关闭</t-button>
      </div>
    </div>
  </t-dialog>

  <!-- 第 117-B12.3 轮：上传遇重冲突选择框（层级高于上传弹窗）。
       展示命中记录的归属分类 / 文件名 / 开票日期 / 所属期，由用户现场决定
       「跳过（保留原记录）」或「覆盖更新」（携带 upload_mode=upsert 原子覆盖）。 -->
  <t-dialog :visible="conflictVisible" :header="conflictHeader" width="460px" :footer="false"
    placement="center" :z-index="4600" class="fleet-upload-conflict" data-upload-conflict
    @update:visible="(v: boolean) => { if (!v) skipAllConflicts() }">
    <div v-if="currentConflict" class="fu-conflict">
      <div class="fu-conflict-lead">{{ currentConflict.fileName }} 已在知识库中</div>
      <div class="fu-conflict-meta">
        <div class="fu-conflict-row"><span class="fu-conflict-k">归属分类</span><span class="fu-conflict-v" data-conflict-category>{{ currentConflict.category || '--' }}</span></div>
        <div class="fu-conflict-row"><span class="fu-conflict-k">文件名</span><span class="fu-conflict-v" data-conflict-file>{{ currentConflict.existingFileName || '--' }}</span></div>
        <div class="fu-conflict-row"><span class="fu-conflict-k">开票日期</span><span class="fu-conflict-v" data-conflict-date>{{ currentConflict.invoiceDate || '--' }}</span></div>
        <div class="fu-conflict-row"><span class="fu-conflict-k">所属期</span><span class="fu-conflict-v" data-conflict-period>{{ currentConflict.period || '--' }}</span></div>
      </div>
      <div v-if="conflictQueue.length > 1" class="fu-conflict-apply">
        <t-checkbox v-model="conflictApplyAll" data-conflict-apply-all>
          同时应用到本批次其余 {{ conflictQueue.length - 1 }} 个冲突
        </t-checkbox>
      </div>
      <div class="fu-conflict-foot">
        <t-button variant="outline" size="small" data-conflict-skip @click="resolveConflict('skip')">跳过（保留原记录）</t-button>
        <t-button theme="primary" size="small" data-conflict-overwrite @click="resolveConflict('overwrite')">覆盖更新</t-button>
      </div>
    </div>
  </t-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch, onBeforeUnmount } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import { uploadKnowledgeFile, getKnowledgeDetails, updateKnowledgeMetadata, createInvoiceFromXML } from '@/api/knowledge-base'
import { extractFleetDocument, extractBusinessDocument } from '@/api/fleet'
import { extractUtilityBill, extractSolarBill } from '@/api/knowledge-base'
import { sharedExtractInFlight, saveFlightSnapshot } from '@/composables/useBusinessPolling'
import { isExtractInProgress } from '@/composables/extractConflict'
import { getScope } from '../../registry'

const props = defineProps<{
  visible: boolean
  kbId: string
  scope: string
  typeOptions?: any[]
  defaultType?: string
  /**
   * 第 97 轮：锁定分类（发票专用）。
   *
   * true 时隐藏分类下拉、顶部只显示「上传至：X」，selectedType 直接取 defaultType。
   * 分类由用户当前所在的卡片/子标签决定 —— 分类选错了只需切标签再传，
   * 比在一个 9 项下拉里逐个找要快，也不会出现「在电费标签传进了水费」。
   */
  lockType?: boolean
  /** 锁定模式下的归属展示文案（如「能耗发票 / 电费发票」）。 */
  lockedTypeName?: string
  /** 自定义弹窗标题；未传时按 scope 自动推断（invoice→上传发票，其它→上传证照） */
  title?: string
  /**
   * 提取通道。
   * - scope（默认）：按 registry 的 api.extract 分发（发票走 business，车队走 fleet）；
   * - energy-bill：电费 / 光伏账单专用管线，按所选分类调用
   *   extract-utility-bill / extract-solar-bill。
   *
   * 为什么必须显式声明而不是靠 scope：账单提取不走 business 通用管线，
   * 通用管线写的是 energy 台账结构（energy_items），账单列表读的是
   * custom_metadata.records（kind=utility_bill / solar_bill）。
   * 走错通道的表现是「解析提取都完成，但列表里没有这条」。
   */
  extractMode?: 'scope' | 'energy-bill'
  /**
   * 记录型菜单上传提取：轮胎/年检/成本 7 项传 record_type，
   * 后端据此反查分类 scope 并保持 record_type 原值落库（不落成 *-archive）。
   * 档案类（车辆/司机/维保）不传。
   */
  extractRecordType?: string
}>()
const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'done', typeName?: string): void
  (e: 'progress', items: UploadProgressItem[]): void
}>()

interface UpTask {
  key: string
  file: File
  name: string
  size: number
  // recovered：重复上传命中库中已有文件，已自动按其现状恢复（重新提取 / 仅提示）
  // conflict：第 117-B12.3 轮，发票遇重等待用户在冲突框里选择「跳过 / 覆盖更新」
  status: 'queued' | 'uploading' | 'parsing' | 'extracting' | 'success' | 'failed' | 'duplicate' | 'recovered' | 'conflict'
  progress: number
  msg?: string
  kid?: string
  /** 用户点击 × 删除后置位：任务从列表移除，后续解析/提取阶段据此停止 */
  cancelled?: boolean
  /**
   * 入队瞬间固化的目标 scope（**不可变快照**）。
   *
   * 为什么必须快照：上传是排队异步执行的（UPLOAD_CONCURRENCY=2 + 提取严格单飞），
   * 而分类原本是在异步函数内部读响应式 `certTypeName` / `currentScope`。
   * 用户在排队期间切换子标签（或父级联动改 defaultType）时，`selectedType`
   * 被 watch 改写，后面才轮到执行的任务就用了**新标签**落库 ——
   * 生产实证：同批 24 份只有 3 份随机串进「办公费」（其它 22 份正确）。
   */
  targetScope: string
  /**
   * 入队瞬间固化的目标分类（**不可变快照**，同上）。
   *
   * 铁律：执行期只读本字段，**绝对禁止**再读 `certTypeName` / `selectedType` /
   * `props.defaultType`。这是「在哪传就落在哪」的唯一保证。
   */
  targetCategory: string
  /** 第 117-B12.2 轮：上传模式（insert 仅插入 / upsert 覆盖更新）。
   *  第 117-B12.3 轮：默认恒为 insert；仅当用户在遇重冲突框里选「覆盖更新」时
   *  才改为 upsert 重跑本任务（原子覆盖原记录）。 */
  uploadMode: 'insert' | 'upsert'
}

/** 工具栏实时进度项：stage 对应任务阶段 */
export interface UploadProgressItem {
  name: string
  stage: 'uploading' | 'parsing' | 'extracting'
  percent: number
}

const selectedType = ref('')
// 第 117-B12.3 轮：移除常驻上传模式选择器；仅在遇重冲突框选「覆盖更新」时按任务携带 upsert。
const fileInputRef = ref<HTMLInputElement | null>(null)
const dragOver = ref(false)
const tasks = ref<UpTask[]>([])
let taskSeq = 0

// 发票/合同/制度/通知公告 scope 复用车队上传弹窗：文案与提取接口全部由
// BusinessScopeRegistry 驱动（新增业务只改 registry/<scope>.ts，本文件零改动）。
const scopeDesc = computed(() => getScope(props.scope))
const isInvoice = computed(() => scopeDesc.value?.kind === 'invoice')
const dialogTitle = computed(() => props.title || `上传${scopeDesc.value?.uploadNoun || '证照'}`)
const typeFieldLabel = computed(() => scopeDesc.value?.uploadTypeLabel || '证照类型')

// 证照类型选项必须响应式：父组件 uploadTypeOptions 随分类加载/设置变更更新，
// 若用一次性求值会冻结为初始快照（分类尚未加载时只有内置类型，自定义类型缺失）
const typeOptions = computed(() => (props.typeOptions && props.typeOptions.length ? props.typeOptions : []))

// 复合值 scope__name 解析：公司/司机同名类型在下拉中不冲突，上传与提取按真实 scope 走
const currentScope = computed(() => {
  const head = (selectedType.value || '').split('__', 1)[0]
  return head && head !== selectedType.value ? head : props.scope
})
const certTypeName = computed(() => {
  const parts = (selectedType.value || '').split('__')
  return parts.length > 1 ? parts.slice(1).join('__') : selectedType.value
})

// ---- 实时进度上报：任务状态/进度变化时把进行中的任务推给父组件工具栏 ----
/**
 * 实时进度上报（第 42 轮引入，第 103 轮修「状态条迟到」）。
 *
 * 真机根因：原来只上报 uploading/parsing/extracting 三种状态，而文件入队后
 * 先是 `queued`（并发上限 2，第 3 个起要排队）。刚选完文件时一上报就是空数组，
 * 父级 `displayProgress` 于是回落到「后端轮询派生」的那一路 —— 要等下一次
 * 轮询请求回来（2.5s 间隔 + 请求耗时）状态条才出现，用户看到的就是「弹窗已经
 * 在传了，列表上方迟迟没反应」。
 *
 * 现在把 `queued` 一并上报（stage=uploading、percent=0）：选完文件的下一个 tick
 * 父级就拿到非空数组并立刻渲染状态条，随后被真实百分比覆盖，全程零延迟。
 */
function emitProgress() {
  const items: UploadProgressItem[] = tasks.value
    .filter((t) => t.status === 'queued' || t.status === 'uploading' || t.status === 'parsing' || t.status === 'extracting')
    .map((t) => ({
      name: t.name,
      stage: (t.status === 'queued' ? 'uploading' : t.status) as UploadProgressItem['stage'],
      percent: Math.round(t.progress),
    }))
  emit('progress', items)
}

let autoCloseTimer: ReturnType<typeof setTimeout> | null = null

// 深度监听任务列表：进度实时上报；全部任务结束后延迟自动关闭弹窗（手动关闭后后台任务仍会继续，结束时同样自动关闭）
watch(tasks, (list) => {
  emitProgress()
  const allDone = list.length > 0 && list.every((t) => t.status === 'success' || t.status === 'failed' || t.status === 'duplicate' || t.status === 'recovered')
  if (allDone) {
    // 仅当本批存在真正新增（success）或自动恢复重提取（recovered）的记录时才通知
    // 父组件联动刷新；其余（重复/失败）不扰动当前列表。
    // 上报**最后一个成功任务自己的快照分类**：整批任务可能分属不同标签
    // （用户传完一批又切标签传下一批），读响应式会把视图带到当前标签而非实际落库卡片。
    const lastOk = [...list].reverse().find((t) => t.status === 'success' || t.status === 'recovered')
    if (lastOk) emit('done', lastOk.targetCategory)
    if (!autoCloseTimer) {
      autoCloseTimer = setTimeout(() => {
        emit('update:visible', false)
        autoCloseTimer = null
      }, 1200)
    }
  } else if (autoCloseTimer) {
    clearTimeout(autoCloseTimer)
    autoCloseTimer = null
  }
}, { deep: true })

function onClose() {
  // 第 117-B12.3 轮：关闭上传弹窗时，未处理的遇重冲突一并按「跳过（保留原记录）」收尾，
  // 避免冲突框留在已关闭的弹窗之上、或任务永久停在 conflict 态。
  skipAllConflicts()
  // 关闭时也清一次已结束任务（进行中的保留后台继续）—— 与 watch(visible) 的
  // 打开侧清理构成双保险，任何关闭路径都不会把「提取完成」带到下次打开。
  clearFinishedTasks()
  emit('update:visible', false)
}
function pickFiles() { fileInputRef.value?.click() }
function onInputChange(e: Event) {
  const input = e.target as HTMLInputElement
  const files = input.files ? Array.from(input.files) : []
  input.value = ''
  addFiles(files)
}
function onDrop(e: DragEvent) {
  dragOver.value = false
  const files = e.dataTransfer?.files ? Array.from(e.dataTransfer.files) : []
  addFiles(files)
}

/**
 * 第 103 轮：发票场景额外接受 .xml（数电发票官方交换格式）。
 *
 * 只改发票：证照/合同等 scope 的 .xml 没有确定性解析器兜底，放开只会产出一堆
 * 「解析失败」的僵尸文件，所以按 scope 精确放开，而不是全局放宽。
 */
const acceptAttr = computed(() => (isInvoice.value
  ? '.pdf,.xml,.png,.jpg,.jpeg,.webp,.bmp'
  : '.pdf,.png,.jpg,.jpeg,.webp,.bmp'))

function addFiles(files: File[]) {
  if (!props.kbId) { MessagePlugin.warning('知识库尚未就绪'); return }
  // 必选类型：发票 scope 必须先选发票类型（防误分类），车队必须先选证照类型
  if (!selectedType.value && !props.lockType) {
    MessagePlugin.warning(`请先选择${typeFieldLabel.value}`)
    return
  }
  const allowed = isInvoice.value
    ? /\.(pdf|xml|png|jpg|jpeg|webp|bmp)$/i
    : /\.(pdf|png|jpg|jpeg|webp|bmp)$/i
  // 入队瞬间固化目标分类：此刻用户看到的「上传至 X」就是这批文件唯一的归属。
  // 之后无论用户切标签、关弹窗、父级联动改 defaultType，都不会影响已入队的任务。
  const targetScope = currentScope.value
  const targetCategory = certTypeName.value
  for (const f of files) {
    if (!allowed.test(f.name)) { MessagePlugin.warning(`${f.name} 类型不支持，已跳过`); continue }
    const dup = tasks.value.some((t) => t.name === f.name && t.size === f.size)
    if (dup) continue
    taskSeq += 1
    tasks.value.push({
      key: `t${Date.now()}-${taskSeq}`,
      file: f,
      name: f.name,
      size: f.size,
      status: 'queued',
      progress: 0,
      targetScope,
      targetCategory,
      uploadMode: 'insert',
    })
  }
  startQueued()
}

function removeTask(key: string) {
  // 无需二次确认：立即标记取消并从列表移除；进行中的任务在解析/提取阶段据此停止
  const t = tasks.value.find((x) => x.key === key)
  if (t) t.cancelled = true
  tasks.value = tasks.value.filter((x) => x.key !== key)
}

// ---- 状态展示 ----
function taskIcon(t: UpTask) {
  if (t.status === 'success') return 'check-circle-filled'
  if (t.status === 'recovered') return 'check-circle-filled'
  if (t.status === 'duplicate') return 'info-circle-filled'
  if (t.status === 'conflict') return 'info-circle-filled'
  if (t.status === 'failed') return 'error-circle-filled'
  return 'file'
}
function taskColor(t: UpTask) {
  if (t.status === 'success') return 'var(--td-success-color)'
  if (t.status === 'recovered') return 'var(--td-success-color)'
  if (t.status === 'duplicate') return 'var(--td-warning-color)'
  if (t.status === 'conflict') return 'var(--td-warning-color)'
  if (t.status === 'failed') return 'var(--td-error-color)'
  return 'var(--td-brand-color)'
}
function taskLabel(t: UpTask) {
  if (t.status === 'uploading') return `上传中 ${Math.round(t.progress)}%`
  if (t.status === 'parsing') return `解析中 ${Math.round(t.progress)}%`
  if (t.status === 'extracting') return `提取中 ${Math.round(t.progress)}%`
  return ''
}
const fmtSize = (v: number) => {
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(1)} KB`
  return `${(v / 1024 / 1024).toFixed(2)} MB`
}

// ---- 上传记忆（与列表页共享会话存储，防解析流程清空打标） ----
function savePending(kid: string, scope: string, certType: string) {
  try {
    const mem = JSON.parse(sessionStorage.getItem('weknora-fleet-pending-scopes') || '{}') || {}
    mem[kid] = certType ? { s: scope, t: certType } : scope
    sessionStorage.setItem('weknora-fleet-pending-scopes', JSON.stringify(mem))
  } catch { /* ignore */ }
}

// ---- 执行：上传 → 轮询解析 → 打标 → 提取（提取串行） ----
const extractQueue: (() => Promise<void>)[] = []
let extractWorkerRunning = false

// 上传并发上限（与后端全局 LLM 提取信号量配套削峰）：
// 20 份文件同时上传 → 同时解析 → 同时触发提取，单文件内部还有批次并发，
// 叠加后必然打爆供应商限流（2026-10-20 实测 429/1302，7 份提取失败）。
// 这里只放 2 个上传任务在飞，其余排队；提取通道本身已是严格单飞（drainExtractQueue）。
const UPLOAD_CONCURRENCY = 2

async function startQueued() {
  const queued = tasks.value.filter((t) => t.status === 'queued')
  if (!queued.length) return
  let cursor = 0
  const worker = async () => {
    for (;;) {
      const t = queued[cursor++]
      if (!t) return
      await runTask(t)
    }
  }
  const lanes = Math.min(UPLOAD_CONCURRENCY, queued.length)
  await Promise.all(Array.from({ length: lanes }, worker))
}

async function runTask(t: UpTask) {
  // 只读**入队快照**，不再读 currentScope / certTypeName：
  // 任务是排队异步执行的，读响应式会在用户切标签后串桶（第 105 轮 P0 根因）。
  const scope = t.targetScope
  const certType = t.targetCategory
  try {
    t.status = 'uploading'
    t.progress = 0
    // 分类铁律：把用户所选分类**随上传一起提交**，由后端在创建知识库记录的
    // 第一时间写入 custom_metadata.invoice_category。旧实现依赖 parse 完成后
    // 另发一次 PUT，会和提取落库竞态 → 同批文件交替丢失分类落入「其它票据」。
    //
    // 第 103 轮：`.xml` 数电发票走专用接口（确定性解析），其余仍走通用上传。
    // 两者都复用同一条创建链路（存储/去重/历史记录口径一致），差别只在解析方。
    const isXml = /\.xml$/i.test(t.name)
    const res: any = isXml && isInvoice.value
      ? await createInvoiceFromXML(props.kbId, {
        file: t.file,
        invoice_category: certType,
        ...(scope ? { fleet_scope: scope } : {}),
      }, (ev: any) => {
        if (ev?.total) t.progress = Math.round((ev.loaded / ev.total) * 100)
      })
      : await uploadKnowledgeFile(props.kbId, {
        file: t.file,
        ...(certType ? { invoice_category: certType } : {}),
        ...(scope ? { fleet_scope: scope } : {}),
        // 第 117-B12.2 轮：上传模式随请求提交（insert 仅插入 / upsert 覆盖更新）
        ...(isInvoice.value ? { upload_mode: t.uploadMode } : {}),
      }, (ev: any) => {
        if (ev?.total) t.progress = Math.round((ev.loaded / ev.total) * 100)
      })
    // 专用接口的响应是 { data: { knowledge, invoice, metadata } }；
    // 通用接口是 { data: <knowledge> }。两种都要能取到 id。
    const payload = res?.data || res
    const knowledge = payload?.knowledge || payload
    const kid = knowledge?.id || knowledge?.knowledge_id
    if (!kid) throw new Error('上传响应缺少文件标识')
    t.kid = kid
    savePending(kid, scope, certType)

    // XML 数电发票：后端已确定性解析并落库（parse=completed / extract=success），
    // 这里直接收尾 —— 再走一遍「轮询解析 + LLM 提取」只会用模型结果覆盖
    // 已经精确的金额/税额，属于纯粹的回退。
    if (isXml && isInvoice.value) {
      t.progress = 100
      t.status = 'success'
      t.msg = '数电发票已解析'
      // 用任务快照而非响应式：父级据此切换到「文件实际落入的卡片」，
      // 读响应式会在用户已切标签时把视图带到错误卡片。
      emit('done', certType)
      return
    }

    // 轮询解析（无真实百分比接口，模拟递增）
    t.status = 'parsing'
    t.progress = 8
    const pollStart = Date.now()
    for (;;) {
      if (t.cancelled) return // 用户已删除该任务：停止解析轮询，不再触发提取
      const kd: any = await getKnowledgeDetails(kid)
      const info = kd?.data || kd
      const ps = info?.parse_status || info?.status || ''
      if (ps === 'completed') { t.progress = 100; break }
      if (ps === 'failed') { t.status = 'failed'; t.msg = '解析失败'; return }
      const elapsed = Date.now() - pollStart
      t.progress = Math.min(92, 10 + elapsed / 1000 * 4)
      if (elapsed > 120000) t.msg = '后台解析中（可关闭，完成后自动提取）'
      await sleep(2000)
      // 不设超时退出：后端图片 VLM 解析时长不确定，继续轮询直到 completed/failed；
      // 用户关闭弹窗后，列表 loadPending 仍会在解析完成后自动补打标并提取。
    }

    // 解析完成后再打标（此时不会再被清空），然后排队提取
    if (t.cancelled) return
    try {
      const kd: any = await getKnowledgeDetails(kid)
      let meta2 = kd?.data?.custom_metadata || kd?.custom_metadata || {}
      if (meta2 && meta2.custom_metadata && typeof meta2.custom_metadata === 'object' && Object.keys(meta2).length === 1) meta2 = meta2.custom_metadata
      await updateKnowledgeMetadata(kid, certType ? { ...meta2, fleet_scope: scope, fleet_cert_type: certType } : { ...meta2, fleet_scope: scope })
    } catch { /* 打标失败由列表轮询兜底 */ }

    extractQueue.push(async () => {
      if (t.cancelled) return // 用户已删除该任务：跳过提取，不落库
      try {
        t.status = 'extracting'
        t.progress = 30
        // 共享防重：列表页轮询/手动重新提取/其它并行上传任务可能已在提取同一文件。
        // 若已有人在途，本通道不再重复提交（避免后端 extractMu 409 冲突），
        // 转轮询等待后端 extract_status 落终态后跟随完成。
        if (sharedExtractInFlight.has(kid)) {
          const es = await waitExtractSettled(kid)
          if (es === 'success') { /* 跟随成功，走下方统一置位 */ }
          else if (es === 'failed') { t.status = 'failed'; t.msg = '提取失败'; return }
          else { t.status = 'failed'; t.msg = '提取状态未知，请稍后在列表中重试'; return }
        } else {
          sharedExtractInFlight.add(kid)
          // 立即落盘：提交后若页面刷新（HMR/手动刷新），回填的快照能挡住
          // 下一轮轮询对同一文件的重复提交（否则必撞后端 extractMu 409）
          saveFlightSnapshot()
          try {
            await extractFile(kid, scope, certType)
          } catch (err: any) {
            // 409：后端 extractMu 判定在途，保留 in-flight 由列表轮询终态回收，
            // 外层 catch 走 waitExtractSettled 跟随；其他真实失败删除 in-flight
            // 允许后续重试，避免残留永久卡死。
            if (!isExtractInProgress(err)) {
              sharedExtractInFlight.delete(kid)
              // 同步落盘：否则刷新后回填回旧快照，该文件会被误判为「在途」而无法重试
              saveFlightSnapshot()
            }
            throw err
          }
          // 成功入队（POST 200 不代表提取完成）：保留 in-flight，
          // 由列表轮询在 es 到 success/failed 终态时统一回收，
          // 避免下一轮轮询看到 es=processing 且不在 in-flight 重复提交 → 409。
        }
        t.status = 'success'
        t.progress = 100
      } catch (err: any) {
        // 兜底：即便共享防重仍撞上 409（如后端多实例/旧页面实例在途），
        // 不判失败——转等待终态跟随，数据实际仍由持锁请求完成。
        if (isExtractInProgress(err)) {
          const es = await waitExtractSettled(kid).catch(() => '')
          if (es === 'success') { t.status = 'success'; t.progress = 100; return }
          if (es === 'failed') { t.status = 'failed'; t.msg = '提取失败'; return }
        }
        t.status = 'failed'
        t.msg = err?.message || '提取失败'
      }
    })
    drainExtractQueue()
  } catch (err: any) {
    const code = err?.code ?? err?.error?.code ?? err?.data?.code
    const msg = err?.message || '上传失败'
    // 复用知识库重复文件机制：后端返回 duplicate_file（409）+ recovery 摘要。
    // 关键：不再把用户丢在一句无下一步操作的错误上，而是按 recovery 智能恢复：
    //   ① can_reextract——库中文件没有可用票据 → 自动把分类改为本次所选并重新提取；
    //   ② normal——库中文件已有正常票据 → 提示当前分类/开票日期 + 手动重新提取入口；
    //   ③ 无法判定（删除中/解析失败/非票据等）→ 明确说明原因，提示重新上传。
    if (code === 'duplicate_file' || err?.status === 409 || /already exists|文件重复|重复上传/i.test(msg)) {
      const recovery: any = err?.recovery || err?.data?.recovery || null
      // 优先用 recovery 里的 knowledge id；取不到再回落到"已存在文件"响应体
      const existingId: string = recovery?.knowledge_id
        || err?.data?.id || err?.data?.knowledge_id || ''
      // 第 117-B12.3 轮：发票遇重不再静默处理 —— 弹冲突选择框由用户决定「跳过 / 覆盖更新」。
      if (isInvoice.value) {
        enqueueConflict(t, recovery, existingId)
      } else {
        handleDuplicateUpload(t, recovery, existingId)
      }
    } else {
      t.status = 'failed'
      t.msg = msg
    }
  }
}

/**
 * 上传去重冲突的智能恢复。
 *
 * 设计原则（对应「知识库源文件 ↔ 发票列表 100% 对齐」铁律）：
 * 库里有文件却提取不出票据时，用户唯一自救路径是"重新提取"，而旧逻辑用
 * 「知识库中已有相同文件」把这条路堵死了，只能重传——而重传又被哈希锁拦住，
 * 形成死循环。这里直接复用同一个 knowledge，改分类 + 触发重新提取。
 */
async function handleDuplicateUpload(t: UpTask, recovery: any, existingId: string) {
  // 同样只读入队快照（详见 UpTask.targetCategory 的说明）
  const scope = t.targetScope
  const certType = t.targetCategory
  const reason: string = recovery?.reason || ''

  // ① 库中文件没有可用票据 → 自动改分类 + 重新提取
  if (recovery?.can_reextract) {
    t.status = 'extracting'
    t.progress = 40
    t.msg = '库中该文件未提取出票据，正在按当前分类重新提取'
    try {
      if (t.kid || existingId) {
        const kid = t.kid || existingId
        t.kid = kid
        // 先按本次所选分类归档，再触发提取（分类写进 fleet_cert_type）
        try {
          await updateKnowledgeMetadata(kid, certType
            ? { fleet_scope: scope, fleet_cert_type: certType }
            : { fleet_scope: scope })
        } catch { /* 打标失败由列表轮询兜底 */ }
        savePending(kid, scope, certType)
        if (!sharedExtractInFlight.has(kid)) {
          sharedExtractInFlight.add(kid)
          saveFlightSnapshot()
          await extractFile(kid, scope, certType)
          sharedExtractInFlight.delete(kid)
        }
      }
      t.status = 'recovered'
      t.msg = '已自动重新提取'
    } catch (e: any) {
      t.status = 'failed'
      t.msg = e?.message || '重新提取失败，请在列表中手动重试'
    }
    return
  }

  // ② 库中文件已有正常票据 → 提示当前分类/文件名/开票日期/所属期 + 手动重新提取入口
  // 第 117-B12.2 轮：重复提示必须给出「归属分类 + 文件名 + 开票日期/所属期」，
  // 否则用户只知道「重复」却不知道去哪找（幽灵重复的直接修复）。
  const cat = recovery?.category ? `分类：${recovery.category}` : ''
  const fname = recovery?.file_name ? `文件：${recovery.file_name}` : ''
  const date = recovery?.invoice_date ? `开票日期：${recovery.invoice_date}` : ''
  const period = recovery?.accounting_period ? `所属期：${recovery.accounting_period}` : ''
  const meta = [cat, fname, date, period].filter(Boolean).join('，')
  const count = Number(recovery?.invoice_count || 0)
  if (recovery?.normal) {
    t.status = 'duplicate'
    const head = count ? `知识库中已有相同文件（已提取 ${count} 张` : '知识库中已有相同文件（已提取'
    t.msg = `${head}${meta ? `，${meta}` : ''}），可在列表中查看或重新提取`
    if (existingId) savePending(existingId, scope, certType)
    return
  }

  // ③ 无法自动恢复：明确原因，不误导用户重传（重传仍会被哈希锁拦住）
  t.status = 'duplicate'
  t.msg = reason
    ? `知识库中已有相同文件（${reason}）`
    : '知识库中已有相同文件，请在列表中查看或删除后重试'
  if (existingId) savePending(existingId, scope, certType)
}

/**
 * 第 117-B12.3 轮：发票上传遇重冲突队列。
 *
 * 队列里每个条目对应一个命中重复的上传任务；弹窗一次处理队首，
 * 可勾选「同时应用到本批次其余 N 个冲突」一次性批量处理。
 * 处理动作：跳过（保留原记录 → 任务置 duplicate）或覆盖更新
 * （任务改为 upsert 重跑，后端原子覆盖同一条 knowledge，不产生双份、不留孤儿源文件）。
 */
interface ConflictItem {
  taskKey: string
  fileName: string
  existingFileName: string
  category: string
  invoiceDate: string
  period: string
  existingId: string
}
const conflictQueue = ref<ConflictItem[]>([])
const conflictApplyAll = ref(false)
const currentConflict = computed<ConflictItem | null>(() => conflictQueue.value[0] || null)
const conflictVisible = computed<boolean>(() => conflictQueue.value.length > 0)
const conflictHeader = computed(() => {
  const n = conflictQueue.value.length
  return n > 1 ? `检测到重复文件（共 ${n} 个待确认）` : '检测到重复文件'
})

function enqueueConflict(t: UpTask, recovery: any, existingId: string) {
  t.status = 'conflict'
  t.msg = '检测到重复文件，请在上方弹窗选择处理方式'
  if (existingId) t.kid = existingId
  conflictQueue.value = [...conflictQueue.value, {
    taskKey: t.key,
    fileName: t.name,
    existingFileName: String(recovery?.file_name || ''),
    category: String(recovery?.category || ''),
    invoiceDate: String(recovery?.invoice_date || ''),
    period: String(recovery?.accounting_period || ''),
    existingId,
  }]
  conflictApplyAll.value = false
}

/** 冲突摘要文案：归属分类 / 文件名 / 开票日期 / 所属期。 */
function conflictSummaryOf(item: ConflictItem): string {
  return [
    item.category ? `归属分类：${item.category}` : '',
    item.existingFileName ? `文件名：${item.existingFileName}` : '',
    item.invoiceDate ? `开票日期：${item.invoiceDate}` : '',
    item.period ? `所属期：${item.period}` : '',
  ].filter(Boolean).join('，')
}

/** 对单条冲突应用选择：skip = 保留原记录；overwrite = upsert 重跑覆盖。 */
function applyConflictChoice(item: ConflictItem, choice: 'skip' | 'overwrite') {
  const t = tasks.value.find((x) => x.key === item.taskKey)
  if (!t) return
  if (choice === 'skip') {
    t.status = 'duplicate'
    const meta = conflictSummaryOf(item)
    t.msg = `已跳过重复文件${meta ? `（${meta}）` : ''}，保留原记录`
    if (item.existingId) savePending(item.existingId, t.targetScope, t.targetCategory)
    return
  }
  t.uploadMode = 'upsert'
  t.status = 'queued'
  t.progress = 0
  t.msg = ''
  void runTask(t)
}

function resolveConflict(choice: 'skip' | 'overwrite') {
  const cur = conflictQueue.value[0]
  if (!cur) return
  const all = conflictApplyAll.value ? [...conflictQueue.value] : [cur]
  conflictQueue.value = conflictApplyAll.value ? [] : conflictQueue.value.slice(1)
  conflictApplyAll.value = false
  for (const item of all) applyConflictChoice(item, choice)
}

/** 用户直接关闭冲突框（含点遮罩）：按「跳过（保留原记录）」处理剩余全部冲突。 */
function skipAllConflicts() {
  if (!conflictQueue.value.length) return
  const all = [...conflictQueue.value]
  conflictQueue.value = []
  conflictApplyAll.value = false
  for (const item of all) applyConflictChoice(item, 'skip')
}

function drainExtractQueue() {
  if (extractWorkerRunning) return
  const next = extractQueue.shift()
  if (!next) return
  extractWorkerRunning = true
  void next().finally(() => {
    extractWorkerRunning = false
    drainExtractQueue()
  })
}

async function extractFile(kid: string, scope: string, certType: string) {
  // 账单专用通道：分类决定管线（光伏账单 → extract-solar-bill，其余 → extract-utility-bill）。
  // 不能靠 scope 推断：市电与光伏共用一个知识库，「按库选接口」必然二选一错一半。
  if (props.extractMode === 'energy-bill') {
    if (/光伏/.test(certType)) {
      await extractSolarBill(props.kbId, kid)
    } else {
      await extractUtilityBill(props.kbId, kid)
    }
    return
  }
  const body: { scope: string; cert_type?: string; record_type?: string } = certType
    ? { scope, cert_type: certType }
    : { scope }
  if (props.extractRecordType) body.record_type = props.extractRecordType
  if (scopeDesc.value?.api.extract === 'business') {
    await extractBusinessDocument(props.kbId, kid, body)
  } else {
    await extractFleetDocument(props.kbId, kid, body)
  }
}

// 等待后端提取状态落终态（供共享防重分支跟随在途请求）：
// 轮询 getKnowledgeDetails 直到 custom_metadata.extract_status 为 success/failed；
// 3 分钟超时兜底，避免与后端模型调用时长脱节导致死等。
const waitExtractSettled = async (kid: string, timeoutMs = 180000): Promise<string> => {
  const start = Date.now()
  for (;;) {
    const kd: any = await getKnowledgeDetails(kid)
    const info = kd?.data || kd
    let meta = info?.custom_metadata || {}
    if (meta && meta.custom_metadata && typeof meta.custom_metadata === 'object' && Object.keys(meta).length === 1) meta = meta.custom_metadata
    const es = meta?.extract_status || ''
    if (es === 'success') return 'success'
    if (es === 'failed') return 'failed'
    if (Date.now() - start > timeoutMs) return 'timeout'
    await sleep(2000)
  }
}

function sleep(ms: number) { return new Promise((r) => setTimeout(r, ms)) }

/**
 * 默认选中分类。
 *
 * 两条约束必须同时成立，否则 t-select 会显示空白（真机：光伏账单上传窗口
 * 分类是空的，因为选项 value 是裸 `光伏账单`，而这里硬拼成了 `solar__光伏账单`）：
 *   ① 优先在 `typeOptions` 里精确匹配（裸值 或 `scope__name` 复合值都算命中）；
 *   ② 都不命中时才按 scope 拼复合值兜底。
 */
function resolveDefaultType(): string {
  const want = String(props.defaultType || '').trim()
  if (!want) return ''
  const opts = typeOptions.value || []
  // ① 精确命中（父级直接用复合值）
  if (opts.some((o: any) => String(o?.value) === want)) return want
  // ② 命中复合值的名字段（父级给裸名、选项是复合值）
  const byName = opts.find((o: any) => String(o?.value || '').split('__').slice(1).join('__') === want)
  if (byName) return String((byName as any).value)
  // ③ 命中选项 label（父级给中文名、选项 value 是别的）
  const byLabel = opts.find((o: any) => String(o?.label) === want)
  if (byLabel) return String((byLabel as any).value)
  // ④ 兜底：父级给了复合值就原样用，否则按 scope 拼
  return want.includes('__') ? want : `${props.scope}__${want}`
}

/**
 * 任务是否仍在进行中（未到终态）。
 *
 * 第 104 轮：终态判定改为「**非**在途」，而不是逐个列举 success/failed/
 * duplicate/recovered。旧写法每加一种终态（如 recovered）就要记得同步一处，
 * 漏一处就会让那类任务永远留在列表里 —— 用户看到「提取完成」重开弹窗还在，
 * 以为文件又被传了一遍。
 */
const inFlight = (t: UpTask) => t.status === 'queued' || t.status === 'uploading'
  || t.status === 'parsing' || t.status === 'extracting' || t.status === 'conflict'

/**
 * 清除所有已结束的任务，只保留在途任务继续显示进度。
 *
 * 关闭与打开**两侧都调用**（幂等）：只在打开时清理时，一旦某条关闭路径没走到
 * （自动关闭 / 点遮罩 / Esc / 父级直接改 visible），残留就跨会话留下来了；
 * 关闭时清一次，重开时再兜一次，任何路径都不会漏。
 */
function clearFinishedTasks() {
  const next = tasks.value.filter(inFlight)
  if (next.length === tasks.value.length) return
  tasks.value = next
  emitProgress()
}

// 打开时：车队按当前筛选证照类型默认选中（防漏选）；发票 scope 类型必须手动选择（防误分类），不自动注入
watch(() => props.visible, (v) => {
  // 第 103 轮引入、第 104 轮加固：**每次打开**都先清掉上一批已结束的条目。
  // 旧的清理只挂在 onClose（用户点右上角关闭）上 —— 父级把 visible 置 false
  // （上传完成自动关闭、Esc、点遮罩）都不会走到那里，再打开时上一批的
  // 「提取完成」仍挂在列表里。
  if (v) clearFinishedTasks()
  if (v && !selectedType.value && props.defaultType && (!isInvoice.value || props.lockType)) {
    selectedType.value = resolveDefaultType()
  }
  // 剪贴板粘贴：弹窗打开时挂载全局 paste 监听（支持粘贴图片/文件直接入队）
  if (v) {
    document.addEventListener('paste', onGlobalPaste)
  } else {
    document.removeEventListener('paste', onGlobalPaste)
    skipAllConflicts()
  }
})

// 锁定模式下用户在页面切换子标签 → 归属跟着换（弹窗可能还开着）
watch(() => props.defaultType, (v) => {
  if (props.lockType && v) selectedType.value = resolveDefaultType()
})

// 剪贴板粘贴入口：从 clipboardData 提取图片/文件（截图粘贴上传）
function onGlobalPaste(e: ClipboardEvent) {
  const files = e.clipboardData?.files
  if (!files || !files.length) return
  addFiles(Array.from(files))
}

onBeforeUnmount(() => {
  // 组件常驻：关闭弹窗不销毁任务，任务在后台继续执行
  document.removeEventListener('paste', onGlobalPaste)
  if (autoCloseTimer) clearTimeout(autoCloseTimer)
})
</script>

<style lang="less" scoped>
.fu-body {
  padding: 4px 2px 0;
}

.fu-type-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 14px;

  /* 必填星号：替代整句「必须选择证照类型…」解释文案（第 80 轮） */
  .fu-required {
    font-style: normal;
    color: var(--td-error-color);
    margin-right: 2px;
  }
  .fu-type-label {
    font-size: 13px;
    color: var(--td-text-color-primary);
    white-space: nowrap;
  }

}

.fu-target-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 14px;
  font-size: 13px;
}
.fu-target-label { color: var(--td-text-color-secondary); }
.fu-target-value {
  padding: 2px 10px;
  border-radius: 4px;
  background: var(--td-brand-color-light);
  color: var(--td-brand-color);
  font-weight: 500;
}

/* 第 117-B12.3 轮：遇重冲突选择框（高于上传弹窗层级）。
   与中台其它确认框同款克制排版：纯文本行 + 1px 描边，无阴影/渐变。 */
.fu-conflict { display: flex; flex-direction: column; gap: 12px; }
.fu-conflict-lead { font-size: var(--td-font-size-body-medium); color: var(--td-text-color-primary); word-break: break-all; }
.fu-conflict-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--td-component-border);
  border-radius: var(--td-radius-medium);
  background: var(--td-bg-color-secondarycontainer);
}
.fu-conflict-row { display: flex; align-items: flex-start; gap: 8px; font-size: var(--app-text-md); }
.fu-conflict-k { flex: 0 0 auto; width: 64px; color: var(--td-text-color-secondary); }
.fu-conflict-v { flex: 1 1 auto; min-width: 0; color: var(--td-text-color-primary); word-break: break-all; }
.fu-conflict-apply { font-size: var(--app-text-md); }
.fu-conflict-foot { display: flex; justify-content: flex-end; gap: 8px; }

.fu-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 120px;
  border: 1px dashed var(--td-component-border);
  border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer);
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s;
  margin-bottom: 14px;

  &:hover,
  &--over {
    border-color: var(--td-brand-color);
    background: var(--td-brand-color-light);
  }

  .fu-drop-icon {
    color: var(--td-brand-color);
  }

  .fu-drop-title {
    font-size: 13px;
    color: var(--td-text-color-primary);
  }

  .fu-drop-sub {
    font-size: 12px;
    color: var(--td-text-color-placeholder);
  }
}

.fu-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 280px;
  overflow-y: auto;
  margin-bottom: 14px;
}

.fu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--td-component-border);
  border-radius: 6px;
  background: var(--td-bg-color-container);

  &--failed {
    border-color: var(--td-error-color-2);
  }

  .fu-item-icon {
    flex: none;
  }

  .fu-item-main {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .fu-item-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .fu-item-name {
    font-size: 13px;
    color: var(--td-text-color-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .fu-item-size {
    flex: none;
    font-size: 12px;
    color: var(--td-text-color-placeholder);
  }

  .fu-item-progress {
    display: flex;
    align-items: center;
    gap: 8px;

    :deep(.t-progress) {
      flex: 1;
    }

    .fu-item-label {
      flex: none;
      width: 84px;
      font-size: 12px;
      color: var(--td-text-color-secondary);
    }

    .fu-item-status {
      font-size: 12px;

      &--ok { color: var(--td-success-color); }
      &--dup { color: var(--td-warning-color); }
      &--err { color: var(--td-error-color); }
    }
  }

  // 删除（×）按钮：默认隐藏，悬浮任务行时显示；点击即删无需确认
  .fu-item-del {
    flex: none;
    opacity: 0;
    color: var(--td-text-color-placeholder);
    transition: opacity 0.2s ease;

    &:hover {
      color: var(--td-error-color);
    }
  }

  &:hover .fu-item-del,
  .fu-item-del:focus-visible {
    opacity: 1;
  }
}

.fu-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;

  .fu-footer-tip {
    flex: 1;
    font-size: 12px;
    color: var(--td-text-color-placeholder);
  }
}
</style>
