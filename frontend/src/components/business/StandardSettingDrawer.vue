<template>
  <SettingDrawer
    v-model:visible="drawerVisible"
    :title="title"
    :width="drawerWidth"
    :storage-key="storageKey"
    :pref-key="prefKey"
    destroy-on-close
    handle-variant="da"
    cancel-text="取消"
    confirm-text="保存"
    class="standard-settings-drawer"
    @cancel="onFooterCancel"
    @confirm="onFooterConfirm"
  >
    <!-- 第 54 轮：单分类直出。只有一个分类时不再套 Tab 骨架 ——
         打开设置要直接看到「字段名 | 数据类型 | 列宽 | 默认表头 | 启用 | 操作」，
         而不是先看到一枚孤零零的「字段设置」Tab。
         第 57 轮：singleCategory 走同一容器，但用常规（能耗同款）样式，
         只隐藏分类表 / 新增分组，不再叠加 direct 的白底紧凑覆盖。 -->
    <!-- 第 82 轮：车辆档案 / 维保记录 的证照与「提取规则」改为**下划线平级标签**，
         与「设置 · 能耗」100% 同款（t-tabs）。旧实现用 default-filled 单选按钮组，
         视觉上是一排绿块，与能耗中台割裂；用户明确要求统一到中台样式。
         证照名与「提取规则」都是同级 tab，「+ 新增证照」放在标签条右侧。 -->
    <!-- 第 86 轮：活体 Demo / 只读演示可直接接管内容区（避免拉起分类请求）。
         业务页面不得使用该插槽绕过 FleetCertPanel 的六同步链路。 -->
    <slot v-if="$slots.content" name="content" />
    <t-tabs v-else-if="flatCertTabs" v-model="certTab" data-cert-flat-tabs
      class="standard-settings-tabs flat-cert-underline"
      :lazy-load="true" @change="onCertTabChange">
      <t-tab-panel v-for="n in certNames" :key="n" :value="n" :label="n">
        <FleetCertPanel :scope="scope" :kb-id="kbId || ''" :initial-category="n"
          direct show-category-name :insurance-tabs="n === '保险单'"
          :show-extract-rule="showExtractRule"
          :hide-group-tabs="hideGroupTabs" drawer-managed @category-change="onCategoryChange" />
      </t-tab-panel>
      <t-tab-panel v-if="!showExtractRule" value="__rules__" label="提取规则">
        <ExtractRulePanel ref="extractRef" :scope="scope" :kb-name="kbName"
          :kb-id="kbId || ''" :active-category="lastCert" :active="certTab === '__rules__'" embedded />
      </t-tab-panel>
      <template #action>
        <div class="flat-cert-add">
          <t-input v-if="addCertVisible" v-model="newCertName" size="small" placeholder="证照名称"
            class="flat-cert-add-input" @enter="createCert" />
          <t-button variant="text" size="small" @click="toggleAddCert">{{ addCertVisible ? '取消' : '新增证照' }}</t-button>
        </div>
      </template>
    </t-tabs>
    <div v-else-if="direct || singleCategory" :class="direct ? 'standard-settings-direct' : 'standard-settings-single'">
      <FleetCertPanel ref="panelRef" :scope="scope" :kb-id="kbId || ''" :initial-category="initialCategory"
      :initial-group="initialGroup"
        :direct="direct" :single-category="singleCategory"
        :show-extract-rule="showExtractRule"
        :show-category-name="showCategoryName"
        :hide-group-tabs="hideGroupTabs" :ref-source-scope="refSourceScope" :ref-categories="refCategories"
        :ref-sources="refSources" :insurance-tabs="insuranceTabs" drawer-managed
        @category-change="onCategoryChange" />
    </div>
    <t-tabs v-else v-model="activeTab" class="standard-settings-tabs" :lazy-load="false" @change="onTabChange">
      <t-tab-panel value="fields" :label="fieldsTabLabel">
        <FleetCertPanel ref="panelRef" :scope="scope" :kb-id="kbId || ''" :initial-category="initialCategory"
      :initial-group="initialGroup"
          :show-extract-rule="showExtractRule"
          :hide-group-tabs="hideGroupTabs" :ref-source-scope="refSourceScope" :ref-categories="refCategories"
          :ref-sources="refSources" :insurance-tabs="insuranceTabs" drawer-managed
          @category-change="onCategoryChange" />
      </t-tab-panel>
      <t-tab-panel v-if="showRulesTab && !showExtractRule" value="rules" label="提取规则">
        <!-- active-category 是「唯一定位源」：规则面板打开时就按字段定义里选中的
             分类初始化，不再自己挑第一个再被父级纠正（真机上表现为下拉先闪
             「车辆登记证书」再跳到「道路运输经营许可证」）。 -->
        <ExtractRulePanel ref="extractRef" :scope="scope" :kb-name="kbName" :kb-id="kbId || ''"
          :active-category="currentCategory" :active="activeTab === 'rules'" />
      </t-tab-panel>
      <!-- 业务专属设置 Tab：能耗的「光伏设置 / 表计设置 / 清单设置」由页面按当前卡片注入。
           工具栏只留一个「设置」按钮，专属面板在这里与字段定义同抽屉共存。 -->
      <t-tab-panel v-if="extraTabLabel" :value="extraTabValue" :label="extraTabLabel">
        <slot name="extra-tab" />
      </t-tab-panel>
    </t-tabs>
  </SettingDrawer>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, watch, onMounted, onUnmounted } from 'vue'
import SettingDrawer from '@/components/settings/SettingDrawer.vue'
import FleetCertPanel from '@/views/dailyAffairs/FleetCertPanel.vue'
import ExtractRulePanel from '@/views/dailyAffairs/ExtractRulePanel.vue'
import { listFleetCategories, createFleetCategory } from '@/api/fleet'

// 标准设置抽屉（中台统一组件）：
// 「字段定义 / 提取规则」双 Tab 规范，复刻自 InvoiceSettingsDrawer ——
// 集成全局 SettingDrawer 底座 + 生命周期管理（切到提取规则 Tab 时 refresh、
// fleet-categories-changed 全局事件同步）。
//
// scope 参数化后，车队/合同/能耗等模块均可复用同一套双 Tab 骨架。
const props = withDefaults(defineProps<{
  visible: boolean
  kbId?: string
  /**
   * 字段配置的作用域。
   *
   * `invoice-history`（第 97 轮）：发票「历史记录」列表的字段配置 —— 它不是发票分类，
   * 而是已上传文件台账（文件 / 归属分类 / 解析状态 / 提取状态 / 上传时间），
   * 单独一个 scope 才能既复用本抽屉的六同步与实时列宽预览，又不污染发票分类选择。
   */
  scope?: '' | 'vehicle' | 'invoice' | 'invoice-history' | 'driver' | 'maintain' | 'contract' | 'regulation' | 'award_punish' | 'energy' | 'tire' | 'inspection' | 'fleet-cost' | 'hr-roster' | 'hr-resign' | 'hr-contract' | 'hr-social' | 'hr-fund' | 'hr-dorm'
  /** 打开时自动展开的分类名（能耗：当前卡片对应的分类）。 */
  initialCategory?: string
  /** 第 61 轮：透传给 FleetCertPanel 的默认胶囊分组。 */
  initialGroup?: string
  /**
   * 允许配置「提取规则」的分类白名单（空 = 全部允许）。
   *
   * 能耗的电费核算 / 水费核算 / 气费核算 / 费用清单是**计算表**：
   * 起度、止度、倍率、分摊比例这些值由录入与公式得出，不存在"从文件提取某一列"。
   * 给它们露出规则页，用户会配一堆永远不会被消费的 Prompt。
   */
  ruleCategories?: string[]
  kbName?: string
  title?: string
  storageKey?: string
  /**
   * 第 100 轮：抽屉宽度的后端偏好键（`ui_prefs` 里的 key）。
   * 传空串 = 只写 localStorage（上游页面行为不变）。
   */
  prefKey?: string
  /** 「字段定义」Tab 的标题（人事模块叫「字段设置」，默认仍是「字段定义」）。 */
  fieldsTabLabel?: string
  /** 业务专属设置 Tab 的标题（空 = 不渲染该 Tab，如能耗的「光伏设置 / 表计设置 / 清单设置」）。 */
  extraTabLabel?: string
  /** 业务专属设置 Tab 的 value，默认 extra。 */
  extraTabValue?: string
  /**
   * 是否展示「提取规则」Tab（默认展示）。
   *
   * 第 44 轮：纯手工录入模块（轮胎/年检/成本 7 项）根本没有上传解析链路，
   * 露出的规则页只能配出一堆永远不会被消费的 Prompt。给它们传 false 即可。
   * 与 ruleCategories 是「与」关系：两者都允许才显示。
   */
  showRules?: boolean
  /**
   * 第 52 轮：花名册字段配置取消胶囊分组，字段按 group 顺序合并为单一连续列表。
   * 底层 group 属性仍保留，供编辑抽屉按 6 组分块展示。
   */
  hideGroupTabs?: boolean
  /** 第 76 轮：保险单字段配置的 3 标签模式（交强险 / 商业险 / 险种类别）。 */
  insuranceTabs?: boolean
  /**
   * 第 85 轮：提取规则合并进字段行（不再有独立「提取规则」标签页）。
   *
   * 字段行内直接配置正则兜底，内容顶部留「高级模式 + 测试」；
   * 点底部唯一「保存」一次性落库字段配置 + 提取规则 + 高级 Prompt。
   */
  showExtractRule?: boolean
  /**
   * 第 98 轮：内容区由 `#content` 插槽接管时，底栏「保存」需要回调到插槽组件的
   * 提交方法（插槽内没有 FleetCertPanel 的 panelRef）。
   * 传入该组件实例后，底栏保存会先 `await contentRef.saveAll()`，
   * 返回 false 或抛错则不关抽屉（保持草稿，让用户修正）。
   */
  contentRef?: any
  /** 直出模式下仍显示「证照名称 / 分类名」输入（车队一卡一设改名用）。 */
  showCategoryName?: boolean
  /**
   * 第 77 轮：车辆档案设置 —— 顶部横向平级展示「各证照 + 提取规则」。
   * 取消「字段定义 → 公司证照 二级表格」外壳，点证照名直接切换编辑。
   */
  flatCertTabs?: boolean
  /** 跨模块引用候选来源的 scope（如离职/合同引用花名册时传 'hr-roster'）。 */
  refSourceScope?: string
  /** 跨模块引用候选分类名；为空时用来源 scope 下的全部分类。 */
  refCategories?: string[]
  /** 第 53 轮：多 scope 候选源（人事 5 个列表互引）。 */
  refSources?: Array<{ scope: string; category: string }>
  /**
   * 第 54 轮：单分类页面直出字段列表（隐藏 Tab 骨架、分类表格与新增按钮）。
   * 适用：人事 5 个列表、轮胎 / 年检 / 成本管理等只有 1 个分类的 scope。
   */
  direct?: boolean
  /**
   * 第 57 轮：单分类精简模式（人事专用）。
   *
   * 与 direct 一样不套 Tab 骨架，但保留「设置·能耗」同款的分组胶囊、字段配置头
   * 与字段行样式，只隐藏多分类表与 `+` 新增分组。
   */
  singleCategory?: boolean
}>(), {
  scope: 'invoice',
  initialCategory: '',
  ruleCategories: () => [],
  kbName: '日常事务-发票',
  title: '发票设置',
  fieldsTabLabel: '字段定义',
  storageKey: 'weknora-invoice-settings-drawer-width',
  prefKey: '',
  extraTabLabel: '',
  extraTabValue: 'extra',
  showRules: true,
  hideGroupTabs: false,
  refSourceScope: '',
  refCategories: () => [],
  refSources: () => [],
  direct: false,
  singleCategory: false,
  flatCertTabs: false,
  showExtractRule: false,
  showCategoryName: false,
  contentRef: null,
})

const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'saved'): void
}>()

// v-model 桥接：props 不可写，经 computed 转发 update:visible
const drawerVisible = computed({
  get: () => props.visible,
  set: (v: boolean) => emit('update:visible', v),
})

const activeTab = ref('fields')
const extractRef = ref()

/** 第 85 轮：规则合入字段行后多一列「提取规则」，抽屉放宽到 1000px。
 *  第 98 轮：插槽接管内容区（发票一卡一设）时同样需要宽度，取 1000px。 */
const drawerWidth = computed(() =>
  (props.showExtractRule || props.contentRef ? 'min(1000px, 96vw)' : 'min(760px, 95vw)'))

// 当前正在编辑的分类：进入抽屉时取 initialCategory，之后由 FleetCertPanel 广播
const currentCategory = ref('')
watch(() => props.initialCategory, (v) => { currentCategory.value = String(v || '') }, { immediate: true })
function onCategoryChange(name: string) { currentCategory.value = String(name || '') }

// 提取规则 Tab 是否可见：先看业务开关（纯手工模块关掉），再看分类白名单
// （白名单为空 = 全部可见，发票/合同等不受影响）
const showRulesTab = computed(() => {
  if (!props.showRules) return false
  const allow = props.ruleCategories || []
  if (!allow.length) return true
  const cur = currentCategory.value.trim()
  if (!cur) return true
  return allow.includes(cur)
})
// 白名单之外的分类被选中时，正停在规则页会看到一片空白 → 自动切回字段定义
watch(showRulesTab, (ok) => { if (!ok && activeTab.value === 'rules') activeTab.value = 'fields' })
// 专属设置 Tab 随当前卡片存在/消失：停在专属页时切卡，抽屉要回到字段定义，
// 否则会停在一个已经不存在的面板上（TDesign 会把内容区渲染成空白）。
watch(() => props.extraTabLabel, (label) => {
  if (!label && activeTab.value === props.extraTabValue) activeTab.value = 'fields'
})
// 每次打开从「字段定义」开始：上一次停在表计设置，关掉再开别的分类会看不到字段表。
watch(() => props.visible, (v) => { if (v) activeTab.value = 'fields' })

function onTabChange(val: string | number) {
  if (activeTab.value === 'rules') rulesVisited.value = true
  if (val !== 'rules') return
  extractRef.value?.refresh()
  // 跟随「字段定义」里选中的分类：在「光伏账单」的字段页切到提取规则，
  // 期望看到的就是光伏账单的规则，而不是下拉里排第一的市电账单（真机踩过）。
  const cur = currentCategory.value.trim()
  if (cur) nextTick(() => extractRef.value?.focusCertType?.({ certType: cur }))
}

// goRules 切到「提取规则」Tab 并聚焦到指定分类。
// 暴露给父组件用：发票页等可在保存后由外部直接驱动这段联动。
// 第 76 轮：样票缓存链路随「用样票生成字段」一并下线，这里只保留分类定位。
function goRules(payload?: { certType: string }) {
  activeTab.value = 'rules'
  nextTick(() => extractRef.value?.focusCertType?.(payload))
}
defineExpose({ goRules })

/** 第 72 轮：设置抽屉底部的「保存 / 取消」都是**关闭抽屉**，区别只在草稿处置。 */
const panelRef = ref<any>(null)

// ---- 第 77 轮：车辆档案横向证照标签 ----
const certNames = ref<string[]>([])
const certTab = ref('')
/** 最近一次选中的证照（切到「提取规则」时规则面板要停在该证照上）。 */
const lastCert = ref('')
const addCertVisible = ref(false)
const newCertName = ref('')

async function loadCertNames() {
  if (!props.flatCertTabs) return
  try {
    const res: any = await listFleetCategories({ scope: props.scope })
    const list = (Array.isArray(res?.data) ? res.data : []).filter((c: any) => c && c.enabled !== false)
    certNames.value = list.map((c: any) => String(c.name || '')).filter(Boolean)
    const want = String(props.initialCategory || '').trim()
    if (want && certNames.value.includes(want)) {
      certTab.value = want
    } else if (!certNames.value.includes(certTab.value)) {
      certTab.value = certNames.value[0] || ''
    }
    lastCert.value = certTab.value
  } catch { certNames.value = [] }
}
function onCertTabChange(v: any) {
  const next = String(v || '')
  if (next && next !== '__rules__') lastCert.value = next
  if (next === '__rules__') rulesVisited.value = true
}
function toggleAddCert() {
  addCertVisible.value = !addCertVisible.value
  newCertName.value = ''
}
async function createCert() {
  const name = newCertName.value.trim()
  if (!name) return
  if (certNames.value.includes(name)) { addCertVisible.value = false; return }
  try {
    await createFleetCategory({ scope: props.scope, name, subs: [], enabled: true })
    addCertVisible.value = false
    newCertName.value = ''
    await loadCertNames()
    certTab.value = name
    lastCert.value = name
    emit('saved')
  } catch { /* 面板/接口各自提示 */ }
}

watch(() => props.visible, (v) => { if (v) { certTab.value = ''; lastCert.value = ''; void loadCertNames() } }, { immediate: true })

/**
 * 保存：先提交行内草稿（新增字段 / 正在编辑的字段），成功后再关抽屉。
 *
 * 旧实现把 footer 整个隐藏（`hide-footer`），用户只能在行内点小号「保存」；
 * 一旦有人点了**行内的「取消」**，视觉上什么都没变（抽屉还在、草稿清掉），
 * 很容易被当成「点了取消但留了个空壳」。现在抽屉有明确的底部操作栏，
 * 语义与「字段定义」Tab 一致。
 */
async function onFooterConfirm() {
  try {
    // 第 77 轮：跨标签统一提交 —— 字段草稿 + 已访问过的提取规则草稿一次落库。
    // 用户在两个标签之间来回配置，点一次「保存」必须全部生效。
    if (certTab.value !== '__rules__') await panelRef.value?.commitPendingEdit?.()
    if (rulesVisited.value && (certTab.value === '__rules__' || props.flatCertTabs)) await extractRef.value?.save?.()
    // 第 98 轮：内容区由插槽接管（发票一卡一设）时，保存委托给插槽组件。
    // 返回 false = 校验失败/写库失败，抽屉保持打开让用户修正。
    if (props.contentRef?.saveAll) {
      const ok = await props.contentRef.saveAll()
      if (ok === false) return
    }
  } catch {
    // 提交失败由面板自己提示（校验错误），抽屉保持打开让用户修正
    return
  }
  // 第 87 轮：保存成功对外广播（活体 Demo 用它把字段配置同步到内存表格；
  // 业务侧已有的 @saved 只会多一次幂等刷新，无副作用）。
  emit('saved')
  emit('update:visible', false)
}

/** 取消：丢弃行内草稿并关闭抽屉（不改任何已落库的配置）。 */
function onFooterCancel() {
  panelRef.value?.discardPendingEdit?.()
  emit('update:visible', false)
}

/** 是否访问过「提取规则」标签：没访问过就没有草稿，不触发多余写库。 */
const rulesVisited = ref(false)

// FleetCertPanel 保存分类/字段后派发全局事件：刷新列表列定义与提取规则面板
function onCategoriesChanged() {
  emit('saved')
  extractRef.value?.refresh()
}
onMounted(() => window.addEventListener('fleet-categories-changed', onCategoriesChanged))
onUnmounted(() => window.removeEventListener('fleet-categories-changed', onCategoriesChanged))
</script>

<style lang="less" scoped>
/**
 * 第 68 轮：设置抽屉最窄态下限。
 *
 * 字段配置行固定占「拖动 24 + 字段名 120 + 类型 108 + 列宽 58 + 默认 56 +
 * 启用 60 + 操作 68 + 6×8 间距」≈ 542px；抽屉再窄，「数据类型」就会退化成
 * 「单行...」。这里把内容区下限钉在 680px（小屏按 95vw 收缩），
 * 同时禁止横向滚动。
 */
/* 第 82 轮：证照标签改为下划线平级标签（与「设置 · 能耗」同款 t-tabs）。
   旧的 .flat-cert-tabs 绿块外壳已删除 —— 它是「私造字段设置页」的视觉来源。
   标签条需要横向可滚：证照多时（车辆档案 8+ 个）不能换行把内容挤下去。 */
.flat-cert-underline {
  :deep(.t-tabs__nav-wrap) { flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden; }
  :deep(.t-tabs__nav-item) { white-space: nowrap; flex-shrink: 0; }
  :deep(.t-tabs__operations) { flex: 0 0 auto; margin-left: 8px; }
}
.flat-cert-add { display: flex; align-items: center; gap: 6px; flex: 0 0 auto; }
.flat-cert-add-input { width: 140px; }

.standard-settings-drawer :deep(.t-drawer__body) {
  overflow-x: hidden;
}
.standard-settings-direct {
  height: 100%;
  overflow: auto;
  padding-top: 4px;
}
/* 第 57 轮：单分类精简模式。绝不再叠 height:100% + overflow:auto
   （高度解析成 auto 后滚动无效，sticky 也会以抽屉 body 为 scrollport），
   纵向滚动统一交给 SettingDrawer 的 .t-drawer__body。 */
.standard-settings-single {
  padding-top: 4px;
}
.standard-settings-tabs {
  height: 100%;
  display: flex;
  flex-direction: column;
  :deep(.t-tabs__content) {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding-top: 16px;
  }
}
</style>

<style lang="less">
/**
 * 第 68 轮：设置抽屉最窄态下限（**非 scoped** —— t-drawer 是 teleport 出去的组件，
 * scoped 选择器带的 data-v 命中不到内部节点）。
 *
 * 字段配置行固定占「拖动 24 + 字段名 120 + 类型 108 + 列宽 58 + 默认 56 + 启用 60 +
 * 操作 68 + 6×8 间距」≈ 542px；抽屉再窄，「数据类型」就会退化成「单行...」。
 */
.standard-settings-drawer .t-drawer__content-wrapper,
.standard-settings-drawer.t-drawer__content-wrapper {
  min-width: min(680px, 95vw);
}
</style>
