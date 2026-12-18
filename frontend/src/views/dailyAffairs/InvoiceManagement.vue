<template>
  <div class="invoice-management-container biz-page">
    <!-- 顶部：标题 + 上传按钮（唯一上传入口） -->
    <StandardPageHeader title="发票管理" subtitle="发票档案自动归档" />

    <!-- 加载中 -->
    <div v-if="loading && !kbId" class="loading-area">
      <!-- 模块初始化加载：与上游项目完全一致（small、无文字、父容器居中） -->
      <t-loading size="small" />
    </div>

    <!-- KB 不存在：空状态 -->
    <BusinessEmptyState v-else-if="!kbId" icon="file"
      description="尚未创建「日常事务-发票」知识库"
      action-text="创建发票知识库" @action="wizardVisible = true" />

    <!-- KB 存在：主界面 -->
    <div v-else class="invoice-main biz-main">
      <!-- 概览紧凑卡（中台 DashboardKpiGroup 组件，type-card 范式） -->
      <!-- 第 99 轮：动态自定义卡片。
           ① 新增入口改为**常驻轻量虚线卡**（与 KPI 卡同高同圆角），点击展开内联输入，
              回车/失焦保存、Esc 取消 —— 废除第 98 轮「悬停 3 秒突然冒出巨大虚线框」；
           ② 非内置卡在右上角提供悬浮操作组（改名 + 删除），比长按更易发现；
              长按仍保留为兼容入口。 -->
      <div class="overview-group">
        <!-- 第 107 轮：`loading` 只在**连卡片结构都没有**时才为真。
             旧写法 `:loading="!cardsReady"` 会在接口返回前渲染骨架（5 个无文字的
             灰色方块），标题完全不可见。现在 store 初值已由本地缓存/兜底四卡填充，
             卡片结构立即可用，只有**计数**等接口 —— 不该再退回骨架。 -->
        <DashboardKpiGroup ref="kpiGroupRef" :loading="!cardsReady && !invoiceCards.length" :cards="overviewCards" :active-type="activeCard"
          :long-press-ms="3000" :hover-reveal-ms="CARD_HOVER_REVEAL_MS"
          :pinned-key="deleteCardVisible ? String(deleteCardTarget?.key || '') : ''"
          @card-click="onOverviewCardClick" @card-long-press="onCardLongPress">
          <template #card-overlay="{ card, hoverRevealed }">
            <!-- 悬浮操作组：仅自定义卡（内置卡不可改名/删除）。
                 第 104 轮：**不再一移入就浮现** —— 只有指针持续悬停满 3 秒
                 （hoverRevealed）或该卡的删除气泡正打开时才显示。
                 第 107 轮：显隐条件直接判 `deleteCardTarget?.key === card.key`，
                 **不再依赖 `pinnedKey` 这个下一帧才到的 prop**。
                 历史根因：点删除后指针移向气泡会先触发 pointerleave，
                 那一帧里 hoverRevealedKey 已清空、pinnedKey 还没到，
                 `isHoverRevealed()` 返回 false → 操作组被 v-if 卸载 → 锚点消失
                 → 气泡一闪而逝。直接判本地 target 就没有这个时间差。 -->
            <div v-if="!card.builtin && (hoverRevealed || deleteCardTarget?.key === card.key)"
              class="card-hover-ops" data-card-hover-ops @click.stop>
              <button type="button" class="card-op-btn" data-card-rename-btn
                :title="`修改「${card.label}」名称`" @click.stop="startRenameCard(card)">
                <t-icon name="edit" size="12px" />
              </button>
              <!-- 第 109 轮：删除改走**页面级 t-dialog**，彻底摘掉挂在悬停角标上的
                   Popper 气泡。历史三代问题（107 的 guard 窗口、106 的 pinCard、
                   更早的 hoverRevealed 竞态）根子都在「确认层依附于会随 hover
                   显示/隐藏的锚点」：指针一移向气泡，操作组就可能被卸载。
                   独立弹窗挂载在页面级，与卡片 hover / 滚轮 / 切卡完全无关。
                   按钮仍保留 stop 语义：点击不切卡、不冒泡。 -->
              <button type="button" class="card-op-btn is-danger" data-card-delete
                :title="`删除「${card.label}」`"
                @mousedown.stop @click.stop.prevent="askDeleteCard(card)">
                <t-icon name="delete" size="12px" />
              </button>
            </div>
            <!-- 改名态：整卡遮罩 + 行内输入。失焦 / 回车保存并退出，Esc 取消。
                 两个事件都 .stop：避免冒泡到卡片触发切卡。 -->
            <div v-if="editingCardKey === card.key" class="card-edit-mask" data-card-edit-mask
              @click.stop @pointerdown.stop>
              <t-input :ref="(el: any) => setCardRenameInput(String(card.key || ''), el)" v-model="editingCardName"
                size="small" class="card-edit-input"
                :data-card-rename-input="card.key"
                @enter="commitCardRename" @blur="commitCardRename"
                @keydown.esc.stop="cancelCardRename" />
            </div>
          </template>
          <template #after>
            <!-- 第 102 轮：添加卡片改为「历史记录右侧的窄触发条」。
                 默认 36×96 不推挤左侧任何卡片；鼠标轻移 200ms 或点击时原地展开为
                 220×96（与业务卡同尺寸、同图标框、同标题排版），点击进入内联输入。
                 旧实现是「悬停任意卡 3 秒才浮现的窄虚线框」，既不可发现又插在
                 历史记录之前，与「历史记录恒为最后一张」的既有铁律打架。 -->
            <div class="card-add-slot" :class="{ 'is-expanded': addCardExpanded }"
              data-card-add-slot :data-card-add-expanded="addCardExpanded ? '1' : '0'"
              @mouseenter="onAddCardEnter" @mouseleave="onAddCardLeave" @click.stop="onAddCardClick">
              <t-input v-if="addCardEditing" :ref="(el: any) => (addCardInputRef = el)"
                v-model="addCardName" size="small" class="card-add-input"
                data-card-add-input placeholder="卡片名称" @enter="commitAddCard" @blur="commitAddCard"
                @keydown.esc="cancelAddCard" />
              <template v-else>
                <span v-if="addCardExpanded" class="card-add-icon">
                  <t-icon name="add" size="22px" />
                </span>
                <t-icon v-else name="add" size="16px" class="card-add-plus" />
                <span v-if="addCardExpanded" class="card-add-label">添加卡片</span>
              </template>
            </div>
          </template>
        </DashboardKpiGroup>

        <!-- 第 109 轮：卡片删除确认（页面级独立弹窗）。
             文案只保留「删哪张 + 连带清什么」；主按钮是唯一的危险色，
             取消为白底描边，遵循全站控件口径。 -->
        <t-dialog v-model:visible="deleteCardVisible" width="440" placement="center"
          :close-on-overlay-click="false" :close-btn="false"
          :header="`删除卡片「${deleteCardTarget?.label || ''}」`"
          data-card-delete-dialog @close="closeDeleteCard" @cancel="closeDeleteCard">
          <div class="card-delete-body">
            <t-icon name="error-circle-filled" size="18px" class="card-delete-icon" />
            <span class="card-delete-text">该卡片下的分组与字段配置将一并清除，且不可恢复。</span>
          </div>
          <template #footer>
            <t-button variant="outline" data-card-delete-cancel @click="closeDeleteCard">取消</t-button>
            <t-button theme="danger" data-card-delete-confirm @click="doDeleteCard">删除</t-button>
          </template>
        </t-dialog>
      </div>

      <!-- 发票列表 -->
      <div class="invoice-list-view biz-list-view">
      <!-- 子标签（能耗 4 / 其它 4）：与人事管理 .hr-subview-bar 同款 outline 方块标签。
           第 99 轮：只有 1 个分类的卡片（通行费发票 / 新建卡片）不渲染 ——
           单个标签既不能切换也不能筛选，只是占一行高度。 -->
      <div v-if="subTabOptions.length >= 2" class="invoice-subview-bar" data-invoice-subview-bar>
        <t-radio-group v-model="activeSubTab" size="small" @change="onSubTabChange">
          <t-radio-button v-for="t in subTabOptions" :key="t" :value="t" :data-invoice-subtab="t">{{ t }}</t-radio-button>
        </t-radio-group>
      </div>

      <!-- 历史记录：改为页面内标准列表（不再弹右侧抽屉） -->
      <InvoiceHistoryPanel v-if="activeCard === HISTORY_CARD_KEY" ref="historyPanelRef" :kb-id="kbId || ''"
        :visible="activeCard === HISTORY_CARD_KEY" @changed="onUploadHistoryChanged" />

      <!-- 数据分析（第 117-B 轮）：薄适配层 + 中台工作台；首次进入才拉聚合数据 -->
      <InvoiceAnalyticsPanel v-else-if="activeCard === ANALYTICS_CARD_KEY"
        :kb-id="kbId || ''" :initial-context="analyticsReturnContext"
        @drill="onAnalyticsDrill"
        @open-detail="onAnalyticsOpenDetail" />

      <template v-else>
      <!--
        从分析页穿透进来的返回入口（第 117-B6 轮）。

        真机问题：用户从「数据分析」点供应商 / 分类穿透到业务列表后，
        想回分析页只能靠浏览器后退或重进卡片 —— 而列表页没有任何提示
        说明「你是怎么来的」。这里在工具栏上方给一条克制的一行返回带：
        只有一个文字按钮 + 一句来源说明，不占高度、不抢主操作。

        只在 `cameFromAnalytics` 为真时出现：正常从卡片进入列表时
        没有「返回分析」这个语义，凭空显示会让用户以为列表是分析页的子页。
      -->
      <div v-if="cameFromAnalytics" class="invoice-back-bar" data-invoice-back-bar>
        <button type="button" class="invoice-back-btn" data-invoice-back-analytics @click="backToAnalytics">
          <span class="invoice-back-arrow" aria-hidden="true" />
          返回数据分析
        </button>
        <span class="invoice-back-hint">当前列表由数据分析穿透而来</span>
      </div>

      <!-- 筛选工具栏（对齐车队标准中台组件） -->
          <!-- 筛选工具栏走中台 BusinessFilterBar：4 个筛选器改为 FilterFieldSpec 声明 -->
          <BusinessFilterBar v-model="filterState" :fields="filterFields" search-placeholder="搜索全部字段"
            :columns="effectiveColumns" :visible-keys="visibleColKeys" :selected-count="selectedRowKeys.length"
            settings-text="设置" :primary-action="{ text: '上传发票', icon: 'upload' }"
            @columns-change="onVisibleColKeysChange" @reset-columns="resetColumns"
            @select-all-columns="selectAllColumns" @filter-change="applyFilter"
            @settings="invoiceSettingsVisible = true" @primary="uploadVisible = true"
            @clear-selection="clearSelectionSafe">
            <!-- 排序挂在筛选区尾（#type-extra）：它不是筛选条件、不进查询参数，
                 只对当前筛选后的完整数据集重排，因此放在筛选器右侧最自然。 -->
            <template #type-extra>
              <BusinessSortSelect v-model="sortValue" :options="INVOICE_SORT_OPTIONS" />
            </template>
            <!-- 批量操作走中台 batch-actions slot：浮条外壳（fixed 定位 / 已选计数 /
                 清除）由 BusinessListToolbar 提供，本页只声明按钮。 -->
            <template #batch-actions>
              <!-- 第 115.5 轮：弃用「重新提取」双按钮气泡，浮动栏直出两个明确动作。
                   旧实现把一个意图藏在气泡里（确定=含解析 / 仅提取=跳过解析），
                   用户必须先点开气泡才知道有两档，且气泡遮挡列表、关闭时机还依赖异步回调。
                   现在两个动作直接可见、语义自解释：
                     · 重新解析 —— 重新拆页解析源文件，解析完成后自动衔接提取；
                     · 重新提取 —— 跳过解析，基于现有解析文本直接提取（reparse 请求 0 增量）。
                   两者都在点击瞬间同步点亮顶部状态条（见 handleReExtract/handleExtractOnly）。
                   按钮一律白底描边，遵守 §10「主操作唯一实心绿底」。 -->
              <t-button theme="default" variant="outline" size="small" :loading="extractBusy" :disabled="!selectedIds.length"
                data-invoice-batch-reparse @click="handleReExtract">
                <template #icon><t-icon name="refresh" size="14px" /></template>
                重新解析
              </t-button>
              <t-button theme="default" variant="outline" size="small" :loading="extractBusy" :disabled="!selectedIds.length"
                data-invoice-batch-reextract @click="handleExtractOnly">
                <template #icon><t-icon name="cloud-upload" size="14px" /></template>
                重新提取
              </t-button>
              <!-- 第 115.5 轮任务 6：转移归属分类（第 115.6 轮统一文案为「转移分类」）。
                   单条转移等价于「编辑抽屉改归属保存」；多条转移或同销售方全迁
                   会在弹窗内做字段结构一致性校验，不一致时禁用确定。 -->
              <t-button theme="default" variant="outline" size="small" :disabled="!selectedRows.length"
                data-invoice-batch-transfer @click="openTransferDialog">
                <template #icon><t-icon name="swap" size="14px" /></template>
                转移分类
              </t-button>
              <t-button theme="default" variant="outline" size="small" @click="handleBatchPrint">
                <template #icon><t-icon name="print" size="14px" /></template>
                单页打印
              </t-button>
              <t-button theme="default" variant="outline" size="small" :loading="catalogBusy" @click="handleBatchCatalog">
                <template #icon><t-icon name="file-paste" size="14px" /></template>
                打印列表
              </t-button>
              <!-- 第 102 轮：导出 Excel（当前勾选行 + 当前可见列，与打印/导出同一批列） -->
              <t-button theme="default" variant="outline" size="small" :loading="excelBusy"
                data-invoice-export-excel @click="handleBatchExportExcel">
                <template #icon><t-icon name="download" size="14px" /></template>
                导出 Excel
              </t-button>
              <!-- 删除确认：单气泡内嵌二选一（多页文件时「删除此页/删除文件」，否则普通确认），杜绝二次弹窗 -->
              <t-popconfirm theme="warning" v-model:visible="delPopVisible" placement="top"
                :confirm-btn="null" :cancel-btn="null" :popup-props="{ overlayStyle: { width: 'auto' } }">
                <template #content>
                  <div class="del-pop-body">
                    <div v-if="delMultiCount > 0" class="del-pop-title">
                      选中的发票涉及 {{ delMultiCount }} 份多页文件，请选择删除范围：
                    </div>
                    <div v-else class="del-pop-title">确定删除所选 {{ selectedRowKeys.length }} 条发票记录吗？删除后不可恢复。</div>
                    <div v-if="delCascadeFileCount > 0" class="del-pop-title" data-del-cascade-tip>
                      其中 {{ delCascadeFileCount }} 份源文件删除后将无剩余发票，将连同源文件一并删除。
                    </div>
                    <div class="del-pop-actions">
                      <!-- 第 93 轮：按钮顺序与原项目确认气泡一致 —— 取消在左（浅色底），
                           危险操作在右（实心红）；多页文件时把「删除此页 / 删除文件」放在右侧。 -->
                      <template v-if="delMultiCount > 0">
                        <t-button size="small" @click="closeDelPop">取消</t-button>
                        <t-button size="small" theme="danger" variant="outline" @click="confirmFileDelete">删除文件</t-button>
                        <t-button size="small" theme="danger" @click="confirmPageDelete">删除此页</t-button>
                      </template>
                      <template v-else>
                        <t-button size="small" @click="closeDelPop">取消</t-button>
                        <t-button size="small" theme="danger" @click="confirmPageDelete">删除</t-button>
                      </template>
                    </div>
                  </div>
                </template>
                <t-button theme="danger" variant="outline" size="small" @click.stop>
                  <template #icon><t-icon name="delete" size="14px" /></template>
                  删除
                </t-button>
              </t-popconfirm>
            </template>
          </BusinessFilterBar>

      <!-- 进行中文件状态横幅（证照档案同款：优先上传实时进度轮播，关闭弹窗后由轮询派生解析/提取进度，多文件滚动展示） -->
      <BusinessParseStatusBar :progress="displayProgress" :pending-files="pendingFiles" />

      <!-- 发票列表（自绘 grid，可横向滚动，字段可配置；虚拟滚动：>100 行自动仅渲染视口内 DOM） -->
      <div class="doc-list-scroll" ref="listScrollRef">
        <div :class="listViewClass" :style="headerFixStyle">
          <t-table
        ref="invoiceTableRef"
        :key="tableRenderKey"
        :data="filteredRows"
        :columns="tableColumns"
        row-key="rowKey"
        size="small"
        :hover="true"
        :loading="listLoading || !cardsReady"
        :max-height="tableMaxHeight"
        sticky-header
        class="doc-table"
        :selected-row-keys="selectedRowKeys"
        :sort="sortState"
        :foot-data="footData"
        :rowspan-and-colspan-in-footer="footSpan"
        :row-class-name="({ row }: any) => selectedRowKeys.includes(row.rowKey) ? 'is-selected' : ''"
        :scroll="tableScroll"
        @scroll="onListScroll"
        @row-click="({ row, e }: any) => onRowClick(row, e)"
        @select-change="onTableSelectChange"
        @sort-change="onSortChange"
      >
        <template #invoiceNo="{ row }: any">
          <span v-if="row.isPlaceholder" class="row-placeholder-badge" :title="row.placeholderReason">
            <t-tag size="small" theme="warning" variant="light-outline">{{ row.placeholderReason || '未提取出票据' }}</t-tag>
          </span>
          <!-- 第 104 轮：票号为空时显示占位，**绝不回退文件名**。
               旧实现 `invoiceNo || fileName` 会让一张没提出票号的票显示成
               「2026.11月电费发票.pdf」—— 看起来像真数据，用户按票号搜索、
               打印核对、导出对账全部失效，而且根本看不出这是个缺口。
               占位符 + 悬停提示能明确区分「票号缺失」与「票号就是这个」。 -->
          <span v-else class="row-invoice-no" :class="{ 'is-missing': !row.invoiceNo }"
            :title="row.invoiceNo || `未提取到票号（源文件：${row.fileName || '--'}）`">{{ row.invoiceNo || '--' }}</span>
          <span v-if="pageBadgeOf(row)" class="row-page-badge">{{ pageBadgeOf(row) }}</span>
        </template>
        <template #invoiceDate="{ row }: any">
          <span class="row-mono">{{ row.invoiceDate }}</span>
        </template>
        <template #invoiceType="{ row }: any">
          <span class="row-text" :title="row.invoiceType">{{ row.invoiceType }}</span>
        </template>
        <template #amount="{ row }: any">
          <span class="row-mono row-amount">{{ formatAmount(row.amount) }}</span>
        </template>
        <template #taxRate="{ row }: any">
          <!-- 明细浮层走中台组件 BusinessSubItemsPopover（宽度自适应与取值兜底同源码搬入） -->
          <BusinessSubItemsPopover :items="row.items" :sub-fields="enabledSubFieldsOfRow(row)"
            empty-text="暂无项目明细">
            <span class="row-mono row-rate">{{ rateTextOf(row) || '-' }}</span>
          </BusinessSubItemsPopover>
        </template>
        <template #tax="{ row }: any">
          <span class="row-mono">{{ formatAmount(row.tax) }}</span>
        </template>
        <template #totalAmount="{ row }: any">
          <span class="row-mono row-amount">{{ formatAmount(row.totalAmount) }}</span>
        </template>
        <template #buyerName="{ row }: any">
          <span class="row-text" :title="row.buyerName">{{ row.buyerName }}</span>
        </template>
        <template #sellerName="{ row }: any">
          <span class="row-text" :title="row.sellerName">{{ row.sellerName }}</span>
        </template>
        <template #issuer="{ row }: any">
          <span class="row-text">{{ row.issuer }}</span>
        </template>
        <template #remark="{ row }: any">
          <span class="row-text" :title="row.remark">{{ row.remark }}</span>
        </template>
        <template #extractStatus="{ row }: any">
          <t-tag v-if="statusOf(row).label !== '--'" size="small" :theme="statusOf(row).theme"
            variant="light-outline" class="row-status-tag">
            <template v-if="statusOf(row).icon" #icon>
              <t-icon :name="statusOf(row).icon!" :class="{ 'icon-spin': statusOf(row).spin }" />
            </template>
            {{ statusOf(row).label }}
          </t-tag>
          <span v-else class="row-muted">--</span>
        </template>
        <template #tags="{ row }: any">
          <t-tooltip v-if="rowTags(row).length" :content="rowTags(row).map((t: any) => t.name).join('、')" placement="top">
            <div class="row-tag-chips is-clickable" @click.stop="openTagEdit(row)">
              <t-tag v-if="rowTags(row).length" size="small" variant="light-outline" class="row-tag">
                {{ rowTags(row)[0].name }}
              </t-tag>
              <span v-if="rowTags(row).length > 1" class="row-tag-more">+{{ rowTags(row).length - 1 }}</span>
            </div>
          </t-tooltip>
          <span v-else class="row-tag-chips is-clickable" @click.stop="openTagEdit(row)">
            <span class="row-tag-add">+ 标签</span>
          </span>
        </template>
        <template #sellerTaxNo="{ row }: any">
          <span class="row-mono" :title="row.sellerTaxNo">{{ row.sellerTaxNo }}</span>
        </template>
        <template #buyerTaxNo="{ row }: any">
          <span class="row-mono" :title="row.buyerTaxNo">{{ row.buyerTaxNo }}</span>
        </template>
        <template #items="{ row }: any">
          <t-tooltip v-if="(row.items || []).length" :content="itemsTextOf(row)" placement="top">
            <div class="row-items">
              <div v-for="(it, i) in (row.items || []).slice(0, 1)" :key="i" class="row-items-line">
                <span class="row-items-name">{{ it.name || '' }}</span>
                <template v-if="it.qty !== undefined && it.qty !== null && it.qty !== ''"><span class="row-items-qty">×{{ it.qty }}</span></template>
                <template v-if="it.price !== undefined && it.price !== null && it.price !== ''"><span class="row-items-price">{{ formatAmount(it.price) }}</span></template>
              </div>
              <div v-if="(row.items || []).length > 3" class="row-items-more">等 {{ (row.items || []).length - 3 }} 条</div>
            </div>
          </t-tooltip>
          <span v-else class="row-muted" />
        </template>
        <template #fileName="{ row }: any">
          <span class="row-text" :title="row.fileName">{{ row.fileName }}</span>
        </template>
      </t-table>
    </div>
    </div>
      </template>

    </div>
    </div>
    <!-- 创建知识库向导 -->
    <BusinessKbWizard v-model:visible="wizardVisible" kb-name="日常事务-发票" kb-desc="发票管理固定使用专用知识库，名称不可修改" description-placeholder="用于存放并解析电子发票，自动提取发票字段" default-description="用于存放并解析电子发票，自动提取发票字段" model-tip="提取模型将复用下方「对话模型」，用于解析发票字段。若列表为空，请先在系统设置中添加模型。" @created="onKbCreated" />

    <!-- 设置抽屉：第 98 轮改为「一卡一设」—— 标题 `{当前卡片名}设置`，
         每个业务卡片一个独立抽屉（历史记录卡用它自己的面板设置，见 InvoiceHistoryPanel）。 -->
    <!-- 第 107 轮：`cards-changed` 必须强制重拉。
         旧写法 `@cards-changed="reloadInvoiceCards"` 把 emit 的**无参**当成了
         `force` 形参 → `force=undefined` → `loadInvoiceCards(false)` 命中
         「已加载且非空」的缓存分支直接返回旧数组 —— 于是删掉胶囊分组后，
         左侧方块标签仍显示已删除的分组（六同步断点）。
         这里显式传 true，让后端最新分类结构真正回灌。
         注意：注释必须写在标签**外面** —— 写进属性列表会让 Vue 编译器直接报错
         （模板解析失败 → dev server 返回 500，整页白屏，本轮真机踩过）。 -->
    <InvoiceCardSettingsDrawer v-model:visible="invoiceSettingsVisible" :kb-id="kbId || ''"
      :card="settingsCard" :active-category="settingsCategory"
      @saved="() => reloadColumns(true)" @cards-changed="() => reloadInvoiceCards(true)"
      @width-preview="onSettingsWidthPreview" />

    <!-- 第 115 轮任务 6：批量转移归属分类弹窗。
         独立组件承载二级分组下拉、字段结构差异提示、异销售方警示，
         页面只负责「传所选行 + 收完成事件后强制刷新」。 -->
    <InvoiceTransferDialog ref="transferDialogRef" :kb-id="kbId || ''" :rows="selectedRows"
      :source-category="activeSubTab" @done="onTransferDone" />

    <!-- 删除卡片的二次确认已内联到卡片右上角删除按钮，
         独立气泡会让「点删除 → 气泡出现在抽屉左上角」错位，故不再单独挂载。 -->

    <!-- 上传弹窗（对齐车队：分类选择 + 拖拽/选择/粘贴 + 进度） -->
    <!-- 上传发票：分类由当前所在卡片/子标签决定，弹窗内不再给分类下拉（第 97 轮） -->
    <FleetUploadDialog v-model:visible="uploadVisible" :kb-id="kbId || ''" scope="invoice"
      :type-options="uploadTypeOptions" :default-type="uploadTypeValue" lock-type
      :locked-type-name="uploadTargetLabel" @done="onUploadDone" @progress="onUploadProgress" />

    <!-- 发票详情抽屉：中台 BusinessSplitDetailDrawer（左预览 / 右表单 + 质量溯源） -->
    <BusinessSplitDetailDrawer v-model:visible="detailVisible" :title="detailTitle" :row="currentRow"
      :page-no="pdfPageOf(currentRow)" :form="editForm" :fields="editFieldDefs" :sub-fields="itemSubFields"
      :supports-sub-fields="detailItemsEnabled" item-label="项目明细"
      :block-title="editForm.invoice_type || '发票信息'"
      :quality="detailQuality" :label-of="qualityLabel" :dirty="detailDirty" :saving="autoSaving"
      :storage-key="'weknora-invoice-drawer-width'" @save="saveEditForm" @delete="onDetailDelete"
      @re-extract="onDetailReExtract">
      <!-- 业务特有控件：类型下拉（改类型会联动归档分类，必须走页面自己的 options） -->
      <template #field-invoiceType>
        <t-select v-model="editForm.invoice_type" :options="invoiceTypeOptions" allow-create
          filterable placeholder="选择或输入类型" />
      </template>
      <template #field-extractStatus>
        <t-tag v-if="statusOf(editForm.data).label !== '--'" size="small" :theme="statusOf(editForm.data).theme"
          variant="light-outline" class="row-status-tag">
          <template v-if="statusOf(editForm.data).icon" #icon>
            <t-icon :name="statusOf(editForm.data).icon!" :class="{ 'icon-spin': statusOf(editForm.data).spin }" />
          </template>
          {{ statusOf(editForm.data).label }}
        </t-tag>
        <span v-else class="row-muted">--</span>
      </template>
      <template #field-tags>
        <div v-if="String(editForm.data.tags || '').trim()" class="detail-tags-readonly">
          <t-tag v-for="t in String(editForm.data.tags).split('\n').map((x: string) => x.trim()).filter(Boolean)" :key="t"
            size="small" variant="light-outline" class="row-tag">
            {{ t }}
          </t-tag>
        </div>
        <span v-else class="row-muted" />
      </template>
      <!-- 税率：与主表单/明细表统一为百分比展示（输入 9 即 9%），加 % 单位提示避免割裂感。
           同样只做双向绑定、不在 @input 里过滤（原因见 BusinessSplitDetailDrawer 的
           数值字段注释：输入期过滤会与 v-model 回写竞争，把值清成空）。 -->
      <template #field-taxRate>
        <t-input v-model="editForm.data.taxRate" placeholder="如 9 表示 9%">
          <template #suffix>%</template>
        </t-input>
      </template>
    </BusinessSplitDetailDrawer>

    <!-- 单号重复二次确认：强制保存前询问（确认后带 force 重试，取消留在编辑态） -->
    <!-- 第 117-B12.1 轮：z-index 必须高于详情抽屉（--z-drawer 2500），否则确认弹窗被抽屉盖住。
         取 --z-popover 语义值 3000（TDesign dialog 默认 2500 与抽屉同级，后挂载的抽屉会盖住它）。 -->
    <t-dialog v-model:visible="dupConfirmVisible" header="发票号码重复" width="420" :z-index="3000" @confirm="onDupConfirm">
      <span>系统已存在相同的发票号码「{{ dupNo }}」，是否强制保存？</span>
    </t-dialog>

    <!-- 第 117-B12.1 轮：详情抽屉内点删除 → 二次确认（单页/最后一条必须明确提醒连同源文件一并删除） -->
    <t-dialog v-model:visible="detailDeleteVisible" header="删除确认" width="420" :z-index="3000" @confirm="onDetailDeleteConfirm">
      <span>{{ detailDeleteText }}</span>
    </t-dialog>

    <!-- 标签编辑（复用原项目组件） -->
    <TagEditDialog v-model:visible="tagDialogVisible" :knowledge-name="tagTargetName" :kb-id="kbId"
      :tag-list="tagList" :selected-tags="tagTargetTags" :can-manage="true" @confirm="onTagEditConfirm"
      @tag-created="onTagCreated" @open-manage="openTagManage" />

    <!-- 标签管理抽屉（复用原项目组件） -->
    <KbTagManageDrawer v-if="kbId" v-model:visible="tagManageVisible" :kb-id="kbId" :is-faq="false"
      @changed="onTagManageChanged" />

    <!-- 打印预览弹窗（自定义实现，完全可控；弃用 TDesign dialog） -->
    <teleport to="body">
      <div v-if="printVisible" class="invoice-print-mask">
        <div class="invoice-print-dialog">
          <div class="invoice-print-header">
            <span class="invoice-print-title">{{ printMode === 'catalog' ? `目录预览（${printCount} 条）` : `打印预览（${printCount} 张）` }}</span>
            <t-button variant="text" size="small" class="invoice-print-close" @click="printVisible = false">
              <template #icon><t-icon name="close" size="16px" /></template>
            </t-button>
          </div>
          <div class="invoice-print-body">
            <iframe v-if="printUrl" :src="printUrl" class="print-preview-frame" @load="printLoaded = true"></iframe>
            <div v-else class="print-preview-loading">
              <t-loading size="small" :text="printMode === 'catalog' ? '正在生成目录…' : '正在合并发票 PDF…'" />
            </div>
          </div>
          <div class="invoice-print-footer">
            <!-- 第 61 轮：底部只允许 1 个实心绿底主按钮 —— 关闭为主操作，下载/打印一律白底描边 -->
            <t-button v-if="printMode === 'catalog'" variant="outline" size="small" :disabled="!printUrl"
              @click="downloadCatalogPdf">
              <template #icon><t-icon name="download" size="14px" /></template>
              下载
            </t-button>
            <t-button variant="outline" size="small" :loading="printBusy" :disabled="!printUrl" @click="doPrint">
              <template #icon><t-icon name="print" size="14px" /></template>
              打印
            </t-button>
            <t-button theme="primary" size="small" @click="printVisible = false">关闭</t-button>
          </div>
        </div>
      </div>
    </teleport>
  </div>
</template>

<!-- 四模块共享列表样式（全局引入，靠 .biz-page 前缀隔离，不影响车队/能耗/账单等页面） -->
<style>
@import './styles/business-list-shared.css';
</style>

<script setup lang="ts">
import {
  ref,
  shallowRef,
  computed,
  watch,
  nextTick,
  onMounted,
  onBeforeUnmount,
} from 'vue'
import StandardPageHeader from '@/components/business/StandardPageHeader.vue'
import { useTableHeaderFix } from './useTableHeaderFix'
import { useRoute } from 'vue-router'
import { listFleetCategories } from '@/api/fleet'
import { MessagePlugin } from 'tdesign-vue-next'
import { PDFDocument } from 'pdf-lib'
import { generateCatalogPdf, type CatalogColumn } from './useCatalogPdf'
import { useTableFlatState, flatClassOf } from './useTableFlatState'

import { columnWidthFor, ellipsisOf, cellClassOf, tableScrollOf, withSpacerColumn } from './columnWidth'
import { formatCellDateTime } from './formatDateTime'
import { buildFootRow, footSpanOf, summaryScopeRows, type SummaryColumn } from './listSummary'
// 第 66 轮：合计行搬出纵向滚动容器（滚动条不再贯穿合计栏）
import { installListFootHoistAll } from './listFootHoist'
// 逐列表尾汇总行样式（TDesign 表尾 td 拿不到 scoped 作用域）
import './styles/list-summary-footer.css'
import {
  listKnowledgeBases,
  getKnowledgeDetails,
  batchDeleteKnowledge,
  updateBusinessMetadata,
  listKnowledgeTags,
  updateKnowledgeTagBatch,
  extractBusinessDocument,
  reparseKnowledge,
  deleteInvoicePage,
  listInvoiceRecords,
  listInvoiceTaxRates,
  getInvoiceOverviewStats,
  previewKnowledgeFile,
  getRecognitionConfig,
} from '@/api/knowledge-base'
import { getAnalyticsScopes, type AnalyticsDrillRecord } from '@/api/invoice-analytics'
import { pdfPageOf } from './pdfPage'
import BusinessSplitDetailDrawer from './BusinessSplitDetailDrawer.vue'
import {
  buildDetailPayload, buildDetailFieldDefs, cascadeInvoiceType, extractStatusOf, fillDetailForm, findInvoiceIndex,
  hasInvoiceData, isDetailFormDirty, mergeRowAfterSave,
} from './businessDetailForm'
import BusinessSubItemsPopover from './BusinessSubItemsPopover.vue'
import { formatAmount, formatRate } from './businessFormat'
import { useBusinessListSync } from './useBusinessListSync'
import BusinessFilterBar from './BusinessFilterBar.vue'
// 第 113 轮：工具栏排序（列表 / 打印列表 / 导出 Excel 同一份排序结果）
import BusinessSortSelect from '@/components/business/BusinessSortSelect.vue'
import {
  INVOICE_SORT_DEFAULT, INVOICE_SORT_OPTIONS, sortInvoiceRows,
} from './businessSort'
import { makeFilePlaceholder } from './invoicePlaceholder'
import {
  buildFieldFiltersParam,
  buildInvoiceFieldFilterSpecs,
  pickFieldFilterValues,
} from './invoiceFilterFields'
import { filterRowsByPendingFiles } from './invoicePendingGate'
import type { FilterFieldSpec, FilterState } from './businessFilter'
import TagEditDialog from '@/views/knowledge/components/TagEditDialog.vue'
import KbTagManageDrawer from '@/views/knowledge/components/KbTagManageDrawer.vue'
import BusinessKbWizard from './BusinessKbWizard.vue'
import BusinessEmptyState from './BusinessEmptyState.vue'
import InvoiceHistoryPanel from './InvoiceHistoryPanel.vue'
import InvoiceCardSettingsDrawer from './InvoiceCardSettingsDrawer.vue'
import InvoiceTransferDialog from './InvoiceTransferDialog.vue'
import InvoiceAnalyticsPanel from './InvoiceAnalyticsPanel.vue'
import type { AnalyticsContextSnapshot } from '@/components/business/analytics/useAnalyticsWorkspace'
import {
  HISTORY_CARD_KEY, DEFAULT_CARD_KEY, defaultRollingMonthRange,
  useInvoiceCards, cardOfCards, cardCountOfCards, cardKeyOfCategoryIn, defaultCategoryOfCards,
} from './invoiceCards'
import {
  createInvoiceCard, updateInvoiceCard, deleteInvoiceCard,
} from '@/api/fleet'
import DashboardKpiGroup from '@/components/business/DashboardKpiGroup.vue'
import BusinessParseStatusBar from '@/components/business/BusinessParseStatusBar.vue'
import FleetUploadDialog from './FleetUploadDialog.vue'
import { parseExtractQuality } from './extractQuality'
import { extractFieldLabel } from './extractFieldMeta'
import { useBusinessPolling } from '@/composables/useBusinessPolling'
// 第 102 轮：二合一「重新提取」需要读实时 parse_status 判断解析是否完成。
// 复用共享上传快照（与状态条/历史卡同源），不另开轮询。
import { getUploadHistoryFiles, refreshUploadHistory } from '@/composables/useUploadHistoryFiles'
import * as XLSX from 'xlsx'
import { isExtractInProgress } from '@/composables/extractConflict'
// 表头右侧滚动条轨道遮罩（实测，四模块 + 能耗统一）
const { headerFixStyle, measureTableHeaderFix } = useTableHeaderFix()

const KB_NAME = '日常事务-发票'
const PAGE_SIZE = 20

// 发票类型兜底枚举（仅当分类接口不可用时使用；第 97 轮起与子标签同名）
// 第 117-B11 轮：与 fleet_categories 字典对齐（`其它发票`→`其它`，补 `电话费`）
const INVOICE_TYPES = ['电费发票', '水费发票', '气费发票', '油费发票', '通行费发票', '办公费', '快递费', '收据类', '电话费', '其它']

// 字段定义（列显隐设置）
import { useBusinessList, type ColumnDef } from '@/composables/useBusinessList'
import { useDocStatus } from '@/composables/useDocStatus'
import { INVOICE_FIELD_LABELS, invoiceFieldKeyOf, invoiceFieldLabel, isRemarkPartField, remarkPartOf, setRemarkPart, toCamelKey, toSnakeKey } from './invoiceFieldLabels'
// 第 114 轮：跨 scope 引用（历史记录字段）的取值口径，列表/详情/打印/导出共用
import { historyFieldValue, isHistorySource } from './invoiceRefFields'
const DEFAULT_INVOICE_COLUMNS: ColumnDef[] = [
  { key: 'invoiceNo', label: '发票号码', default: true, w: '1.5fr' },
  { key: 'invoiceDate', label: '开票日期', default: true, w: '1.1fr' },
  { key: 'invoiceType', label: '发票类型', default: true, w: '1fr' },
  { key: 'amount', label: '金额', default: true, w: '1.1fr' },
  { key: 'taxRate', label: '税率', default: true, w: '0.7fr' },
  { key: 'tax', label: '税额', default: true, w: '1fr' },
  { key: 'totalAmount', label: '价税合计', default: true, w: '1.2fr' },
  { key: 'buyerName', label: '购买方', default: true, w: '1.5fr' },
  { key: 'sellerName', label: '销售方', default: true, w: '1.5fr' },
  { key: 'issuer', label: '开票人', default: true, w: '0.9fr' },
  { key: 'remark', label: '备注', default: false, w: '1.3fr' },
  { key: 'extractStatus', label: '状态', default: true, w: '1fr' },
  { key: 'tags', label: '标签', default: true, w: '1.2fr' },
  { key: 'sellerTaxNo', label: '销售方税号', default: false, w: '1.3fr' },
  { key: 'buyerTaxNo', label: '购买方税号', default: false, w: '1.3fr' },
  { key: 'items', label: '项目明细', default: true, w: '1.4fr' },
  { key: 'fileName', label: '文件名', default: false, w: '1.4fr' },
]
const {
  customColumns, effectiveColumns,
  visibleColKeys, visibleColDefs,
  resetColumns, selectAllColumns, 
  selectedRowKeys,
  colValue,
} = useBusinessList({
  storageKey: 'weknora-invoice-list-columns',
  defaultColumns: DEFAULT_INVOICE_COLUMNS,
})

const invoiceTableRef = ref<any>(null)

const route = useRoute()

const kbId = ref('')
const loading = ref(true)
const wizardVisible = ref(false)

interface KnowledgeItem {
  id: string
  file_name?: string
  file_type?: string
  title?: string
  description?: string
  parse_status?: string
  summary_status?: string
  tags?: any[]
  custom_metadata?: any
  [key: string]: any
}

interface InvoiceItem {
  invoice_no?: string
  invoice_code?: string
  invoice_date?: string
  invoice_type?: string
  total_amount?: number
  amount?: number
  tax?: number
  tax_rate?: number
  seller_name?: string
  seller_tax_no?: string
  seller_address?: string
  seller_phone?: string
  seller_bank?: string
  seller_account?: string
  buyer_name?: string
  buyer_tax_no?: string
  buyer_address?: string
  buyer_phone?: string
  buyer_bank?: string
  buyer_account?: string
  issuer?: string
  remark?: string
  items?: Array<{ name?: string; spec?: string; unit?: string; qty?: number; price?: number; amount?: number; tax_rate?: number; tax_amount?: number }>
  void_flag?: boolean
  duplicate?: boolean
  page?: number
}

interface InvoiceRow extends Record<string, any> {
  rowKey: string
  knowledgeId: string
  fileName: string
  fileType?: string
  parseStatus: string
  summaryStatus?: string
  extractStatus: string
  kind: 'invoice' | 'not_invoice' | 'unknown' | 'pending'
  // 自定义动态字段扩展桶（如通行费发票「车牌号」）：后端 fields JSON 透传，
  // 列表动态列/详情抽屉按分类 subs.name 读取（colValue 已做回退）
  fields?: Record<string, any>
  invoiceNo?: string
  // page 是票号序号（删除接口定位键，保持 1..N 连续语义）。
  page?: number
  // pageNo 是 PDF 物理页（SourceLocators 解析），预览跳转/批量打印认它，
  // 缺失时由 pdfPageOf 回退 page。
  pageNo?: number
  invoiceDate?: string
  /** 所属期（YYYY-MM，第 117-B12 轮内置字段） */
  accounting_period?: string
  /** 所属期是否被用户手动锁定（true = 重提不得覆盖） */
  accounting_period_locked?: boolean
  /** 源文件上传时间（排序用；后端 knowledge_created_at 透传） */
  createdAt?: string
  /** 源文件展示名（重命名后的 title）—— 历史记录「文件名」引用取它 */
  knowledgeTitle?: string
  /** 源文件大小 / 关联发票数：历史记录字段引用的取值来源（解析状态见上方已有声明） */
  fileSize?: number | string | null
  linkedCount?: number | string | null
  invoiceType?: string
  totalAmount?: number
  amount?: number
  tax?: number
  sellerName?: string
  sellerTaxNo?: string
  sellerAddress?: string
  sellerPhone?: string
  sellerBank?: string
  sellerAccount?: string
  buyerName?: string
  buyerTaxNo?: string
  buyerAddress?: string
  buyerPhone?: string
  buyerBank?: string
  buyerAccount?: string
  issuer?: string
  remark?: string
  items?: InvoiceItem['items']
  /** 发票所属分类（细分分类，如「三联收据」）；用于详情抽屉按分类字段渲染 */
  category?: string
  voidFlag?: boolean
  duplicate?: boolean
  taxRate?: number
  multiIndex?: string
  tags?: any[]
  description?: string
  // 文件级占位行：该源文件没有任何可展示的发票明细（提取失败 / 未提取出票据 /
  // 删空待清理），但文件仍在知识库中。占位行是"知识库 ↔ 列表 100% 对齐"的兜底，
  // 严禁被静默过滤——否则用户既看不见它，又被相同文件哈希挡住重传。
  isPlaceholder?: boolean
  placeholderReason?: string
}


// ---- 列表 ----
const items = ref<KnowledgeItem[]>([])
// shallowRef：几千条发票行时消除深层 Proxy 代理开销（行数据只在整体赋值时更新，
// 单行变化必须整体替换数组，见 saveInvoiceDetail 的 map 重建逻辑）
const invoiceRows = shallowRef<InvoiceRow[]>([])
// 进行中的文件（解析中/提取中/待提取），在发票级列表顶部以状态行展示
const invoiceSummary = ref<{ total: number; sumAmount: number; sumTax: number; sumTotal: number }>({
  total: 0, sumAmount: 0, sumTax: 0, sumTotal: 0,
})
/**
 * 列表加载态。
 *
 * 第 101 轮：首屏必须与「分类配置就绪」联动（见 t-table 的 :loading）。
 * 旧实现初值 false，首个请求尚未发出时表格按「0 条」渲染，先闪一次
 * 「暂无数据」再被真实数据替换 —— 用户看到的是「页面先空了一下」。
 */
const listLoading = ref(false)
const loadingMore = ref(false)
const page = ref(1)
const hasMore = ref(true)
const keyword = ref('')
// 当前分类（对外唯一轴）：有胶囊的卡片下是子标签，无胶囊的卡片是卡名。
// 第 98 轮卡片来自后端，首屏尚未就绪时先留空，由 reloadInvoiceCards 校正。
const filterInvoiceType = ref<string>('')

/**
 * 当前是否停在「通行费发票」卡片（第 99 轮）。
 *
 * 用途：税率筛选只对通行费有意义（同一条高速可能 3%/9% 并存），
 * 能耗 / 其它票据 / 自定义卡一律不渲染该筛选器。
 *
 * 判据取卡片**名称**而不是 id：内置卡的 id 是固定串，但用户新建卡片时
 * 也可能叫「通行费发票」，按名称判定才符合「这张卡是通行费业务」的语义。
 */
const isTollCard = computed(() => {
  const c = cardOfCards(invoiceCards.value, activeCard.value)
  return String(c?.label || '').trim() === '通行费发票'
})

// ---- 台账概览看板（对标车辆档案：档案质量 / 当月看板 / 类型分布） ----
const overviewStats = ref<any>(null)
const overviewLoading = ref(false)
// 卡片渲染门控：概览统计 + 分类列表两个异步源都就绪后才一次渲染全部卡片，
// 避免「先 4 张再追加其它票据」的二次跳变（任一请求失败也置 true，用空数据渲染，不永久转圈）
// 卡片渲染门控：分类列表就绪即可先渲染全部卡片（名称/图标/摘要），
// 计数由 overviewStats 提供——未到达时 computed 自然兜底为 0，数据到后自动填充，
// 消除「先空白骨架几秒再整组出现」的加载断层（overview 请求失败也置 loaded，不永久转圈）
const overviewLoaded = ref(false)
const catsLoaded = ref(false)
const cardsReady = computed(() => catsLoaded.value)
const loadInvoiceOverview = async () => {
  if (!kbId.value) return
  try {
    const res: any = await getInvoiceOverviewStats(kbId.value)
    overviewStats.value = res?.data || null
  } catch (_e: any) {
    overviewStats.value = null
  } finally {
    overviewLoading.value = false
    overviewLoaded.value = true
  }
  // 第 116 轮：数据分析卡主数值（本年累计价税合计）。
  // 单独发一次轻量分析请求（只取 kpi 区），不阻塞上面的卡片计数；
  // 失败时保持 `--` 占位，绝不显示假 0。
  void loadAnalyticsTotal()
}

/**
 * 取本年累计价税合计，填充「数据分析」卡主数值。
 *
 * 第 117-B 轮改造：原来为了一个数字去调旧版全量聚合接口（`/invoices/analytics`，
 * 要跑 8 类聚合、拉上千行明细），只为读 `kpi.total_amount`。
 * 现在改调 v2 视角树接口 —— 它本身就是一条库内 GROUP BY，
 * 顺带把「全局总览」的金额一起算好，接口更轻、口径与工作台完全一致。
 */
async function loadAnalyticsTotal() {
  if (!kbId.value) return
  try {
    const tree = await getAnalyticsScopes(kbId.value, {
      year: new Date().getFullYear(),
      basis: 'total',
    })
    const total = Number(tree?.scopes?.[0]?.total_amount)
    if (Number.isFinite(total) && total > 0) {
      // 拆成「数字 + 单位」两段：≥1 万走「万」，否则按元并去掉 `.00` 尾巴。
      if (total >= 10000) {
        analyticsTotalNum.value = `¥${(total / 10000).toFixed(1)}`
        analyticsTotalUnit.value = '万'
      } else {
        analyticsTotalNum.value = `¥${total.toFixed(2)}`
        analyticsTotalUnit.value = '元'
      }
    } else {
      analyticsTotalNum.value = '--'
      analyticsTotalUnit.value = ''
    }
  } catch {
    analyticsTotalNum.value = '--'
    analyticsTotalUnit.value = ''
  }
}
// ---- 卡片 / 子标签状态（第 97 轮静态四卡 → 第 98 轮动态卡片） ----
// activeCard 是「卡片 id」（内置卡为固定 id，历史记录归一成 history），
// activeSubTab 是卡片下的分类名（= 胶囊分组 = 方块标签）。
// filterInvoiceType 仍是对外的"当前分类"，与 activeSubTab 恒等（无胶囊的卡=卡名），
// 这样列表接口 / 字段配置 / 上传落库 / 抽屉全部走同一根轴，不需要第二套概念。
const { cards: invoiceCards, load: loadInvoiceCards, set: setInvoiceCards } = useInvoiceCards()
/** 系统内置「数据分析」卡片 key（第 116 轮）：不可编辑/删除，恒在历史记录之后。 */
const ANALYTICS_CARD_KEY = 'analytics'
const activeCard = ref<string>(DEFAULT_CARD_KEY)

/**
 * 当前列表是否由「数据分析」穿透而来（第 117-B6 轮）。
 *
 * 只由 `onAnalyticsDrill` 置真、由 `backToAnalytics` 置假。
 * 不用路由判断：分析页与列表页在同一个路由下（同一张卡片的两种视图），
 * 路由上体现不出「从哪来」，只能用这个显式标记。
 */
const cameFromAnalytics = ref(false)

/**
 * 穿透前的分析上下文快照（第 117-B11 轮）。
 *
 * 真机事故：在「办公费」视角点供应商穿透到列表，再点「← 返回数据分析」
 * 却回到「全局总览」—— 因为返回只做了 `switchCard(analytics)`，
 * 分析面板重新挂载时用默认值初始化，原视角丢失。
 *
 * 现在 drill 时把工作台上抛的 `context` 存下来，返回时作为 `initialContext`
 * 传回面板；清空时机是「用户主动切到别的卡片」，而不是返回后立刻清 ——
 * 否则连续两次返回会第二次丢失视角。
 */
const analyticsReturnContext = ref<AnalyticsContextSnapshot | null>(null)

/** 返回数据分析：切回分析卡片，并按快照恢复原视角。 */
function backToAnalytics() {
  cameFromAnalytics.value = false
  switchCard(ANALYTICS_CARD_KEY)
}
const activeSubTab = ref<string>('')
const subTabOptions = computed<string[]>(() => {
  const c = cardOfCards(invoiceCards.value, activeCard.value)
  return c?.tabs || []
})
const historyPanelRef = ref<any>(null)

/** 卡片数据加载（首屏 + 增删改后强制刷新）。 */
const reloadInvoiceCards = async (force = false) => {
  await loadInvoiceCards(force)
  // 卡片集合变化后校正当前激活卡（被删的卡 / 首次加载后的真实 id）
  if (!cardOfCards(invoiceCards.value, activeCard.value)) {
    activeCard.value = invoiceCards.value.find((c) => !c.system)?.key || DEFAULT_CARD_KEY
  }
  if (activeCard.value !== HISTORY_CARD_KEY) {
    const tabs = subTabOptions.value
    const valid = tabs.length ? tabs : [cardOfCards(invoiceCards.value, activeCard.value)?.label || '']
    if (!valid.includes(filterInvoiceType.value)) {
      activeSubTab.value = valid[0] || ''
      filterInvoiceType.value = activeSubTab.value
    } else {
      activeSubTab.value = filterInvoiceType.value
    }
  }
}

/**
 * 数据分析卡主数值：本年累计价税合计（未就绪占位 `--`）。
 *
 * 第 117-B10 轮：数字与单位**分开存**。旧实现把 `万` 直接拼进字符串，
 * 整串都吃 `.dash-kpi-card__num` 的 20px 品牌绿，于是「¥609.6万」的 `万`
 * 比其它 4 张卡的 `张` / `份` 大一号且同色 —— 5 张卡的单位样式不统一。
 * 现在数字走主数值样式、单位走 `.dash-kpi-card__num span`（12px 浅灰），
 * 与「张」「份」完全同款。
 */
const analyticsTotalNum = ref('--')
const analyticsTotalUnit = ref('')
/** 分析面板是否已挂载（首次点击才拉数据，避免拖慢首屏）。 */
const analyticsMounted = ref(false)

const overviewCards = computed(() => {
  const st = overviewStats.value || {}
  // 第 107 轮：计数未就绪时给 `--` 占位。
  //
  // 旧实现用 `st || {}` 兜底 → 所有计数算成 0，首屏显示「0 张 / 0 份」，
  // 数据到达后再跳成真实数字（假 0 比占位更误导：用户会以为真的没有数据）。
  // 卡片**标题与图标**则由 store 的缓存/兜底四卡同步渲染，不等接口。
  const countsReady = !!overviewStats.value
  const catCount: Record<string, number> = {}
  for (const c of (st.by_category || [])) catCount[String(c.category)] = Number(c.count) || 0
  const fileCount = Number(st.file_count || 0)
  // 文件级失败口径：批量上传撞限流时一个文件可能一张票都提不出来，
  // 按「发票记录」计数恒为 0，必须用文件级数才能提示用户去历史记录处理。
  const extractFailedFiles = Number(st.extract_failed_files || 0)
  const parseFailed = Number(st.parse_failed || 0)
  const failed = extractFailedFiles + parseFailed
  // 第 104 轮：历史记录卡片**不再输出任何异常副文案**。
  //
  // 为什么删掉：卡片副文案的位置在语义上是「这张卡的补充说明」，而
  // 「N 份解析失败」既不是分类口径（它数的是文件），也与卡片主数值
  // （已上传份数）不成比例；用户看到「268 份 · 1 份解析失败」时第一反应是
  // 「哪 1 份？」，点进去却没有任何定位入口 —— 提示变成了负担。
  // 异常提示改由**卡片整体语义变色**承担（浅橙描边 + 柔和底色 + 图标数字同色），
  // 第一眼即可感知「这张卡有情况」，细节交给历史记录列表里的状态标签。
  const historySub = ''
  // 第 116.5 轮：历史卡三态语义色（严格优先级，红 > 黄 > 绿）。
  //   ① 红（--td-error-color）：存在解析失败或提取失败文件；
  //   ② 黄（--td-warning-color）：无失败，但存在解析中/提取中文件；
  //   ③ 无附加类（默认 .dash-kpi-card__num 品牌绿）：全部正常 —— 第 117-B9 轮
  //      移除 is-ok-surface（它会把数字压成深色，与其它 4 张卡不一致）。
  // 只用语义令牌控制描边/数字/图标，不加底色光晕（unslop：克制裁剪）。
  const runningCount = pendingFiles.value.length
  const historyTone = failed > 0 ? 'is-error-surface'
    : runningCount > 0 ? 'is-warn-surface' : ''
  return invoiceCards.value.map((c) => {
    if (c.system) {
      // 历史记录卡：计数是已上传文件数（含解析失败），点击切到页面内文件台账
      return {
        key: c.key, label: c.label, icon: c.icon,
        // 计数未就绪给占位符：`--` 比假 0 诚实（假 0 会让用户以为真没有数据）
        value: countsReady ? `${fileCount}` : '--', unit: '份',
        sub: historySub, cls: historyTone, action: 'type', typeValue: c.key,
        builtin: true,
      }
    }
    return {
      key: c.key,
      label: c.label,
      icon: c.icon,
      value: countsReady
        ? `${cardCountOfCards(invoiceCards.value, c.key, (n) => catCount[n] || 0)}`
        : '--',
      unit: '张',
      sub: '',
      cls: 'is-type',
      action: 'type',
      typeValue: c.key,
      // 第 102 轮：悬浮改名/删除对**所有业务卡**开放（含能耗/通行费/其它票据），
      // 唯一锁定的是历史记录（system）。这里恒为 false，让插槽按系统卡判定。
      builtin: false,
    }
  }).concat([
    // 第 116 轮：系统内置「数据分析」卡，恒在历史记录之后、`+` 触发条之前。
    // 用 `static: true` 让中台组件不响应 hover 编辑、无长按改名、不可删除；
    // 主数值显示本年累计价税合计（来自分析接口，未就绪时占位 `--`）。
    {
      key: ANALYTICS_CARD_KEY,
      label: '数据分析',
      icon: 'chart',
      value: analyticsTotalNum.value,
      unit: analyticsTotalUnit.value,
      sub: '',
      cls: 'is-type is-analytics',
      // 注意：**不能设 `static: true`** —— 中台组件的 onCardClick 对 static 卡直接
      // return（static 语义是「纯展示、不可点击」）。分析卡必须可点击进入面板，
      // 所以只用 `builtin: true` 表达「系统卡、不可改名/删除」。
      action: 'analytics',
      builtin: true,
      typeValue: ANALYTICS_CARD_KEY,
    } as any,
  ])
})

/** 切卡片：重置子标签、日期回到当月、清空多选。 */
function switchCard(key: string) {
  // 第 116 轮：数据分析是系统内置虚拟卡（不在 invoiceCards 里），需单独放行。
  const isAnalytics = key === ANALYTICS_CARD_KEY
  const next = isAnalytics
    ? ANALYTICS_CARD_KEY
    : (cardOfCards(invoiceCards.value, key) ? key : DEFAULT_CARD_KEY)
  if (next === activeCard.value) return
  activeCard.value = next
  clearSelectionSafe()
  if (isAnalytics) {
    // 分析面板自带筛选栏，不与列表筛选联动；首次进入才拉聚合数据。
    analyticsMounted.value = true
    return
  }
  // 第 99 轮：税率筛选只服务通行费。切到别的卡片必须清空它的值，
  // 否则筛选器虽然不再渲染，过滤条件仍在生效（列表被一个看不见的条件过滤）。
  if (!isTollCard.value) taxRateFilter.value = ''
  if (next === HISTORY_CARD_KEY) {
    // 历史记录没有分类维度：不动 filterInvoiceType，避免无谓的列重建。
    loadInvoiceOverview()
    return
  }
  activeSubTab.value = defaultCategoryOfCards(invoiceCards.value, next)
  filterInvoiceType.value = activeSubTab.value
  // 切卡片默认回到"当月"——这是本轮的性能与可读性主诉求（历史月份可手动改/清空）
  dateRange.value = defaultRollingMonthRange()
}

/**
 * 分析面板穿透：跳回业务列表并套上分类/月份筛选。
 */
function onAnalyticsDrill(payload: {
  category?: string
  month?: number
  cardId?: string
  seller?: string
  keyword?: string
  history?: boolean
  context?: AnalyticsContextSnapshot
}) {
  // 第 117-B11 轮：先把分析上下文存下来，返回时据此恢复原视角。
  if (payload.context) analyticsReturnContext.value = payload.context

  // ① 提取异常 → 切历史记录并按文件名搜索
  if (payload.history) {
    activeCard.value = HISTORY_CARD_KEY
    // 历史面板自带搜索框，通过关键字轴带入
    keyword.value = payload.keyword || ''
    MessagePlugin.success(payload.keyword ? `已在历史记录中搜索「${payload.keyword}」` : '已跳转至历史记录')
    return
  }

  // 穿透进来即标记来源（第 117-B6 轮）：后续列表页据此显示「返回数据分析」。
  cameFromAnalytics.value = true

  // ② 找到该分类所属卡片并切过去
  //
  // 必须走 `switchCard` 而不是直接赋 `activeCard`：切卡片要连带处理
  // 税率筛选清空、列重建、overview 刷新等一整套副作用，直接赋值会留下
  // 上一张卡片的状态（例如通行费的税率筛选仍生效 → 列表被看不见的条件过滤）。
  const target = payload.category
    ? invoiceCards.value.find((c) => !c.system && (c.tabs || []).includes(payload.category!))
    : null
  const cardKey = payload.cardId || target?.key || DEFAULT_CARD_KEY
  switchCard(cardKey)

  // ③ 强制覆盖子标签与筛选 —— 必须放在 switchCard **之后**。
  //
  // switchCard 末尾会把 activeSubTab 重置为该卡片的默认子分类、日期重置为
  // 「近一月」。穿透的目标分类（如 `水费发票`）通常不是默认子分类，
  // 若先设置再切卡，会被默认值覆盖掉 → 列表落到默认分类 + 近一月，
  // 表现就是「跳过去是一张空表、且没有高亮标签」。
  if (payload.category) {
    activeSubTab.value = payload.category
    filterInvoiceType.value = payload.category
  }

  // ④ 日期范围：只有明确指定月份才限定；否则**清空**。
  //
  // 供应商穿透常常发生在历史月份，被「近一月」挡住就是空表。
  // 清空后由用户自己收窄，比猜一个区间更可靠。
  if (payload.month) {
    const y = new Date().getFullYear()
    const mm = String(payload.month).padStart(2, '0')
    const lastDay = new Date(y, payload.month, 0).getDate()
    dateRange.value = [`${y}-${mm}-01`, `${y}-${mm}-${String(lastDay).padStart(2, '0')}`]
  } else if (payload.seller || payload.keyword) {
    dateRange.value = []
  }

  // ⑤ 供应商 / 票号 → 填搜索框
  const kw = payload.seller || payload.keyword || ''
  if (kw) keyword.value = kw
  MessagePlugin.success(kw ? `已跳转并按「${kw}」筛选` : '已跳转至对应发票列表')
}

/**
 * 分析工作台「查看详情」→ 复用发票详情抽屉（第 117-B 轮）。
 *
 * 为什么合成一条 `InvoiceRow` 而不是另写一个只读弹窗：
 *   详情抽屉承载字段配置（按分类的 subs）、编辑保存、PDF 源文件预览等
 *   一整套业务能力。再造一个「分析专用详情」必然与它口径分叉（字段少几个、
 *   金额格式化不一致），用户会看到同一张票两个样子。
 *
 * 关键字段只传定位用的：`knowledgeId` / `invoiceNo` / `invoiceDate` /
 * `invoiceType`（决定字段组）。剩下的金额、购销方由 `getKnowledgeDetails`
 * 按票号精确回填，因此这里不需要也不应该猜。
 */
function onAnalyticsOpenDetail(record: AnalyticsDrillRecord) {
  if (!record?.knowledge_id) {
    MessagePlugin.warning('该记录缺少源文件标识，无法打开详情')
    return
  }
  /**
   * 优先复用列表里**同一 knowledgeId 的真实行**（第 117-B3 轮修复）。
   *
   * 为什么必须回查而不是就地合成：详情抽屉的「提取状态」来自 `statusOf(row)`，
   * 它读的是 `row.extractStatus`。就地合成的行只能填 `''`，`extractStatusOf`
   * 遇到空值一律落到 `pending` → 抽屉显示「待提取」，而列表里同一张票明明
   * 是绿色「提取成功」。同一张票两处状态矛盾，是比「信息少」严重得多的缺陷。
   *
   * 回查成本为零：`invoiceRows` 就是列表已归一好的行（含记录级 extract_status），
   * 且分析页的数据范围与列表同源。
   */
  const hit = invoiceRows.value.find((r) => r.knowledgeId === record.knowledge_id)
  if (hit) {
    // 票号/分类以分析记录为准（它可能来自某个未加载进当前列表的分类视角），
    // 但状态、文件信息、明细一律沿用真实行。
    void openDetail({
      ...hit,
      invoiceNo: record.invoice_no || hit.invoiceNo,
      invoiceDate: record.invoice_date || hit.invoiceDate,
      invoiceType: record.category || hit.invoiceType,
      category: record.category || hit.category,
    })
    return
  }
  const row: InvoiceRow = {
    rowKey: `analytics-${record.knowledge_id}-${record.invoice_no || ''}`,
    knowledgeId: record.knowledge_id,
    fileName: record.title || '',
    fileType: '',
    parseStatus: 'completed',
    summaryStatus: '',
    // 回查失败时的兜底：分析明细只出现在「已提取出数据」的记录上，
    // 因此记录级状态必然是 success（空串会让抽屉误显示「待提取」）。
    extractStatus: 'success',
    kind: 'invoice',
    invoiceNo: record.invoice_no || '',
    invoiceDate: record.invoice_date || '',
    // 分类决定抽屉里的字段组（六同步口径），必须带上
    invoiceType: record.category || '',
    category: record.category || '',
    totalAmount: Number(record.total_amount) || 0,
    tax: Number(record.tax) || 0,
    sellerName: record.seller_name || '',
    fields: record.plate_no ? { plate_no: record.plate_no } : {},
  }
  void openDetail(row)
}

const onOverviewCardClick = (card: any) => {
  switchCard(String(card?.typeValue || card?.key || ''))
}

// ---------------------------------------------------------------------------
// 第 99 轮：动态卡片交互（常驻新增槽 / 悬浮改名删除 / 长按兼容）
// ---------------------------------------------------------------------------
/**
 * 第 102 轮：添加卡片 = 历史记录右侧的窄触发条（36×96），轻移/点击原地展开为 220×96。
 *
 * 为什么保留 200ms 延时而不是即时展开：
 *   鼠标从左侧卡片划到别处时必定经过这条触发条，即时展开会让整排卡片
 *   每次划过都闪一下宽度变化。200ms 是「停留意图」的下限，短于它按路过处理。
 *
 * 为什么用 width 过渡（unslop 通常不建议动 width）：
 *   需求明确要求「原地平滑展开」，且这里是**单个固定高度**的小元素，
 *   展开不引起兄弟节点重排（它在最后一位，历史记录在它左侧），实测无抖动。
 */
const ADD_CARD_EXPAND_MS = 200
/**
 * 收起防抖窗口（第 110 轮）。
 *
 * 窄屏（1024~1366）卡片栏横向溢出时，`+` 触发条展开 36 → 220 会同时改变
 * 容器 scrollWidth 与触发条自身的视口位置；`scrollToEnd()` 的平滑滚动又在
 * 之后 300~400ms 内持续移动它。指针一动不动，命中测试却会瞬时判成「离开」
 * → 立刻收起 → 滚动回退 → 指针重新命中 → 展开……形成 1↔0 震荡。
 *
 * 所以离开不立即收起，而是等 220ms：期间指针再进入、进入输入态、或
 * 仍停留在触发条真实 boundingClientRect 内，一律取消收起。
 */
const ADD_CARD_COLLAPSE_MS = 220
/**
 * 展开 + 滚动期间的免收起窗口（第 110 轮）。
 *
 * 覆盖「宽度过渡 180ms + scrollToEnd 首次动画 + 400ms 后的补滚」这三段位移，
 * 这段时间内的 mouseleave 一律忽略，交给窗口结束后的防抖再判定。
 */
const ADD_CARD_LOCK_MS = 460

const addCardExpanded = ref(false)
let addCardTimer: ReturnType<typeof setTimeout> | null = null
/** 收起防抖计时器（可取消）。 */
let addCardCollapseTimer: ReturnType<typeof setTimeout> | null = null
/** 免收起窗口截止时刻（performance.now 基准）。 */
let addCardLockUntil = 0
/** 最近一次指针位置：mouseleave 之后用它复核「指针是否仍在卡片内」。 */
let addCardPointer: { x: number; y: number } | null = null
let addCardPointerHandler: ((e: MouseEvent) => void) | null = null

/** 卡片栏组件句柄：展开添加卡时需要它把视口滚到最右（第 105 轮）。 */
const kpiGroupRef = ref<{ scrollToEnd: () => void; pinCard: (key: string) => void } | null>(null)

/**
 * 展开添加卡并把它滚进可视区（第 105 轮）。
 *
 * 最右侧触发条从 36px 展开成 220px 时会把容器撑宽，但滚动位置不动 ——
 * 展开后的卡片有半个身子在可视区外（真机表现为输入框被右边界裁掉一半）。
 * 这里在展开后等一帧（DOM 宽度已更新）再把 scrollLeft 推到最右，
 * 左侧卡片顺势左移，添加卡完整露出。
 */
function expandAddCard() {
  if (addCardExpanded.value) return
  addCardExpanded.value = true
  // 免收起窗口 + 指针跟踪：展开会移动触发条自身，必须由真实指针位置而非
  // 浏览器的 enter/leave 事件来判定「用户还在不在卡片上」。
  addCardLockUntil = performance.now() + ADD_CARD_LOCK_MS
  bindAddCardPointer()
  // 等**宽度真正到位**再滚。
  //
  // 时序陷阱（真机实测）：展开态宽度由 CSS `transition: width .18s` 驱动，
  // scrollWidth 在过渡期间持续增长（36 → 220，容器 maxScroll 从 562 涨到 746）。
  // 只等一两帧就调 scrollToEnd，滚到的是**过渡早期**的 maxScroll（562），
  // 滚动结束后宽度还在长，添加卡右边缘仍被裁（实测 right 2064 > 容器 1888）。
  //
  // 做法：轮询等 maxScroll 稳定（连续两次相同）再滚，最多等 400ms。
  let lastMax = -1
  let stable = 0
  let tickCount = 0
  const tick = () => {
    const el = document.querySelector('.dash-kpi-group') as HTMLElement | null
    const max = el ? el.scrollWidth - el.clientWidth : 0
    if (max === lastMax) stable += 1
    else { stable = 0; lastMax = max }
    if (stable >= 2) {
      kpiGroupRef.value?.scrollToEnd()
      return
    }
    if (++tickCount > 20) {   // 兜底：约 400ms 后无论如何滚一次
      kpiGroupRef.value?.scrollToEnd()
      return
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

function clearAddCardTimer() {
  if (addCardTimer) {
    clearTimeout(addCardTimer)
    addCardTimer = null
  }
}

function clearAddCardCollapse() {
  if (addCardCollapseTimer) {
    clearTimeout(addCardCollapseTimer)
    addCardCollapseTimer = null
  }
}

/** 触发条当前的真实矩形（展开态是整个 220px 卡片）。 */
function addCardSlotRect(): DOMRect | null {
  const el = document.querySelector('[data-card-add-slot]') as HTMLElement | null
  return el ? el.getBoundingClientRect() : null
}

/** 指针是否仍落在触发条矩形内 —— 兜底判据，杜绝事件与几何不一致导致的抽搐。 */
function addCardPointerInside(): boolean {
  const rect = addCardSlotRect()
  const pt = addCardPointer
  if (!rect || !pt) return false
  return pt.x >= rect.left && pt.x <= rect.right && pt.y >= rect.top && pt.y <= rect.bottom
}

/** 指针跟踪只在展开期间挂载，收起即卸，避免页面级常驻监听。 */
function bindAddCardPointer() {
  if (addCardPointerHandler) return
  addCardPointerHandler = (e: MouseEvent) => {
    addCardPointer = { x: e.clientX, y: e.clientY }
    // 只有指针**真的回到触发条矩形内**才撤销待执行的收起。
    // 无条件撤销会出大问题：mouseleave 之后浏览器还会补发一次目标位置的
    // mousemove（指针停在页面别处），那一发会把刚排上的收起取消掉，
    // 触发条就永久停在展开态（第 110 轮真机实测）。
    if (addCardCollapseTimer && addCardPointerInside()) clearAddCardCollapse()
  }
  document.addEventListener('mousemove', addCardPointerHandler, { passive: true })
}

function unbindAddCardPointer() {
  if (!addCardPointerHandler) return
  document.removeEventListener('mousemove', addCardPointerHandler)
  addCardPointerHandler = null
  addCardPointer = null
}

/**
 * 计划一次收起；到点时再复核四件事，任何一条不满足都不收：
 * ① 免收起窗口已过；② 不在新建输入态；③ 焦点不在触发条内；
 * ④ 指针已真正离开触发条矩形（几何兜底）。
 */
function scheduleAddCardCollapse(delay: number) {
  clearAddCardCollapse()
  addCardCollapseTimer = setTimeout(() => {
    addCardCollapseTimer = null
    const waitLeft = addCardLockUntil - performance.now()
    if (waitLeft > 0) {
      // 还在展开/滚动窗口里：等窗口结束再判一次，期间绝不收起
      scheduleAddCardCollapse(waitLeft + 40)
      return
    }
    if (addCardEditing.value) return
    const active = document.activeElement as HTMLElement | null
    if (active && active.closest('[data-card-add-slot]')) return
    if (addCardPointerInside()) return
    // 四道复核全过才真正收起 —— 与显式收起共用同一个出口
    collapseAddCard()
  }, Math.max(0, delay))
}

/**
 * 收起触发条（所有显式收起的唯一出口）。
 *
 * 计时器与指针监听必须一起清：只置 ref 会把「待执行的收起」与
 * 页面级 mousemove 监听留在原地，之后任何一次移动都会再触发一次判定。
 */
function collapseAddCard() {
  clearAddCardTimer()
  clearAddCardCollapse()
  unbindAddCardPointer()
  addCardExpanded.value = false
}

/** 鼠标移入触发条：停留满 200ms 后展开。 */
function onAddCardEnter() {
  // 指针回来了：撤销任何待执行的收起（这是防抖的意义所在）
  clearAddCardCollapse()
  if (addCardExpanded.value || addCardEditing.value) return
  clearAddCardTimer()
  addCardTimer = setTimeout(() => {
    addCardTimer = null
    expandAddCard()
  }, ADD_CARD_EXPAND_MS)
}

/**
 * 鼠标离开：延迟 220ms 再判定是否收起（第 110 轮）。
 *
 * 直接置 false 就是震荡的来源：展开/滚动过程中浏览器会补发一次离开，
 * 收起后位置回退又立刻补发一次进入。
 */
function onAddCardLeave() {
  clearAddCardTimer()
  if (addCardEditing.value) return
  scheduleAddCardCollapse(ADD_CARD_COLLAPSE_MS)
}

/** 点击：立即展开并进入输入态。 */
function onAddCardClick() {
  if (addCardEditing.value) return
  clearAddCardTimer()
  expandAddCard()
  startAddCard()
}

const addCardEditing = ref(false)
const addCardName = ref('')
/** 新建卡片输入框实例（进入编辑态后自动聚焦）。 */
const addCardInputRef = ref<any>(null)
/** 新建态的文档级监听句柄（点外部 / Esc 收口）。 */
let addCardOutsideHandler: ((e: MouseEvent) => void) | null = null
const editingCardKey = ref('')
const editingCardName = ref('')
const deleteCardVisible = ref(false)
const deleteCardTarget = ref<any>(null)

/**
 * 第 104 轮：卡片操作图标的悬停达显阈值（3 秒）。
 *
 * 编辑/删除是低频且不可逆的操作。此前鼠标一移入卡片就浮现两个图标，
 * 整排卡片在浏览时持续闪烁，误点概率也高。改为「指针停留满 3 秒」后，
 * 日常点击切卡完全不受影响，只有真正停下来想改卡的用户才会看到入口。
 */
const CARD_HOVER_REVEAL_MS = 3000

/** 卡片改名输入框实例（进入编辑态后自动聚焦，用户无需再点一次）。 */
const cardRenameInputs = new Map<string, any>()
function setCardRenameInput(key: string, el: any) {
  if (el) cardRenameInputs.set(key, el)
  else cardRenameInputs.delete(key)
}
async function focusCardRenameInput(key: string) {
  await nextTick()
  const inst = cardRenameInputs.get(key)
  // TDesign Input 暴露 focus()；原生 input 走 el.focus()
  const fn = inst?.focus || inst?.$el?.focus
  if (typeof fn === 'function') {
    try { fn.call(inst) } catch { /* 聚焦失败不影响编辑态 */ }
  }
}

/** 关闭删除气泡（同时解除卡片操作区的锁定）。 */
function closeDeleteCard() {
  deleteCardVisible.value = false
  deleteCardTarget.value = null
}

/** Esc 取消改名：丢弃草稿并恢复原卡片展示。 */
function cancelCardRename() {
  editingCardKey.value = ''
  editingCardName.value = ''
}

function startAddCard() {
  addCardEditing.value = true
  addCardName.value = ''
  // 进入编辑态立刻聚焦：用户点「+」的意图就是「现在起个名字」，
  // 不该再让他点一次输入框（真机反馈的第一处多余动作）。
  nextTick(() => {
    const inst: any = addCardInputRef.value
    try {
      // TDesign Input 暴露 focus()；拿不到实例时退回原生 $el.focus()
      if (typeof inst?.focus === 'function') inst.focus()
      else if (typeof inst?.$el?.focus === 'function') inst.$el.focus()
    } catch { /* 聚焦失败不影响编辑态 */ }
  })
  bindAddCardOutside()
}

/**
 * 新建卡片的「点外部即收口」兜底（第 109 轮）。
 *
 * 为什么不能只靠输入框的 `@blur`：用户可能根本没点进输入框就移开鼠标去点别处，
 * 此时输入框从未获得焦点，也就永远不会触发 blur —— 新建态会一直挂着，
 * 触发条停在展开的输入框形态，看起来像卡死。
 *
 * 用文档级 `mousedown` **捕获阶段**判定点击是否落在新建区域之外：
 * 捕获阶段先于任何冒泡处理执行，不受卡片 `@click.stop` 影响，信号一定到手。
 */
function bindAddCardOutside() {
  clearAddCardOutside()
  // 延到下一个宏任务：本次「+」点击的 mousedown 已经发生，
  // 立刻注册会被同一次交互判成点外部而当场取消。
  setTimeout(() => {
    if (!addCardEditing.value) return
    addCardOutsideHandler = (e: MouseEvent) => onAddCardOutside(e)
    document.addEventListener('mousedown', addCardOutsideHandler, true)
    document.addEventListener('keydown', addCardEscHandler, true)
  }, 0)
}

function clearAddCardOutside() {
  if (addCardOutsideHandler) {
    document.removeEventListener('mousedown', addCardOutsideHandler, true)
    addCardOutsideHandler = null
  }
  document.removeEventListener('keydown', addCardEscHandler, true)
}

/** 点外部：空名收起、非空自动提交（与失焦同一套分流）。 */
function onAddCardOutside(e: MouseEvent) {
  if (!addCardEditing.value) return
  const t = e.target as HTMLElement | null
  if (t && t.closest('[data-card-add-slot]')) return
  if (!addCardName.value.trim()) cancelAddCard()
  else void commitAddCard()
}

/** Esc：无条件取消并恢复为「+」触发条。 */
function addCardEscHandler(e: KeyboardEvent) {
  if (e.key !== 'Escape' || !addCardEditing.value) return
  e.stopPropagation()
  cancelAddCard()
}

/** Esc 取消新增（不落库、不残留空卡），并收回触发条。 */
function cancelAddCard() {
  clearAddCardOutside()
  addCardEditing.value = false
  addCardName.value = ''
  collapseAddCard()
}

/** 失焦/回车保存新卡片；后端同事务创建 1 个同名初始分组（字段为空）。 */
async function commitAddCard() {
  const name = addCardName.value.trim()
  if (!addCardEditing.value) return
  if (!name) {
    cancelAddCard()
    return
  }
  clearAddCardOutside()
  addCardEditing.value = false
  collapseAddCard()
  try {
    const res: any = await createInvoiceCard({ name })
    const rows = Array.isArray(res?.data) ? res.data : []
    if (rows.length) setInvoiceCards(rows)
    addCardName.value = ''
    MessagePlugin.success(`已新增分类「${name}」`)
    await reloadInvoiceCards(true)
    // 新增后自动切到新卡，用户可立即配置字段
    const hit = invoiceCards.value.find((c) => c.label === name)
    if (hit) switchCard(hit.key)
  } catch (e: any) {
    MessagePlugin.error(e?.message || '新增分类失败')
  }
}

/** 悬浮「改名」入口：直接进入行内编辑（与长按同一编辑态）。
 *  第 102 轮：内置业务卡（能耗/通行费/其它票据）也允许改名，仅历史记录锁定。 */
function startRenameCard(card: any) {
  const target = cardOfCards(invoiceCards.value, String(card?.key || ''))
  if (!target || target.system) return
  editingCardKey.value = target.key
  editingCardName.value = target.label
  focusCardRenameInput(target.key)
}

/** 长按 3 秒进入编辑态（兼容入口；仅系统卡不响应）。 */
function onCardLongPress(card: any) {
  const target = cardOfCards(invoiceCards.value, String(card?.typeValue || card?.key || ''))
  if (!target || target.system) return
  editingCardKey.value = target.key
  editingCardName.value = target.label
  focusCardRenameInput(target.key)
}

/**
 * 提交改名：失焦 / 回车都会走到这里。
 *
 * 第 104 轮修复的关键点是**无条件先退出编辑态**：旧实现把「清空 editingCardKey」
 * 写在请求之后，一旦 updateInvoiceCard 抛错（名称重复/网络抖动），编辑遮罩
 * 就一直盖在卡片上，用户点哪都没反应 —— 表现为「点了编辑就再也退不出去」。
 * 现在先退出、再落库，失败只弹提示，卡片恢复原样。
 * 名称未变则直接退出，不发多余请求。
 */
async function commitCardRename() {
  const key = editingCardKey.value
  const name = editingCardName.value.trim()
  if (!key) return
  const card = cardOfCards(invoiceCards.value, key)
  // 先退出编辑态（无论后面成功或失败）
  editingCardKey.value = ''
  editingCardName.value = ''
  if (!card || !name || name === card.label) return
  try {
    const res: any = await updateInvoiceCard(key, { name })
    const rows = Array.isArray(res?.data) ? res.data : []
    if (rows.length) setInvoiceCards(rows)
    MessagePlugin.success('分类已重命名')
    await reloadInvoiceCards(true)
    // 改名会级联分类名：当前若停在该卡片，需要同步 filterInvoiceType
    if (activeCard.value === key) {
      activeSubTab.value = defaultCategoryOfCards(invoiceCards.value, key)
      filterInvoiceType.value = activeSubTab.value
      await reloadColumns(true)
      loadFiles(true)
    }
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重命名失败')
  }
}

function askDeleteCard(card: any) {
  const target = cardOfCards(invoiceCards.value, String(card?.key || ''))
  if (!target) return
  if (target.system) {
    MessagePlugin.warning('历史记录卡片不可删除')
    return
  }
  // 第 106 轮：先同步钉住这张卡的操作组，再置气泡可见。
  // 否则指针移向气泡时先触发 pointerleave，而 pinnedKey 是 prop、下一帧才到，
  // 中间那一帧「既没悬停也没 pin」→ 操作组被 v-if 卸载 → 气泡一闪而逝。
  kpiGroupRef.value?.pinCard(String(target.key || ''))
  deleteCardTarget.value = target
  deleteCardVisible.value = true
}

async function doDeleteCard() {
  const target = deleteCardTarget.value
  closeDeleteCard()
  if (!target) return
  try {
    const res: any = await deleteInvoiceCard(target.key)
    const rows = Array.isArray(res?.data) ? res.data : []
    if (rows.length) setInvoiceCards(rows)
    MessagePlugin.success('分类已删除')
    await reloadInvoiceCards(true)
    await reloadColumns(true)
    loadFiles(true)
  } catch (e: any) {
    // 后端守卫：卡片下任一分类存在记录时返回 409
    MessagePlugin.warning(e?.message || '当前分类存在记录，无法删除')
  }
}

// ---- 设置抽屉：一卡一设 ----
const settingsCard = computed(() => {
  if (activeCard.value === HISTORY_CARD_KEY) return null
  return cardOfCards(invoiceCards.value, activeCard.value) || null
})
const settingsCategory = computed(() => activeSubTab.value)

/** 列宽实时预览：抽屉里改列宽时立即套用到当前分类的列定义。 */
function onSettingsWidthPreview(payload: { category: string; widths: Record<string, number> }) {
  if (payload.category !== filterInvoiceType.value) return
  const map = payload.widths || {}
  // customColumns 是列表列的权威草稿：宽度改了直接生效（effectiveColumns 会重算）
  customColumns.value = customColumns.value.map((c: any) => {
    const w = map[c.key]
    if (w === undefined) return c
    return { ...c, width: Number(w) || 0 }
  })
}

/**
 * 切子标签：列表按该子分类过滤，**保留当前日期区间**。
 *
 * 为什么不像切卡片那样重置当月：同一张卡片内的四个标签是"同一批数据的四个分区"，
 * 用户往往清空日期后逐个标签对账（本月/历史都要看）。每切一次就把日期打回当月，
 * 会让"清空后切标签"变成永远只看到当月，与"可查看历史月份"的诉求直接冲突。
 */
function onSubTabChange(v: any) {
  const next = String(v || '')
  const tabs = subTabOptions.value
  activeSubTab.value = tabs.includes(next) ? next : (tabs[0] || '')
  filterInvoiceType.value = activeSubTab.value
  clearSelectionSafe()
}

// 工具栏「更多操作」：字段配置 / 提取规则设置 / 删除历史
const taxRateFilter = ref<number | string>('')
const taxRateOptions = ref<Array<{ value: string | number; label: string }>>([])
// 第 97 轮：全发票卡片默认「当月开票日期」。清空后看全部历史（接口带 date_range_all）
const dateRange = ref<Array<string>>(defaultRollingMonthRange())
// 第 117-B12 轮：所属期筛选（YYYY-MM 单月；后端同时支持 period_from / period_to 区间）
const periodMonth = ref('')

// ---- BusinessFilterBar（P1-3）：4 个筛选器改为 FilterFieldSpec 声明 ----
// 扁平筛选态与上面四个 ref 双向桥接，组件只发不可变更新；
// 页面原有的筛选语义（AND 复合查询、300ms 防抖）保持不变。
// 分类专属字段的筛选值（键 = `field:<列key>`，如 `field:plate_no`）。
// 与固定项分开存：固定项各自有语义化的 ref，动态项的键由分类决定、
// 数量随分类变化，塞进同一个对象会让「清空筛选」逻辑变复杂。
const fieldFilterValues = ref<Record<string, string>>({})

const filterState = computed<FilterState>({
  get: () => ({
    keyword: keyword.value,
    invoiceType: filterInvoiceType.value,
    taxRate: taxRateFilter.value,
    dateRange: dateRange.value,
    periodMonth: periodMonth.value,
    // 展开动态键，BusinessFilterBar 按 spec.key 直接读写
    ...fieldFilterValues.value,
  }),
  set: (v) => {
    keyword.value = String(v?.keyword ?? '')
    filterInvoiceType.value = String(v?.invoiceType ?? '')
    taxRateFilter.value = v?.taxRate ?? ''
    dateRange.value = Array.isArray(v?.dateRange) ? v.dateRange : []
    periodMonth.value = String(v?.periodMonth ?? '')
    fieldFilterValues.value = pickFieldFilterValues(v || {})
  },
})
const filterFields = computed<FilterFieldSpec[]>(() => [
  { key: 'keyword', type: 'keyword', placeholder: '搜索全部字段' },
  // 分类专属字段（车牌号 / 车辆类型）：由当前分类的列定义派生，六同步第 ② 环。
  // 顺序放在关键词之后、税率之前 —— 视觉上是「搜索｜分类字段｜税率｜日期」。
  ...buildInvoiceFieldFilterSpecs(customColumns.value),
  // 第 99 轮：税率筛选**仅通行费发票**保留。
  //
  // 理由：税率是通行费票据的核心对账维度（同一条高速可能 3%/9% 并存），
  // 而能耗（电/水/气/油）与其它票据（办公/快递/收据）的税率几乎恒定，
  // 留着只占宽度、制造「筛选了却什么都筛不掉」的困惑。
  ...(isTollCard.value
    ? [{ key: 'taxRate', type: 'select' as const, placeholder: '税率筛选', icon: 'percent', options: taxRateOptions.value }]
    : []),
  { key: 'dateRange', type: 'date-range', placeholders: ['开票开始', '开票结束'], icon: 'time' },
  // 第 117-B12 轮：按所属期筛选（月粒度单控件 —— 1280 下两个起止控件会把工具栏挤溢出）
  { key: 'periodMonth', type: 'month' as const, placeholder: '所属期', clearable: true },
])
const onVisibleColKeysChange = (keys: string[]) => { visibleColKeys.value = keys }

// 列表列取值：通用 colValue 只看 row[key] 与 row.fields[key]，而分类子列
// （车牌号/车辆类型/通行日期起止等 plate_no/vehicle_type/travel_from/travel_to）
// 实际存在**明细行** items[0][key] 里——新数据不再冗余写 fields 扩展桶，
// 导致「车牌号」等列长期渲染为空。此处补一层 items[0] 回退，只作用于发票列表。
/**
 * 列表列取值（原文）。
 *
 * 注意这里**不做展示格式化**：调用方（cell / 列宽估算 / 尾行汇总）需要原始值。
 * 展示口径统一由下面的 invoiceColValue 收口。
 */
/**
 * 引用字段的取值映射：字段 key → source。
 *
 * 只收 `mode:'field'` 且 scope 明确的历史记录引用 —— 其它模块的引用（费用清单等）
 * 有自己的取值链路，不能在这里抢。
 */
const refSourceByKey = computed(() => {
  const m = new Map<string, any>()
  for (const c of customColumns.value as any[]) {
    const src = c?.source
    if (!src || String(src.mode || 'field') !== 'field') continue
    m.set(String(c.key), src)
  }
  return m
})

/**
 * 解析引用字段值（列表单元格 / 详情抽屉 / 打印 / 导出共用）。
 *
 * 返回 `undefined` 表示「不是引用字段」，调用方继续走原有取值链；
 * 返回空串表示「是引用字段但源文件没有值」—— 列表按惯例显示 `-`。
 */
const refFieldValue = (row: any, key: string): string | undefined => {
  const src = refSourceByKey.value.get(String(key))
  if (!src) return undefined
  if (isHistorySource(src)) return historyFieldValue(String(src.field), row) ?? ''
  // 其它 scope 的引用暂不在这里解析（没有稳定的跨记录取值上下文）
  return undefined
}

const invoiceColRawValue = (row: any, key: string): any => {
  const ref = refFieldValue(row, key)
  if (ref !== undefined) return ref
  const v = colValue(row, key)
  if (v !== '-') return v
  // 键名归一兜底：列 key 可能来自分类 subs 的 snake_case（invoice_code），
  // 而行数据是 camelCase（invoiceCode）。不兜这一下，列会整列为空。
  for (const alt of [toCamelKey(key), toSnakeKey(key)]) {
    if (alt === key) continue
    const av = colValue(row, alt)
    if (av !== '-') return av
  }
  const it = Array.isArray(row?.items) ? row.items[0] : null
  if (!it || typeof it !== 'object') return '-'
  // 明细子列在 API 里是 items[0].extra[key]（如 plate_no/vehicle_type/travel_from），
  // 兼容平铺在 items[0][key] 的历史结构。
  const iv = it[key] !== undefined ? it[key] : it.extra?.[key]
  return iv === undefined || iv === null || iv === '' ? '-' : iv
}

/**
 * 列表列取值（展示口径，第 110 轮）。
 *
 * 多选枚举在记录里是 `string[]`。TDesign 的默认 cell 渲染对数组是「逐项拼文本」，
 * 于是 `["高中","大学"]` 上屏成「高中大学」——读起来像一个词，用户无法分辨是两项。
 * 列表、导出、打印必须同一套顿号口径，所以在**唯一出口**收口，而不是每个 cell 各写一遍。
 */
const invoiceColValue = (row: any, key: string): any => {
  const raw = invoiceColRawValue(row, key)
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x ?? '').trim()).filter(Boolean).join('、')
  }
  return raw
}

const tableColumns = computed(() => {
  const cols: any[] = [{ colKey: 'row-select', type: 'multiple', width: 46 },
    { colKey: 'serial-number', title: '', width: 44 }]
  const vis = visibleColDefs.value
  const rows = filteredRows.value.filter(r => r.kind !== 'pending')
  vis.forEach((c) => {
    // 列宽：字段配置 width>0 固定（clamp 60~400）；0/未配置按内容自适应（封顶 150）。
    // 自适应估算必须与单元格实际渲染文本一致：状态列渲染 statusOf 中文标签（非原始英文值），
    // 否则空/英文状态值会把列宽压到表头宽度导致中文 tag 截断。
    // 第 94 轮：状态 / 标签列是胶囊型，文本估算看不见 <t-tag> 的左右内距、边框与图标，
    // 走 columnWidthFor({ kind: 'tag' }) 把这些 chrome 一并算进列宽（真机「提取成功」贴边被裁）。
    const rp = c.remarkPart
    // 只有真正渲染 <t-tag> 的列才吃标签 chrome；发票号列平时是纯文本（占位徽标是少数），
    // 给它加 34px 会让每一行都白白变宽。
    const tagKind = c.key === 'extractStatus' || c.key === 'tags'
    const w = columnWidthFor({
      width: c.width,
      label: c.label,
      kind: tagKind ? 'tag' : 'text',
      // dataType 必须下传：多行文本（备注/说明）走固定中等宽，漏传会让整段文本被按
      // 最长单行估宽（要么荒谬宽、要么 220 夹住后折行难看）
      dataType: (c as any).dataType,
      values: rows.map(r => {
        if (rp) return remarkPartOf(r.remark || '', rp)
        if (c.key === 'items') return itemsTextOf(r)
        if (c.key === 'taxRate') return rateTextOf(r)
        if (c.key === 'extractStatus') { const s = statusOf(r).label; return s === '--' ? '' : s }
        // 标签列渲染的是「首个标签名 + 溢出计数」，估宽必须按渲染文本而不是原始数组
        if (c.key === 'tags') {
          const list = rowTags(r)
          if (!list.length) return '+ 标签'
          return list.length > 1 ? `${list[0].name} +${list.length - 1}` : list[0].name
        }
        return invoiceColValue(r, c.key)
      }),
    })
    // 多行文本列（data_type=textarea，如备注/说明）关闭 ellipsis 并换行完整展示；
    // 其余列保持单行截断 + 悬浮全文，避免长文本把行高撑乱。
    // dataType 随列下传：tableScrollOf 据此判断是否要关掉固定行高（多行文本必须逐行测高）。
    const colBase = {
      colKey: c.key,
      title: c.label,
      ellipsis: ellipsisOf(c as any),
      className: cellClassOf(c as any),
      dataType: (c as any).dataType,
    }
    // 第 84 轮：所有列固定 width（原来是最后一列拿 minWidth 吸收富余，
    // 导致最后一列被拉宽 100+px）。富余交给末尾隐形 spacer 列。
    const base: any = { ...colBase, width: w }
    // 无标准存储位字段（收款方式/收款事由/审核…）：数据存于 remark「字段名：值」片段，按片段渲染
    // TDesign cell 签名为 (h, { row })，第一参是 createElement，row 在第二参 props 中
    if (rp) {
      base.cell = (_h: any, { row }: any) => remarkPartOf(row?.remark || '', rp) || '-'
    } else if (['amount', 'tax', 'totalAmount'].includes(c.key)) {
      // 金额类字段统一格式化（千分位 + 两位小数），消除自定义分类 colKey 不匹配
      // #amount 插槽导致的显示差异；所有分类风格一致。
      base.cell = (_h: any, { row }: any) => {
        const v = invoiceColValue(row, c.key)
        return v === '-' ? '-' : formatAmount(Number(v))
      }
    } else if (!INVOICE_FIELD_LABELS[c.key]) {
      // 自定义动态字段列（如通行费发票「车牌号」）：数据存于 row.fields 扩展桶，
      // TDesign 默认只读 row[colKey] 不查 fields，导致这类列长期渲染为空。
      // 内置契约键列（invoiceNo/sellerTaxNo/items…）走 #colKey 具名插槽，不在此列。
      base.cell = (_h: any, { row }: any) => invoiceColValue(row, c.key)
    }
    // 第 46 轮：时间/日期列统一格式化，覆盖上面的默认 cell，
    // 禁止 2026-11-07T20:12:33.37663+08:00 这类 ISO 原串出现在列表里。
    const colLabel = String(c.label || (c as any).title || c.key || '')
    if (/时间|日期/.test(colLabel) || /^(created_at|updated_at)$|_at$|_date$|_time$/.test(String(c.key || ''))) {
      base.cell = (_h: any, { row }: any) => {
        const v = invoiceColValue(row, c.key)
        return v === '-' ? '-' : (formatCellDateTime(colLabel, v) || '-')
      }
    }
    cols.push(base)
  })
  return withSpacerColumn(cols)
})

// 虚拟滚动配置跟随列定义：出现多行文本列（data_type=textarea）必须关掉固定行高，
// 否则 TDesign 仍按 48px 推算滚动位置，折行后的行会错位、长文本被裁在窗口外。
const tableScroll = computed(() => tableScrollOf(tableColumns.value))

/**
 * 表尾逐列汇总（中台统一口径，见 listSummary）。
 *
 * 发票的可累加列只有金额/税额/价税合计这几类（key 由分类 subs 决定，
 * 自定义分类的 colKey 可能是 `金额`/`tax_amount` 等），因此取值统一走
 * `invoiceColValue`（含 snake/camel 归一与 items 明细回退），
 * 类型则按「金额类键名」判定，其余列（日期/类型/状态/明细）一律显示 `—`。
 */
const INVOICE_SUM_AMOUNT_KEYS = new Set(['amount', 'tax', 'totalAmount', 'taxAmount', 'tax_amount', 'total_amount', '价税合计', '金额', '税额'])
const invoiceColType = (key: string): string => {
  if (INVOICE_SUM_AMOUNT_KEYS.has(key)) return 'amount'
  if (['qty', '数量', 'taxRate', 'tax_rate'].includes(key)) return 'number'
  return 'text'
}
const summaryColumns = computed<SummaryColumn[]>(() =>
  visibleColDefs.value.map((c: any) => ({
    key: c.key,
    label: c.label,
    fieldType: invoiceColType(c.key),
    value: (r: any) => {
      const v = invoiceColValue(r, c.key)
      return v === '-' ? 0 : v
    },
  })),
)
const footRows = computed(() => filteredRows.value.filter((r: any) => r.kind !== 'pending'))
/**
 * 表尾统计范围：**勾选优先，否则全部可见行**（第 20 轮）。
 * 勾选后汇总收敛到所选行，首列文案切成「已选 K 条」。
 */
const summaryScope = computed(() =>
  summaryScopeRows(footRows.value, selectedRowKeys.value, (r: any) => String(r?.rowKey ?? '')),
)
const footData = computed(() => {
  const { rows, selectedCount } = summaryScope.value
  return rows.length ? [buildFootRow(summaryColumns.value, rows, { selectedCount })] : []
})
const footSpan = computed(() => footSpanOf(summaryColumns.value))

// 字段显隐变化即持久化：t-checkbox-group 的 @change 在部分勾选交互下不触发，
// 用 watch 兜底，确保取消列（如备注）后硬刷新不恢复默认。

// ---- 标签 ----
const tagList = ref<any[]>([])
const tagDialogVisible = ref(false)
const tagTarget = ref<InvoiceRow | null>(null)
const tagManageVisible = ref(false)
const tagTargetName = computed(() => tagTarget.value?.fileName || '')

// ---- 详情抽屉 ----
const detailVisible = ref(false)
const currentRow = ref<InvoiceRow | null>(null)
const currentDetail = ref<KnowledgeItem | null>(null)

// 质量与溯源（Phase D）：与发票列表同源的 custom_metadata，多张票时按当前张过滤。
// 详情未返回前是空质量 → 面板静默，不会闪一下再消失。
const detailQuality = computed(() =>
  parseExtractQuality(
    (currentDetail.value as any)?.custom_metadata,
    indexOfMulti(currentRow.value?.multiIndex),
  ),
)
const qualityLabel = (f: string) => extractFieldLabel('invoice', f)

// "2/5" → 1（0 基）；单张/缺省 → undefined（全量展示，不做过滤）
function indexOfMulti(multi?: string): number | undefined {
  const n = Number(String(multi || '').split('/')[0])
  return Number.isFinite(n) && n > 0 ? n - 1 : undefined
}
const editForm = ref<Record<string, any>>({ invoice_no: '', invoice_type: '', items: [], data: {}, remarkParts: {} })
const autoSaving = ref(false)

// 详情抽屉动态字段：按当前发票类型匹配分类 subs（启用字段优先），无配置时回退内置列
// 字段清洗走中台 buildDetailFieldDefs：税额同义去重（tax/taxAmount/tax_amount 只留一个）、
// 剔除 items 容器字段与错位混入主表的明细子项（spec/unit/qty/price/name）、核心字段置顶。
// 字段 name 一律归一到英文契约键（自定义中文字段名经 invoiceFieldKeyOf 映射）。
const editFieldDefs = computed(() => {
  const t = editForm.value.invoice_type
  const cats = (invoiceCats.value || []).filter((c: any) => c.enabled !== false)
  const hit = cats.find((c: any) => c.name === t) || cats[0]
  const subs = hit?.subs
  if (Array.isArray(subs) && subs.length) {
    return buildDetailFieldDefs(subs, {
      fieldKeyOf: (n: string) => invoiceFieldKeyOf(n),
      labelOf: (n: string) => INVOICE_FIELD_LABELS[n] || invoiceFieldLabel(n),
      isRemarkPart: (n: string) => isRemarkPartField(n),
    })
  }
  // 无分类配置回退内置列：剔除 items（明细由表格区块承载，不生成占位行）
  return DEFAULT_INVOICE_COLUMNS
    .filter((c: any) => c.key !== 'items')
    .map((c: any) => ({
      name: c.key,
      label: c.label,
      dataType: c.key === 'invoiceDate' ? 'date' : ['amount', 'tax', 'totalAmount', 'taxRate'].includes(c.key) ? 'number' : 'text',
      remarkPart: '',
    }))
})

// 抽屉宽度（可拖动，localStorage 记忆）
// 打印预览
const printVisible = ref(false)
const invoiceSettingsVisible = ref(false)
const printCount = ref(0)
const printBusy = ref(false)
const printUrl = ref('')
// 释放旧 Blob URL，避免重复生成/关闭弹窗时泄漏内存
function revokePrintUrl() {
  if (printUrl.value) {
    URL.revokeObjectURL(printUrl.value)
    printUrl.value = ''
  }
}
const printLoaded = ref(false)
const printMode = ref<'print' | 'catalog'>('print')
const catalogBusy = ref(false)


// ---- KB 检测 ----
const loadKb = async () => {
  try {
    const res: any = await listKnowledgeBases()
    const list = res?.data || res?.list || []
    const found = Array.isArray(list) ? list.find((kb: any) => kb.name === KB_NAME) : null
    kbId.value = found?.id || ''
    if (kbId.value) {
      // 第 108 轮：知识库 id 晚到时必须补一次列表加载，且**必须放在辅助加载之前**。
      //
      // ① `loadFiles` 开头是 `if (!kbId.value) return`，首屏那次请求发生在 kbId
      //    还是空串的时刻（知识库列表接口还没回来），此后没有任何 watcher 会因
      //    kbId 变化重试 —— 真机表现：库里 97 张当月发票，页面永久「暂无数据」。
      // ② 放在 loadTags/loadTaxRates 之后也不行：其中任一接口抛错就会跳到 catch，
      //    这一行永远不执行（真机取证：整页一个 /invoices 请求都没发出）。
      void loadFiles(true)
      await loadTags()
      await loadTaxRates()
      await loadTypeOptions()
      await loadFiles()
      loadInvoiceOverview()
      startPolling()
    }
  } catch (e: any) {
    MessagePlugin.error(e?.message || '知识库查询失败')
  } finally {
    loading.value = false
  }
}

const onKbCreated = async (kb: any) => {
  kbId.value = kb?.id || ''
  if (kbId.value) {
    // 同上：新建知识库后先拉列表，再补辅助数据（辅助接口失败不影响列表）
    void loadFiles(true)
    await loadTags()
    await loadTaxRates()
    await loadTypeOptions()
    await loadFiles()
    startPolling()
  }
}

// 第 97 轮：删除「存量非发票清理」（cleanNonInvoiceFiles）。
//
// 它会 `listKnowledgeFiles(page_size=100)` 拉全量（发票库 255 份文档 ≈ 1.2MB），
// 在跨区 Supabase + Vite 代理下稳定 28~31s，超过前端 30s 超时 → 整页首屏挂死，
// 是「发票列表加载不出来」的唯一根因。而且后端已经把 not_invoice 文件渲染成
// 占位行（可见、可重提、可删），前端再偷偷批量删除用户文件既慢又危险。

// ---- 税率下拉：加载该知识库下所有发票出现过的去重税率 ----
const loadTaxRates = async () => {
  if (!kbId.value) return
  try {
    const res: any = await listInvoiceTaxRates(kbId.value)
    const list = res?.data || res?.list || []
    const arr = Array.isArray(list) ? list : []
    taxRateOptions.value = arr.map((r: any) => ({ value: Number(r.tax_rate), label: formatRate(r.tax_rate) }))
  } catch { /* 税率加载失败不阻塞 */ }
}

// ---- 标签 ----
const loadTags = async () => {
  if (!kbId.value) return
  try {
    const res: any = await listKnowledgeTags(kbId.value, { page: 1, page_size: 100 })
    const pageData = (res?.data || {}) as { data?: any[]; total?: number }
    tagList.value = (pageData.data || []).map((tag: any) => ({ ...tag, id: String(tag.id) }))
  } catch { /* 标签加载失败不阻塞 */ }
}


const openTagEdit = (row: InvoiceRow) => {
  tagTarget.value = row
  tagDialogVisible.value = true
}

// 行内 tags 可能只携带标签名（后端返回字符串数组时被转为 { id: name }），
// 打开弹窗时按 tagList 反查真实 id，保证已选回显与提交 id 正确
const tagTargetTags = computed(() => {
  const tags = tagTarget.value ? rowTags(tagTarget.value) : []
  return tags.map((t: any) => {
    const hit = tagList.value.find((x: any) => String(x.id) === String(t.id) || x.name === t.name || x.name === t)
    return hit ? { id: String(hit.id), name: String(hit.name || t.name || t) }
      : { id: String(t.id ?? t.name ?? t), name: String(t.name ?? t) }
  })
})

const onTagEditConfirm = async (tagIds: string[]) => {
  if (!tagTarget.value) return
  try {
    // 兜底：混合传入的标签名/ID 统一反查真实 tag id（标签名会触发后端 400）
    const realIds = tagIds.map(id => {
      const hit = tagList.value.find((t: any) => String(t.id) === id || t.name === id)
      return hit ? String(hit.id) : id
    })
    await updateKnowledgeTagBatch({ updates: { [tagTarget.value.knowledgeId]: realIds } })
    MessagePlugin.success('标签已更新')
    await loadFiles(true)
    loadInvoiceOverview()
  } catch (e: any) {
    // 500/无具体信息：固定文案防止展示后端原始错误；有具体 message（如 400 原因）时保留
    if (e?.status === 500 || !e?.message) MessagePlugin.error('标签更新失败，请稍后重试')
    else MessagePlugin.error(e?.message)
  }
}

const onTagCreated = () => { loadTags() }
const openTagManage = () => { tagManageVisible.value = true }
const onTagManageChanged = () => {
  loadTags()
  loadFiles(true)
  loadInvoiceOverview()
}

// ---- 列表加载（发票级聚合列表，懒加载分页） ----
// listSeq 请求序号守卫：类型/筛选切换时递增，丢弃过期响应，防止旧筛选
// （轮询/翻页）in-flight 请求晚到被 append 进新筛选结果造成行混入。
let listSeq = 0
// 加载超时兜底：切换类型/筛选后若列表请求长时间未返回（代理/后端瞬慢或挂起），
// 15s 后强制结束 loading 并提示，避免表格永久转圈；新请求接管时旧 timer 作废。
let loadTimer: ReturnType<typeof setTimeout> | null = null
/**
 * 清空列表状态（行 / 合计 / 分页游标）。
 *
 * 第 117-A 轮抽取：此前只有 `reset` 分支手工清 `invoiceRows`，
 * 超时与失败分支都漏了 —— 于是「切分类 → 请求超时」时表格空了、底部
 * 却仍显示上一个分类的 `合计（共 N 条）xxx 元`，属于会误导用户算账的
 * 显示级缺陷。抽成单一函数后三处调用，杜绝再漏。
 *
 * 注意：**不清 `listLoading`**（由调用方按需处理），避免把「正在加载」
 * 误置为 false 导致骨架/空态闪烁。
 */
function resetInvoiceListState() {
  invoiceRows.value = []
  items.value = []
  invoiceSummary.value = { total: 0, sumAmount: 0, sumTax: 0, sumTotal: 0 }
  selectedRowKeys.value = []
}
const loadFiles = async (reset = false) => {
  if (!kbId.value) return
  // 防重检查必须在 ++listSeq 之前：非 reset（翻页/onTick 轮询）若在 reset 请求进行中空转，
  // 绝不能递增请求序号，否则进行中的 reset 请求会被误判为「过期响应」而丢弃，
  // 其 finally 不再清理 listLoading、超时 timer 回调也因 seq 不匹配而失效 → 永久转圈。
  if (!reset && (listLoading.value || loadingMore.value)) return
  const mySeq = ++listSeq
  if (reset) {
    // reset（类型/筛选切换/手动刷新）接管并重置超时计时器；
    // 新 reset 会作废旧 timer，非 reset 空转不碰 timer。
    if (loadTimer) { clearTimeout(loadTimer); loadTimer = null }
    page.value = 1
    resetInvoiceListState()
    hasMore.value = true
    listLoading.value = true
    loadTimer = setTimeout(() => {
      if (listLoading.value && mySeq === listSeq) {
        listLoading.value = false
        loadingMore.value = false
        // 第 117-A 轮：超时必须**同时清空行与合计**。
        //
        // 真实事故：切到「电话费」后请求超时，表格显示「暂无数据」，但底部
        // 仍挂着上一个分类的 `合计（共 2 条）404,511.28` —— 用户会以为这
        // 就是当前分类的金额。超时意味着「本次结果不可知」，任何旧数字都
        // 不能留在界面上冒充新分类的数据。
        resetInvoiceListState()
        MessagePlugin.warning('列表加载超时，请稍后重试')
      }
    }, 15000)
  } else {
    loadingMore.value = true
  }
  try {
    // 「其它票据」为排除式筛选：附上启用分类名集合，后端按 category 不属于该集合过滤，
    // 与概览卡其它票据口径一致（否则会命中 invoice_type 非普通/专用的全部记录）。
    // 「其它票据」本身已是系统内置实体分类（seed invoice-misc），但统计/筛选口径保持
    // 排除式桶（category=其它票据 的记录属于「已分类」，不属于本桶）——因此从
    // knownCats 剔除它，后端同样做了防御剔除，双保险保证 category=其它票据 不被排除。
    const knownCats = invoiceCats.value
      .filter((c: any) => c.enabled !== false)
      .map((c: any) => String(c.name))
      .filter((n: string) => Boolean(n) && n !== '其它票据')
    const res: any = await listInvoiceRecords(kbId.value, {
      q: keyword.value || undefined,
      invoice_type: filterInvoiceType.value || undefined,
      known_categories: filterInvoiceType.value === '其它票据' && knownCats.length > 0
        ? knownCats.join(',') : undefined,
      tax_rate: taxRateFilter.value === '' || taxRateFilter.value === null || taxRateFilter.value === undefined
        ? undefined : Number(taxRateFilter.value),
      date_from: dateRange.value?.[0] || undefined,
      date_to: dateRange.value?.[1] || undefined,
      // 用户清空日期框 = 要看全部历史。后端默认当月，必须显式告知不要注入默认区间
      // （否则「清空后还是只有本月」，被当成筛选失灵）。
      date_range_all: !dateRange.value?.length ? 1 : undefined,
      // 第 117-B12 轮：所属期筛选（单月 → 区间两端同值）
      period_from: periodMonth.value || undefined,
      period_to: periodMonth.value || undefined,
      // 分类专属字段筛选（六同步第 ② 环）：`plate_no:渝A75R1C`。
      // 与关键词的区别是它只匹配指定字段，不会误命中备注里的同串。
      field_filters: buildFieldFiltersParam(filterState.value) || undefined,
      sort_by: sortBy.value || undefined,
      sort_order: sortDirection.value || undefined,
      page: page.value,
      page_size: PAGE_SIZE,
    })
    // 过期响应丢弃：此期间列表已按新筛选重置，旧结果不得混入
    if (mySeq !== listSeq) return
    const data = res?.data || res?.list || []
    const arr = Array.isArray(data) ? data : []
    const total = Number(res?.total || arr.length || 0)
    invoiceSummary.value = {
      total,
      sumAmount: Number(res?.sum_amount || 0),
      sumTax: Number(res?.sum_tax || 0),
      sumTotal: Number(res?.sum_total || 0),
    }
    // 行合并：已加载的行（同 rowKey）用最新响应替换，新行追加。
    // 修复回填/重新提取后 fields 更新不生效——旧写法 `filter(!existing.has)` 会把
    // rowKey 相同的更新数据全部丢弃，导致列表永远展示旧行（如车牌号列长期为空）。
    const byKey = new Map(invoiceRows.value.map((r: any) => [r.rowKey, r]))
    for (const r of arr.map(mapInvoiceRecord)) byKey.set(r.rowKey, r)
    invoiceRows.value = [...byKey.values()]
    hasMore.value = invoiceRows.value.length < total
    if (hasMore.value) page.value += 1
  } catch (e: any) {
    if (mySeq !== listSeq) return
    // 第 117-A 轮：请求失败同样要清空行与合计（理由同超时分支）——
    // 否则界面会保留上一个分类的合计，被误读成本次筛选的结果。
    resetInvoiceListState()
    MessagePlugin.error(e?.message || '发票列表加载失败')
  } finally {
    if (loadTimer && mySeq === listSeq) { clearTimeout(loadTimer); loadTimer = null }
    // 仅最新请求可清理 loading 标志；过期响应保持其父请求的进行中状态
    if (mySeq === listSeq) {
      listLoading.value = false
      loadingMore.value = false
    }
  }
}

// 把后端发票级记录（InvoiceRecord）映射为前端行
const mapInvoiceRecord = (r: any): InvoiceRow => ({
  rowKey: r.rowKey || `${r.knowledge_id || 'kb'}-${r.page || 0}-${r.invoice_no || ''}`,
  knowledgeId: r.knowledge_id || '',
  fileName: r.file_name || r.knowledge_title || '',
  fileType: r.file_type || r.fileType || '',
  // 第 114 轮：解析状态取后端真实值（历史记录字段引用需要它，硬编码会永远显示已完成）
  parseStatus: r.parse_status || 'completed',
  summaryStatus: '',
  extractStatus: r.extract_status || '',
  extractError: r.extract_error || '',
  kind: 'invoice',
  tags: Array.isArray(r.tags) ? r.tags.map((t: any) => (typeof t === 'string' ? { id: t, name: t } : t)) : [],
  description: '',
  // 文件级占位行透传：后端对"无任何发票明细但文件仍在库中"的记录置位，
  // 前端绝不静默过滤（知识库 ↔ 列表 100% 对齐铁律）。
  isPlaceholder: !!r.is_placeholder,
  placeholderReason: r.placeholder_reason || '',
  invoiceNo: r.invoice_no || '',
  invoiceDate: r.invoice_date || '',
  // 第 113 轮：排序需要「上传时间」。后端 invoice 列表已带 knowledge_created_at，
  // 缺失时退回 created_at / created_time，最后才空串（空值参与排序恒排末尾）。
  createdAt: r.knowledge_created_at || r.created_at || r.created_time || '',
  // 第 114 轮：历史记录字段引用的源文件上下文（文件大小 / 关联记录 / 展示名）。
  // 解析状态与异常说明本行已有同名键，这里不重复（对象字面量重复键会直接报错）。
  knowledgeTitle: r.knowledge_title || '',
  fileSize: r.file_size,
  linkedCount: r.invoice_count,
  invoiceType: r.invoice_type || '',
  totalAmount: numOrUndef(r.total_amount),
  amount: numOrUndef(r.amount),
  tax: numOrUndef(r.tax),
  taxRate: numOrUndef(r.tax_rate),
  sellerName: r.seller_name || '',
  sellerTaxNo: r.seller_tax_no || '',
  sellerAddress: r.seller_address || '',
  sellerPhone: r.seller_phone || '',
  sellerBank: r.seller_bank || '',
  sellerAccount: r.seller_account || '',
  buyerName: r.buyer_name || '',
  buyerTaxNo: r.buyer_tax_no || '',
  buyerAddress: r.buyer_address || '',
  buyerPhone: r.buyer_phone || '',
  buyerBank: r.buyer_bank || '',
  buyerAccount: r.buyer_account || '',
  issuer: r.issuer || '',
  remark: r.remark || '',
  category: r.category || r.invoice_category || '',
  items: Array.isArray(r.items) ? r.items : [],
  voidFlag: !!r.void_flag,
  duplicate: !!r.duplicate,
  fields: r.fields && typeof r.fields === 'object' ? r.fields : {},
  page: Number(r.page) || 0,
  pageNo: Number(r.page_no ?? r.pageNo) || 0,
  // 第 117-B12 轮：所属期与锁定标记（列表列 / 筛选 / 抽屉共用）
  accounting_period: r.accounting_period || '',
  accounting_period_locked: !!r.accounting_period_locked,
})


const parseCustomMetadata = (item: KnowledgeItem): InvoiceRow[] => {
  const meta = item.custom_metadata
  const fileName = item.file_name || item.title || item.id
  const parseStatus = item.parse_status || ''
  const summaryStatus = item.summary_status || ''
  const fileType = item.file_type || ''
  const tags = item.tags || []
  const description = item.description || ''
  const base = { parseStatus, summaryStatus, fileType, tags, description }
  if (!meta || typeof meta !== 'object') {
    return [makeFilePlaceholder({ id: item.id, fileName, base })]
  }
  const kind = meta.kind || 'unknown'
  const extractStatus = meta.extract_status || ''
  const extractError = meta.extract_error || ''
  if (kind === 'not_invoice') {
    return [makeFilePlaceholder({ id: item.id, fileName, base, kind, extractError })]
  }
  const invoices = Array.isArray(meta.invoices) ? meta.invoices : []
  if (invoices.length === 0) {
    return [makeFilePlaceholder({ id: item.id, fileName, base, kind, extractStatus, extractError })]
  }
  return invoices.map((inv: any, idx: number) => ({
    rowKey: `${item.id}-${idx}`,
    knowledgeId: item.id,
    fileName: invoices.length > 1 ? `${fileName}（第${idx + 1}张）` : fileName,
    multiIndex: invoices.length > 1 ? `${idx + 1}/${invoices.length}` : undefined,
    extractStatus,
    extractError,
    kind,
    ...base,
    invoiceNo: inv.invoice_no || '',
    invoiceDate: inv.invoice_date || '',
    accounting_period: inv.accounting_period || '',
    accounting_period_locked: !!inv.accounting_period_locked,
    invoiceType: inv.invoice_type || '',
    totalAmount: numOrUndef(inv.total_amount),
    amount: numOrUndef(inv.amount),
    tax: numOrUndef(inv.tax),
    taxRate: numOrUndef(inv.tax_rate),
    page: Number(inv.page) || 0,
    sellerName: inv.seller_name || '',
    sellerTaxNo: inv.seller_tax_no || '',
    sellerAddress: inv.seller_address || '',
    sellerPhone: inv.seller_phone || '',
    sellerBank: inv.seller_bank || '',
    sellerAccount: inv.seller_account || '',
    buyerName: inv.buyer_name || '',
    buyerTaxNo: inv.buyer_tax_no || '',
    buyerAddress: inv.buyer_address || '',
    buyerPhone: inv.buyer_phone || '',
    buyerBank: inv.buyer_bank || '',
    buyerAccount: inv.buyer_account || '',
    issuer: inv.issuer || '',
    remark: inv.remark || '',
    category: inv.category || '',
    items: Array.isArray(inv.items) ? inv.items : [],
    voidFlag: !!inv.void_flag,
    duplicate: !!inv.duplicate,
    fields: inv.fields && typeof inv.fields === 'object' ? inv.fields : {},
  }))
}

const numOrUndef = (v: any): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

// 过滤/搜索/去重已由后端发票级接口完成，前端直接使用返回的分页数据。
// 「进行中文件」（解析中/提取中/待提取）不再以伪行占用列表，改为列表上方的独立
// 状态条（BusinessParseStatusBar）滚动展示；列表只渲染已产生发票行的记录。
//
// **第二道门禁（第 24 轮）**：后端已经按 parse_status/extract_status 过滤，
// 但前端必须再挡一次 —— 因为轮询周期内后端返回的是**上一次快照**，而
// pendingFiles 已经先一步反映了「这个文件正在解析」。真机事故：
// 状态栏还显示「正在解析 2026.9-10油费发票.pdf」，列表第 17~20 行已经
// 出现了该文件的 P1~P4（第 20 行还是「待提取 + 0.00」），KPI 卡片也提前变了。
//
// 判据：pendingFiles 里的文件 ID（= knowledgeId）对应的**所有分页子记录**
// 一律剔除。这是「同一文件的行必须整组进出」的强约束 —— 不允许 P1/P2 先进、
// P3/P4 后进，那样用户会看到半份文件。
// 只收非空 ID：空串若进了集合，配合门禁的「空 ID 不剔除」保护虽不会清表，
// 但会让判断多一层歧义 —— 直接在构造时剔掉更干净。
const pendingFileIds = computed(() => new Set(
  pendingFiles.value.map((f: any) => String(f.id || '')).filter((id: string) => Boolean(id)),
))
// 排序作用在**筛选后**的完整数据集上（不是当前页）：分页由表格自己接管前先排好，
// 打印列表与导出 Excel 都取 filteredRows，因此三处顺序天然一致。
const sortValue = ref(INVOICE_SORT_DEFAULT)
const filteredRows = computed(() => sortInvoiceRows(
  filterRowsByPendingFiles(invoiceRows.value, pendingFileIds.value),
  sortValue.value,
))

// 表格高度约束：数据加载后由空串切到 '100%'，驱动 TDesign useFixed 重算
// isFixedHeader（scrollHeight > clientHeight）→ 表头/表体分离，滚动条仅在表体
// 滚动条固定：无论记录多少，表格始终撑满容器高度 → 垂直滚动条轨道恒显于底部（统计摘要栏上方）
const tableMaxHeight = computed(() => '100%')

// 同一上传文件内的多张发票：按文件分组计数，用于生成绿色页码标签
const fileInvoiceCounts = computed(() => {
  const map = new Map<string, number>()
  for (const r of invoiceRows.value) {
    if (!r.knowledgeId) continue
    map.set(r.knowledgeId, (map.get(r.knowledgeId) || 0) + 1)
  }
  return map
})
// 仅同一文件含多张完整发票时显示：序号 = 该发票在同文件内的**完整发票次序**
//
// 第 104 轮语义校准：分页标的语义是「这是这份文件里的第几张发票」，
// 不是「这张发票落在 PDF 第几页」。
//   ① 一张发票的项目明细多到跨 2~3 页 PDF 时，它仍是**一张完整发票**、
//      仍只占 1 个序号 —— 旧实现用物理页码会显示成 P1、P2、P3 三张假票；
//   ② 反过来，同一页上贴了两张发票时，旧实现会给两行都挂 P1（看起来像重复行）；
//   ③ 整份文件只有 1 张完整发票时，即使它跨多页也**不挂** P1。
// 物理起始页仍然保留在 row.pdfPage / page_no 上，供预览与单页打印精准定位。
const invoiceOrdinalOf = (row: InvoiceRow): number => {
  // 后端 page 字段 = 完整发票序号（NormalizeInvoiceExtractionResult 赋值）；
  // 老数据缺失时才回落到同文件内的行序。
  const p = Number(row.page || 0)
  if (p > 0) return p
  if (!row.knowledgeId) return 0
  const same = invoiceRows.value.filter(r => r.knowledgeId === row.knowledgeId)
  const idx = same.findIndex(r => r.rowKey === row.rowKey)
  return idx >= 0 ? idx + 1 : 0
}
const pageBadgeOf = (row: InvoiceRow): string => {
  if (!row.knowledgeId) return ''
  const count = fileInvoiceCounts.value.get(row.knowledgeId) || 0
  // 整份文件仅 1 张完整发票（即使跨多页）→ 不挂分页标
  if (count <= 1) return ''
  const ordinal = invoiceOrdinalOf(row)
  if (ordinal <= 0) return ''
  return `P${ordinal}`
}

const invoiceTypeOptions = computed(() => {
  // 六同步：类型下拉以 categories(scope=invoice) 为权威源（设置页改名/排序/启停后自动同步）。
  // 第 97 轮起 scope=invoice 下只有 8 个子分类 + 通行费发票，不再有「其它票据」兜底桶，
  // 因此这里不再追加任何硬编码项 —— 抽屉里改类型 = 在子标签之间移动记录。
  const catNames = invoiceCats.value
    .filter((c: any) => c.enabled !== false)
    .map((c: any) => c.name)
    .filter(Boolean)
  const base = catNames.length ? catNames : kbTypes.value.length ? kbTypes.value : INVOICE_TYPES
  return base.map((v: string) => ({ value: v, label: v }))
})

// ---- 类型分类列表：从识别规则配置加载（支持自定义分类增删改查） ----
const kbTypes = ref<string[]>([])
const loadTypeOptions = async () => {
  if (!kbId.value) return
  try {
    const res: any = await getRecognitionConfig(kbId.value)
    const c = res?.data || res
    if (Array.isArray(c?.types) && c.types.length) kbTypes.value = c.types.filter(Boolean)
  } catch { /* 保持现状 */ }
}
// 重新拉取后端发票动态列配置（字段定义保存后同步刷新列表列）
// 列表列以「普通发票」分类字段为底稿（切换任意类型后列表样式统一），
// 但列宽/默认表头/remarkPart 片段跟随当前选中分类（六同步：当前分类的 subs 优先）。
const lastColType = ref('')
const reloadColumns = async (force = false) => {
  try {
    // 第 98 轮：卡片与分类是同一次加载的两个视图 —— 先保证卡片集合就绪，
    // 否则「当前卡片 → 胶囊 → 当前分类」这条链拿不到权威值（页面会停在空分类）。
    if (force || !invoiceCards.value.length) await loadInvoiceCards(force)
    // 分类缓存：切换类型时直接用已拉取的分类重建列（省一次请求、切换更快）；
    // 仅首次进入或设置保存/六同步事件（force=true）时重新请求后端
    let cats: any[] = force ? [] : invoiceCats.value
    if (!cats || !cats.length) {
      // force 时必定重拉；顺带兜底：卡片链若在前面已经抛错，这一行仍会把
      // 分类字典刷新到位（详情抽屉的下拉不会再落后于方块标签）。
      cats = await refreshInvoiceCats()
      if (!cats.length) cats = invoiceCats.value
    }
    // 路由带来的分类名在这里落地：卡片集合已就绪，可反查所属卡片
    if (routeQueryCategory) {
      const cat = routeQueryCategory
      routeQueryCategory = ''
      const card = cardKeyOfCategoryIn(invoiceCards.value, cat)
      if (card) activeCard.value = card
      activeSubTab.value = subTabOptions.value.includes(cat)
        ? cat : defaultCategoryOfCards(invoiceCards.value, card)
      filterInvoiceType.value = cat
    }
    // 卡片集合变化后校正激活卡（首次加载时 activeCard 还是静态兜底 key）
    if (!cardOfCards(invoiceCards.value, activeCard.value)) {
      activeCard.value = invoiceCards.value.find((c) => !c.system)?.key || DEFAULT_CARD_KEY
    }
    if (!filterInvoiceType.value) {
      activeSubTab.value = defaultCategoryOfCards(invoiceCards.value, activeCard.value)
      filterInvoiceType.value = activeSubTab.value
    }
    // 列表列按「当前选中分类」的字段配置生成（六同步：列表/筛选器/编辑抽屉同源）。
    // 自定义分类（如三联收据）显示自己配置的中文字段；未配置字段的分类回退普通发票字段。
    const curCat = cats.find((c: any) => c.name === filterInvoiceType.value && c.enabled !== false)
    // 第 97 轮：普通发票分类已退役，底稿回退到「当前分类之外第一个启用分类」
    const baseCat = curCat || cats.find((c: any) => c.enabled !== false) || cats[0]
    if (baseCat?.subs?.length) {
      customColumns.value = baseCat.subs
        .filter((s: any) => s.enabled !== false)
        .map((s: any) => {
          const builtin = DEFAULT_INVOICE_COLUMNS.find((b: any) => b.key === s.name)
          const width = Number(s.width) || 0
          // 默认表头：分类保存的 is_default 为准（关闭后重置不再恢复默认勾选）
          const isDefault = s.is_default === true
          // 无标准存储位字段（收款方式/收款事由/审核…）：数据在 remark 片段，列表列按片段渲染
          const remarkPart = isRemarkPartField(String(s.name)) ? String(s.name) : ''
          return {
            // 引用字段直接用自己的名字作 key：它没有标准存储位，若被 invoiceFieldKeyOf
            // 归一成 fileName 之类，会与内置列撞 key（两列抢同一取值函数）。
            key: s.source ? String(s.name) : (remarkPart ? String(s.name) : invoiceFieldKeyOf(String(s.name))),
            label: String(s.label || '').trim() || invoiceFieldLabel(String(s.name)),
            default: isDefault,
            w: builtin?.w || '1fr',
            width,
            remarkPart,
            // 第 114 轮：把 source 透传到列定义，列表/详情/打印/导出据此解析真实值
            source: s.source || undefined,
            // 类型以 subs.data_type 为权威（六同步）：列表据此决定是否折行完整展示，
            // 抽屉/提取规则读的是同一个字段，三处不会漂移
            dataType: String(s.data_type ?? s.dataType ?? '').trim() || 'text',
          }
        })
      // 六同步：切换分类或设置保存后，按当前分类默认表头重建字段筛选器勾选。
      // 首轮加载（lastColType 为空）时保留用户既有 localStorage 存档，但若存档缺当前分类
      // 的默认列（如 URL 直带「三联收据」刷新，存档仍是普通发票列集），则补齐当前分类默认列
      if (!lastColType.value) {
        const defaults = customColumns.value.filter(c => c.default).map(c => c.key)
        if (defaults.some(k => !visibleColKeys.value.includes(k))) resetColumns()
      } else if (force || lastColType.value !== filterInvoiceType.value) {
        resetColumns()
      }
      lastColType.value = filterInvoiceType.value
    }
    // 类型筛选锁定（Q4）：分类重载后若当前选中项失效（被禁用/改名），回退第一个启用的分类
    ensureInvoiceType()
  } catch { /* 后端未配置时回退内置默认 */ } finally {
    catsLoaded.value = true
  }
}

// 分类锁定：始终保证当前卡片下有一项分类被选中（禁清空）。
//
// 卡片与分类是两级结构：能耗/其它卡片有 4 个子标签，通行费卡片只有自身。
// 选中项失效（分类被停用 / URL 带来旧分类名）时回落到当前卡片的第一个分类，
// 并同步 activeCard —— 旧链接带 `?type=通行费发票` 也能正确高亮对应卡片。
const ensureInvoiceType = () => {
  if (activeCard.value === HISTORY_CARD_KEY) return
  const tabs = subTabOptions.value
  const valid = tabs.length ? tabs : [cardOfCards(invoiceCards.value, activeCard.value)?.label || '']
  if (valid.includes(filterInvoiceType.value)) {
    activeSubTab.value = filterInvoiceType.value
    return
  }
  const next = valid[0]
  filterInvoiceType.value = next
  activeSubTab.value = next
}

// ---- 多选 ----
const selectableRows = computed(() => filteredRows.value.filter(r => r.kind !== 'pending'))
// select-change 守卫：只接受与当前可选项 rowKey 匹配的 key，杜绝受控模式幽灵写回导致浮条残留
const onTableSelectChange = (val: string[]) => {
  const valid = new Set(selectableRows.value.map(r => r.rowKey))
  selectedRowKeys.value = val.filter(k => valid.has(k))
}
const selectedRows = computed(() => {
  const byKey = new Map(invoiceRows.value.map(r => [r.rowKey, r]))
  return selectedRowKeys.value.map(k => byKey.get(k)).filter(Boolean) as InvoiceRow[]
})
const selectedIds = computed(() => Array.from(new Set(selectedRows.value.map(r => r.knowledgeId))))


// 底部统计条的旧三行（金额/税额/价税合计）已由「逐列表尾汇总」取代：
// 现在每一列（含当前分类自定义的金额/税额列）都有自己的合计，不再需要
// 按分类字段动态决定「要不要显示某一项」这套特例逻辑。

const applyFilter = () => { loadFiles(true); loadInvoiceOverview() }

// ---- 筛选合并（300ms） ----
// 问题：类型/税率/关键词三个 watch 各自触发 applyFilter，而 applyFilter 同时打
// /invoices + /invoices/overview-stats 两个接口 —— 一次操作就能连发 3~4 个请求。
// 统一收敛到一个 300ms 合并窗口：窗口内的多次变更只发一次。
let filterTimer: ReturnType<typeof setTimeout> | null = null
const scheduleFilter = () => {
  if (filterTimer) clearTimeout(filterTimer)
  filterTimer = setTimeout(() => {
    filterTimer = null
    applyFilter()
  }, 300)
}

// ---- 表头排序（服务端排序）：sort_by=invoice_no|invoice_date ----
const sortBy = ref('')
const sortDirection = ref('desc')
const sortState = computed(() => sortBy.value ? [{ sortBy: sortBy.value, desc: sortDirection.value === 'desc' }] : [])
const onSortChange = (ctx: any) => {
  // TDesign 返回列 colKey（invoiceNo/invoiceDate），映射为后端 sort_by 参数（invoice_no/invoice_date）
  const by = ctx?.sortBy || ''
  const dir = ctx?.direction
  const map: Record<string, string> = { invoiceNo: 'invoice_no', invoiceDate: 'invoice_date' }
  if (!by || !map[by]) {
    sortBy.value = ''
    sortDirection.value = 'desc'
  } else {
    sortBy.value = map[by]
    sortDirection.value = dir === 'asc' ? 'asc' : 'desc'
  }
  loadFiles(true)
}
// 筛选联动：类型下拉变更即时刷新（修复中台 Toolbar 只发 update 不触发刷新的空转）；
// 同时重载列表列（列宽跟随当前分类配置生效）。
// 状态隔离：切换类型时清空多选，防止浮条「已选 N 项」残留上一类型的脏数据。
watch(filterInvoiceType, () => {
  // 本地副作用（清多选、重建列）立即执行；网络请求走下方 filterState 的合并窗口。
  clearSelectionSafe()
  reloadColumns()
})
// 税率筛选联动：变更时清空多选（税率不影响列定义，无需 reloadColumns）
watch(taxRateFilter, () => {
  clearSelectionSafe()
})
// 关键词、税率、日期、类型为 AND 复合查询：输入关键词时不再清空类型筛选，
// 四个条件同时发送后端取交集。四个筛选统一走 300ms 合并窗口（连续操作只发一次 /invoices）。
watch(filterState, () => {
  scheduleFilter()
})

// 懒加载（触底翻页）：滚动发生在 t-table 内部内容容器（.t-table__content，外层 overflow:hidden），
// 事件经 t-table @scroll 转发（params: { e: WheelEvent }），取 e.target 判触底。
const listScrollRef = ref<HTMLElement>()
const onListScroll = ({ e }: any) => {
  const el = e?.target as HTMLElement
  if (!el) return
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 200 && hasMore.value && !listLoading.value && !loadingMore.value) {
    loadFiles()
  }
}

// ---- 上传（对齐车队：FleetUploadDialog 弹窗，支持拖拽/选择/剪贴板粘贴） ----
const uploadVisible = ref(false)
// 上传弹窗分类选项：categories['invoice'] 分类列表（含新增自定义类型），复合值 scope__name
const invoiceCats = ref<any[]>([])
const uploadTypeOptions = computed(() => {
  const cats = invoiceCats.value.filter((c: any) => c.enabled !== false)
  if (!cats.length) return [{ label: '发票', value: 'invoice__发票' }]
  return cats.map((c: any) => ({ label: c.name, value: `invoice__${c.name}` }))
})
// 上传落库分类 = 当前子标签（无子标签卡片 = 卡片名）。弹窗锁定这个值，
// 用户只需拖文件，不再选分类 —— 分类错了就切标签再传。
const uploadTypeValue = computed(() => `invoice__${filterInvoiceType.value || activeCard.value}`)
// 弹窗顶部的轻量归属提示：上传至 能耗发票 / 电费发票
// 第 98 轮：activeCard 是卡片 **id**（自定义卡为 invoice-card-xxx），
// 提示文案必须换成卡片名，否则真机上会显示「上传至 invoice-card-energy / 电费发票」。
const uploadTargetLabel = computed(() => {
  const cardName = cardOfCards(invoiceCards.value, activeCard.value)?.label || activeCard.value
  return subTabOptions.value.length ? `${cardName} / ${activeSubTab.value}` : cardName
})
const onUploadDone = async (typeName?: string) => {
  // 上传完成联动：本次落库的分类就是当前子标签（弹窗已锁定分类），
  // 但仍按传入值反推卡片，兼容"在 A 卡片上传、结果落在 B 分类"的历史语义。
  if (typeName) {
    const card = cardKeyOfCategoryIn(invoiceCards.value, typeName)
    if (card !== activeCard.value) {
      activeCard.value = card
      activeSubTab.value = subTabOptions.value.includes(typeName)
        ? typeName : defaultCategoryOfCards(invoiceCards.value, card)
    } else if (subTabOptions.value.includes(typeName)) {
      activeSubTab.value = typeName
    }
    if (typeName !== filterInvoiceType.value) filterInvoiceType.value = typeName
  }
  await loadFiles(true)
  loadInvoiceOverview()
}
// 上传历史抽屉内容变化：
// - 删除（带 deletedIds）：异步删除，先乐观移除再延迟权威对账（见 schedulePostDeleteRefresh）；
// - 重新提取等（无 payload）：custom_metadata 已同步写回，立即刷新。
const onUploadHistoryChanged = (payload?: { deletedIds?: string[] }) => {
  if (payload?.deletedIds?.length) {
    optimisticRemoveInvoiceRows(new Set(payload.deletedIds), new Set())
    schedulePostDeleteRefresh()
    return
  }
  loadFiles(true)
  loadInvoiceOverview()
}

// ---- 轮询解析 + 提取（统一 composable） ----
const {
  extractInFlight, extractFailed, pendingFiles,
  start: startPolling, stop: stopPolling, scanOnce, setPollingInterval,
} = useBusinessPolling({
  kbId,
  // 第 42 轮：绑定共享上传历史数据源（状态条 / 历史卡 / 抽屉同源、全域感知）
  scope: 'invoice',
  // 传入当前细分分类：自动提取（轮询）此前不带 cert_type，后端只能靠票面推断，
  // 推断结果不在启用列表时就降级成「其它票据」，覆盖了用户上传时选择的分类。
  extractFn: (kid, fileId) => extractBusinessDocument(kid, fileId, 'invoice', filterInvoiceType.value || undefined),
  onPendingFiles: (files) => {
    // 状态条展示所有「进行中」文件：不仅新上传待解析/待提取的文件，也包括
    // 已产生发票行、正处于「重新解析/重新提取」中的文件（重解/重提选中的记录
    // 必然已有发票行，若按行过滤会把它们排除出状态条，只剩 toast 提示）。
    // 轮询已保证 pend 只含解析中/提取中文件，完成/失败的文件不会进入这里。
    pendingFiles.value = files
  },
  onRemoved: (item) => {
    MessagePlugin.info(`「${item.file_name || item.title}」不是电子发票，已保留待人工复核`)
    loadTaxRates()
  },
  // 轮询 tick：**reset 请求进行中时直接跳过**。
  //
  // 真机事故（第 24 轮任务一）：搜索关键词后 applyFilter → loadFiles(true)，
  // 与此同时 onTick 的 loadFiles()（非 reset）也在发请求。两者共享 listSeq，
  // reset 请求的响应回来时发现 mySeq !== listSeq（被 tick 递增了）→ **被当作过期
  // 响应丢弃** → 列表停在 0 行，用户看到「搜索后一条都没有」。
  //
  // 判据用 listLoading（reset 期间为 true）：reset 期间不发起轮询请求，
  // 等它落定后下一轮 tick 再补 —— 最多延迟一个轮询周期（3s），不会丢数据。
  onTick: () => {
    if (listLoading.value) return
    loadFiles()
  },
})

// 上传任务实时进度（来自上传弹窗 @progress，车队同款）：多文件同时进行时轮播展示
// percent 允许 null：解析/提取阶段后端只给状态枚举，没有真实百分比，
// 状态条据此只显示阶段与文件名（不编造假进度）。
const uploadProgress = ref<{ name: string; stage: 'uploading' | 'parsing' | 'extracting'; percent: number | null }[]>([])
const progressIndex = ref(0)
let progressTimer: ReturnType<typeof setInterval> | null = null
function onUploadProgress(items: { name: string; stage: 'uploading' | 'parsing' | 'extracting'; percent: number | null }[]) {
  uploadProgress.value = filterLiveProgress(items)
  if (uploadProgress.value.length <= 1) {
    progressIndex.value = 0
    if (progressTimer) { clearInterval(progressTimer); progressTimer = null }
    return
  }
  if (progressTimer) return
  progressTimer = setInterval(() => {
    if (uploadProgress.value.length <= 1) {
      if (progressTimer) { clearInterval(progressTimer); progressTimer = null }
      return
    }
    progressIndex.value = (progressIndex.value + 1) % uploadProgress.value.length
  }, 3000)
}
// 表格里该文件已「提取完成/失败」的，不再保留旧的「正在提取…N%」进度项
function filterLiveProgress(items: any[]) {
  const doneNames = new Set(
    invoiceRows.value
      .filter((r) => r.extractStatus === 'success' || r.extractStatus === 'failed')
      .map((r) => r.fileName),
  )
  return items.filter((it: any) => !doneNames.has(it.name))
}
// 轮询刷新列表后：用表格实际 extractStatus 清掉已完成文件的残留进度
watch(invoiceRows, () => {
  if (!uploadProgress.value.length) return
  uploadProgress.value = filterLiveProgress(uploadProgress.value)
})
function stopProgressTimer() {
  if (progressTimer) { clearInterval(progressTimer); progressTimer = null }
}
onBeforeUnmount(stopProgressTimer)
// 新建态的文档级监听必须随页面销毁移除，否则切路由后点任何地方都会
// 触发一次对已卸载组件的写操作。
onBeforeUnmount(clearAddCardOutside)
// 展开期的文档级 mousemove 与收起计时器同样要随页面销毁清理
onBeforeUnmount(() => {
  collapseAddCard()
})

// 解析/提取实时进度（弹窗关闭后兜底数据源）：
// 后端轮询只返回状态枚举（pending/processing/completed + extract_status），无真实百分比。
// 沿用上传弹窗同款"按耗时估算"口径：parsing 8→92、extracting 30→100；
// 起点 = 文件首次进入进行中集合的时刻（fileStartAt 记忆表）。
const fileStartAt = new Map<string, number>()
const liveProgress = computed(() => {
  const now = Date.now()
  return pendingFiles.value.map((f) => {
    const id = f.id
    if (!fileStartAt.has(id)) fileStartAt.set(id, now)
    const start = fileStartAt.get(id)!
    const elapsed = (now - start) / 1000
    const ps = f.parse_status || ''
    const es = f.custom_metadata?.extract_status || ''
    const name = f.file_name || f.title || id
    // 解析已完成、提取进行中 → 提取阶段；否则视为解析阶段
    if (ps === 'completed' && (!es || es === 'pending' || es === 'processing')) {
      // 提取阶段**不显示百分比**：后端只返回状态枚举（pending/processing），没有真实
      // 进度数据；此前的 30 + elapsed*2 估算在 35 秒后就封顶 100%，用户看到的是
      // "进度 100% 却迟迟不出结果"（实为假进度，2026-10-17 用户反馈）。
      // 这里给 percent=null，组件只展示阶段与文件名，不再误导。
      return { name, stage: 'extracting' as const, percent: null, elapsedSec: Math.round(elapsed) }
    }
    // 解析阶段同样没有真实百分比（后端只给状态枚举），统一展示"已用时长"，
    // 不用 10+elapsed*4 这类估算——用户已明确要求"算不准就换一种方式反映进度"。
    return { name, stage: 'parsing' as const, percent: null, elapsedSec: Math.round(elapsed) }
  })
})
// pendingFiles 的唯一订阅点（原先有两个重复 watch，每轮轮询各跑一次）：
//  1) 集合变化 → 重载 KPI（解析/提取完成后卡片数字要跟着动）；
//  2) 清理已离开集合的进度起点（避免 id 复用导致百分比从旧值续算）；
//  3) 空闲降频：没有在途文件时把轮询从 3s 退到 15s，有新任务立刻回到 3s。
//     这一步直接削减了空转时 80% 的 /invoices 请求。
const IDLE_POLL_MS = 15000
const ACTIVE_POLL_MS = 3000
let lastPendingKey = ''
watch(pendingFiles, (v) => {
  const key = v.map((f: any) => f.id).sort().join(',')
  if (key !== lastPendingKey) {
    lastPendingKey = key
    if (kbId.value) loadInvoiceOverview()
  }
  const alive = new Set(v.map((f: any) => f.id))
  for (const id of Array.from(fileStartAt.keys())) {
    if (!alive.has(id)) fileStartAt.delete(id)
  }
  setPollingInterval(v.length > 0 ? ACTIVE_POLL_MS : IDLE_POLL_MS)
})
// 弹窗打开期间优先展示上传弹窗上报的真实进度（含真实上传百分比）；
// 弹窗关闭后 uploadProgress 停更，自动切换到轮询派生的解析/提取进度，状态条不中断。
const displayProgress = computed(() =>
  uploadProgress.value.length ? uploadProgress.value : liveProgress.value,
)

const { statusOf, rowTags } = useDocStatus({
  extractInFlight, extractFailed, currentDetail,
  scope: 'invoice', notLabel: '非发票',
  // 发票行级状态以后端归一结果为准：单张票核心字段完整就是「提取成功」，
  // 不因同文件重提（文件级 pending/processing/failed）被打回中间态。
  preferRecordedSuccess: true,
})

// ---- 详情抽屉 ----
// 行点击打开详情；点击多选 checkbox 区域不触发（避免勾选即弹窗）
const onRowClick = (row: InvoiceRow, e?: MouseEvent) => {
  const t = e?.target as HTMLElement | null
  if (t?.closest('.t-table__cell-check') || t?.closest('.t-checkbox') || t?.closest('input[type="checkbox"]')) return
  openDetail(row)
}
const openDetail = async (row: InvoiceRow) => {
  if (row.kind === 'pending') return
  currentRow.value = row
  currentDetail.value = null
  // 先填充表单再打开抽屉：editFieldDefs 依赖 editForm.invoice_type，
  // 若先 detailVisible=true 再 fillEditForm，抽屉打开瞬间会渲染上一分类（或空）的字段，
  // 造成「先显示发票字段再跳转收据字段」的闪烁。行级 invoiceType/category 已就绪，可立即定字段。
  fillEditForm(true)
  detailVisible.value = true
  try {
    const res: any = await getKnowledgeDetails(row.knowledgeId)
    const detail = res?.data || res
    if (detail && typeof detail === 'object') {
      currentDetail.value = detail
      if (detail.custom_metadata) {
        const parsed = parseCustomMetadata(detail)
        // 子记录定位必须有**强标识**（票号优先，页码次之）：
        // 旧实现末尾挂了 `|| parsed[0]`，一旦票号/页码对不上就会拿第一张票的数据
        // 覆盖当前行 —— 多页文件里表现为「点第 5 行，抽屉显示第 1 行的购销方/明细」。
        // 定位不到就保持列表行自身的数据，绝不跨票借用。
        const match = parsed.find(p => !!row.invoiceNo && p.invoiceNo === row.invoiceNo)
          || parsed.find(p => !!row.page && p.page === row.page && (!row.invoiceNo || !p.invoiceNo))
        // 票号必须一致才允许合并（页码相同但票号不同 = 同页两张票，不可混用）。
        if (match && (!row.invoiceNo || !match.invoiceNo || match.invoiceNo === row.invoiceNo)) {
          // 明细严格取**该子记录自身**的 items（第 27 轮）。
          //
          // 多页发票的每一页都是独立子记录，明细只属于它自己那一页。文档顶层
          // `custom_metadata.items` 是某单页的残留，一旦回退读取，整个文档所有页
          // 会显示同一条明细（真机事故：19 页全部显示 P14 的 6.45/0.19）。
          // 因此这里只认两个来源，且都不跨记录：
          //   1) 列表行 items（后端按票归一后的记录级明细，含 extra 子列）；
          //   2) 详情里**同一票号**子记录的 items。
          // 列表行有明细时以列表行为准（它带分类子列），否则用详情同票号的明细；
          // 两者都没有就渲染空表，让用户看到「无明细」而不是别页的脏数据。
          const rowItems = Array.isArray(row.items) ? row.items : []
          const matchItems = Array.isArray(match.items) ? match.items : []
          const keepItems = rowItems.length ? rowItems : matchItems
          // **状态必须以列表行为准**（第 25 轮问题 1）。
          //
          // 详情接口返回的是票级原始 JSON，可能带 `extract_status`（文档级口径）
          // 或干脆没有该字段；而列表行的 extractStatus 是后端归一后的**记录级**
          // 状态（核心字段齐全即 success）。用 `...match` 覆盖会让抽屉显示
          // 「提取失败」而列表显示「提取成功」—— 同一张票两处矛盾（真机图 1）。
          // 因此这里显式把行的状态字段钉回去。
          currentRow.value = { ...row, ...match, items: keepItems, extractStatus: row.extractStatus, extractError: row.extractError }
          // 详情数据到达后补填一次（发票类型/字段值以落库数据为准）。
          // 非强制：用户在等待期间已经动过的输入必须保留（见 fillEditForm 注释）。
          fillEditForm(false)
        }
      }
    }
  } catch { /* 详情刷新失败不影响查看 */ }
}

// 第 80 轮：抽屉标题极简化 —— 只保留 4 字「发票详情」，不再拼发票号
// （长编号会把标题挤到一行放不下，且编号在表单里已经有了）。
const detailTitle = computed(() => '发票详情')

// ---- 字段编辑 + 手动保存 ----
// 明细子列口径（单一权威源 = 分类字段配置中 items 字段的 sub_fields，设置抽屉可编辑）。
// 通行费发票 → 车牌号/车辆类型/通行日期起止；电费/普通等 → 规格型号/单位/数量/单价；
// 分类未配置子列时回退标准 7 列（项目名称/单位/数量/单价/金额/税率/税额），
// 保证非明细分类与旧数据仍可编辑。
const fallbackItemSubFields = () => [
  { key: 'name', label: '项目名称', dataType: 'text' },
  { key: 'spec', label: '规格型号', dataType: 'text' },
  { key: 'unit', label: '单位', dataType: 'text' },
  { key: 'qty', label: '数量', dataType: 'number' },
  { key: 'price', label: '单价', dataType: 'number' },
  { key: 'amount', label: '金额', dataType: 'number' },
  { key: 'tax_rate', label: '税率/征收率', dataType: 'number' },
  { key: 'tax_amount', label: '税额', dataType: 'number' },
]
// 按行计算明细子列（列表行 hover 回显用；itemSubFields 复用同一口径，仅绑定当前编辑行）
const subFieldsOfRow = (row: InvoiceRow | null) => {
  if (!row) return fallbackItemSubFields()
  const targetType = row.invoiceType || row.category || filterInvoiceType.value || ''
  const cats = (invoiceCats.value || []).filter((c: any) => c.enabled !== false)
  const hit = cats.find((c: any) => c.name === targetType) || cats[0]
  const itemsF = (hit?.subs || []).find((s: any) => s.name === 'items')
  const sfs: any[] = itemsF?.sub_fields || []
  return sfs.length ? sfs : fallbackItemSubFields()
}

/**
 * 明细浮层专用：只保留启用的子项列。
 *
 * 与 subFieldsOfRow 分开的原因：详情抽屉的明细编辑表需要"一定有几列可填"，
 * 所以它保留 fallback；而浮层是只读展示，用户关掉的列必须真的消失。
 */
const enabledSubFieldsOfRow = (row: InvoiceRow | null) => {
  const all = subFieldsOfRow(row)
  const sfs: any[] = row ? ((((invoiceCats.value || []).filter((c: any) => c.enabled !== false)
    .find((c: any) => c.name === (row.invoiceType || row.category || filterInvoiceType.value || ''))?.subs || [])
    .find((x: any) => x.name === 'items')?.sub_fields) || []) : []
  // 分类没配子列（走 fallback）时全部保留；配了子列就按 enabled 过滤
  if (!sfs.length) return all
  return all.filter((sf: any) => {
    const hit = sfs.find((x: any) => String(x.key || '') === String(sf.key || ''))
    return !hit || hit.enabled !== false
  })
}

const itemSubFields = computed(() => subFieldsOfRow(currentRow.value))

/**
 * 当前记录所属分类是否真的启用了「项目明细」（第 111 轮，六同步）。
 *
 * 旧实现把 `supports-sub-fields` 无条件写成 true —— 只要分类里曾经有过明细配置，
 * 或者压根没配（subFieldsOfRow 会走 fallback 兜底列），抽屉就恒渲染这一块。
 * 用户在设置抽屉里关掉 / 删掉「项目明细」后，编辑抽屉仍然照旧显示，属于典型的
 * 「设置里没有、编辑抽屉里却有」。
 *
 * 这里**不做兜底分类**：找不到当前分类就返回 false（宁可少渲染一块，
 * 也不要把别的分类的配置套到这张票上）。
 */
const itemsFieldEnabledOfRow = (row: InvoiceRow | null): boolean => {
  if (!row) return false
  const targetType = row.invoiceType || row.category || filterInvoiceType.value || ''
  if (!targetType) return false
  const cats = (invoiceCats.value || []).filter((c: any) => c.enabled !== false)
  const hit = cats.find((c: any) => String(c.name || '') === targetType)
  const itemsF = (hit?.subs || []).find((s: any) => String(s?.name || '') === 'items')
  return !!itemsF && itemsF.enabled !== false
}
const detailItemsEnabled = computed(() => itemsFieldEnabledOfRow(currentRow.value))
// 写入明细行子列值：标准键写行对象；分类子列写 extra 桶（后端 UnmarshalJSON 自动收集）

// 行数据 → 编辑表单：口径全部在 businessDetailForm.ts（纯函数 + 单测锁定），
// 本页只注入发票自己的字典与工具函数（分类/备注片段/契约键归一）。
const detailBaseline = ref<any>(null)
const detailDirty = ref(false)
/**
 * 行数据 → 编辑表单。
 *
 * `force = false`（详情异步返回时的重填）**不覆盖用户已经动过的字段**：
 * 打开抽屉时先用列表行填一次让界面立刻有值，详情接口返回（通常 0.3~2 秒）再填一次
 * 会把这期间用户敲进去的内容整片冲掉 —— 真机表现就是「金额/税率/税额/开票人
 * 怎么都输不进去」。所以重填只在用户尚未编辑（非 dirty）时整体替换；
 * 已编辑则只补齐**仍为空**的字段（详情常带列表没有的值，如页内明细 extra）。
 */
const fillEditForm = (force = true) => {
  const r = currentRow.value
  if (!r) return
  const next = fillDetailForm({
    row: r,
    cats: invoiceCats.value || [],
    filterType: filterInvoiceType.value || '',
    itemSubFields: itemSubFields.value,
    isRemarkPart: (n: string) => isRemarkPartField(n),
    remarkPartOf: (remark: string, n: string) => remarkPartOf(remark, n),
    fieldKeyOf: (n: string) => invoiceFieldKeyOf(n),
    dict: INVOICE_FIELD_LABELS,
  })
  if (!force && detailDirty.value) {
    // 用户已在编辑：只补空字段，绝不覆盖已输入的值
    const cur = editForm.value
    for (const [k, v] of Object.entries(next.data || {})) {
      const cv = cur.data?.[k]
      if (cv === '' || cv === null || cv === undefined) cur.data[k] = v
    }
    cur.items = Array.isArray(cur.items) && cur.items.length ? cur.items : next.items
    return
  }
  // 第 114 轮：引用字段（历史记录列）在抽屉里必须是**只读且有值**。
  // fillDetailForm 只按字段名从行对象取值，引用字段取不到，表现为一片空白；
  // 这里统一按 source 回填一次（保存时不会被提交，只读字段不参与载荷）。
  const rowAny: any = r
  for (const [key] of Object.entries(next.data || {})) {
    const ref = refFieldValue(rowAny, key)
    if (ref !== undefined && (next.data as any)[key] === '') (next.data as any)[key] = ref
  }
  editForm.value = next
  // 脏检查基线：保存按钮按"是否真改动"启用，避免打开抽屉就允许空保存
  detailBaseline.value = JSON.parse(JSON.stringify(editForm.value))
  detailDirty.value = false
}
watch(editForm, () => {
  detailDirty.value = isDetailFormDirty(detailBaseline.value, editForm.value)
}, { deep: true })

// 明细行联动计算（保留两位小数）：
//   金额 = 数量 × 单价；税额 = 金额 × 税率(%)。
// 手动改金额/税率时只联动税额，避免覆盖用户手填的金额。

const saveEditForm = async () => {
  await persistEditForm(false)
}

// 单号重复二次确认：后端 409 + DUPLICATE_INVOICE_NO 时先询问，确认后 force 重试
const dupConfirmVisible = ref(false)
const dupNo = ref('')
const onDupConfirm = async () => {
  dupConfirmVisible.value = false
  await persistEditForm(true)
}

// 源文件预览：默认折叠、展开才挂载，由 BusinessSplitDetailDrawer 负责
const persistEditForm = async (force: boolean) => {
  const now = currentRow.value
  if (!now) return
  autoSaving.value = true
  try {
    const res: any = await getKnowledgeDetails(now.knowledgeId)
    const detail = res?.data || res
    const meta = detail?.custom_metadata || {}
    const invoices = Array.isArray(meta.invoices) ? [...meta.invoices] : []
    // 表单 → 载荷：税率百分比↔小数、备注片段回写、动态字段入 fields 桶全部走纯函数
    const updated = buildDetailPayload({
      data: editForm.value.data || {},
      remarkParts: editForm.value.remarkParts || {},
      invoiceType: editForm.value.invoice_type || '',
      items: editForm.value.items,
      setRemarkPart,
    })
    // 第 117-B12 轮：所属期锁定规则。
    // 用户把所属期改成与原来不同的值 → 锁定（后续重提不得覆盖）；
    // 未改动 → 保持原有锁定状态；清空 → 解锁（回到默认规则）。
    const origPeriod = String((now as any).accounting_period || '')
    const nextPeriod = String(updated.accounting_period || '')
    if (nextPeriod && nextPeriod !== origPeriod) {
      updated.accounting_period_locked = true
    } else if (nextPeriod) {
      updated.accounting_period_locked = !!(now as any).accounting_period_locked
    } else {
      updated.accounting_period_locked = false
    }
    const nowPage = now.page && now.page >= 1 ? now.page : 0
    const targetIdx = findInvoiceIndex(invoices, nowPage, now.invoiceNo)
    if (targetIdx >= 0) {
      // 同文件级联：发票类型实质性变更时同步该文件下所有发票（概览卡按 category 精确匹配）
      cascadeInvoiceType(invoices, targetIdx, updated.invoice_type)
      invoices[targetIdx] = { ...invoices[targetIdx], ...updated, page: nowPage || invoices[targetIdx]?.page }
    }
    else invoices.push({ ...updated, page: nowPage || 0 })
    // 无任何有效字段 → 保持"待补录"状态，记录不因空数据而从列表消失
    const { status: nextStatus, error: nextError } = extractStatusOf(hasInvoiceData(invoices))
    // 文件级归档分类同步为最新发票类型。
    //
    // **两个分类键必须同源**（第 23 轮 issue 3）：列表分类归属读 invoice_category
    // 优先、fleet_cert_type 兜底，只写其中一个就会出现「抽屉里改了类型、列表还挂在
    // 原分类」。这里两个键一起写；后端 UpdateInvoiceMetadata 也会再归一一次兜底。
    const nextType = editForm.value.invoice_type || ''
    const newMeta = {
      ...meta,
      kind: 'invoice',
      invoices,
      invoice_category: nextType,
      fleet_cert_type: nextType,
      extract_status: nextStatus,
      extract_error: nextError,
    }
    await updateBusinessMetadata(kbId.value, now.knowledgeId, newMeta, force)
    if (currentRow.value) currentRow.value = { ...currentRow.value, ...updated, extractStatus: nextStatus }
    // 同步列表行，保证编辑后列表立即刷新（shallowRef：整体替换数组触发更新）
    const listIdx = invoiceRows.value.findIndex((r: any) => r.rowKey === now.rowKey)
    if (listIdx >= 0) {
      invoiceRows.value = invoiceRows.value.map((r: any, i: number) =>
        (i === listIdx ? mergeRowAfterSave(r, updated, nextStatus, nextError) : r))
    }
    // 同文件级联后，同步列表中同一文件的其他行类型展示（loadFiles 随后全量刷新兜底）
    if (updated.invoice_type && now.knowledgeId) {
      const kid = now.knowledgeId
      invoiceRows.value = invoiceRows.value.map((r: any) =>
        r.knowledgeId === kid && String(r.invoiceType || '') !== updated.invoice_type
          ? { ...r, invoiceType: updated.invoice_type } : r)
    }
    // 手动保存：成功后关闭详情抽屉（对齐车队行内保存）
    detailVisible.value = false
    // 记录修改后自动刷新：列表汇总与概览卡片随最新数据同步
    loadFiles(true)
    loadInvoiceOverview()
  } catch (e: any) {
    if (e?.status === 409 && String(e?.message || '').startsWith('DUPLICATE_INVOICE_NO')) {
      // 单号重复：弹二次确认，确认后 force 重试；取消留在编辑态
      dupNo.value = String(e?.message || '').split(':').pop() || ''
      dupConfirmVisible.value = true
      return
    }
    MessagePlugin.error(e?.message || '保存失败')
  } finally {
    autoSaving.value = false
  }
}

// 抽屉底部动作：删除（按页/整份，走中台 listSync 的级联编排）与重新提取
// 第 117-B12.1 轮：抽屉删除改「二次确认」。
// 情况 B（单页源文件 / 本次是最后一条剩余记录）必须在弹窗里明确提醒将连同源文件一并删除。
const detailDeleteVisible = ref(false)
const detailDeleteText = computed(() => {
  const r = currentRow.value
  if (!r) return ''
  const total = Number((r as any).linkedCount) || fileInvoiceCounts.value.get(r.knowledgeId) || 1
  const selectedSameFile = invoiceRows.value.filter((x: any) => x.knowledgeId === r.knowledgeId).length || 1
  if (total <= 1 || selectedSameFile <= 1) {
    return '所选记录为源文件的唯一/最后一条发票，删除后将连同源文件一并删除，且不可恢复。'
  }
  return '确定删除该条发票记录吗？删除后不可恢复。'
})
const onDetailDelete = () => {
  if (!currentRow.value) return
  detailDeleteVisible.value = true
}
const onDetailDeleteConfirm = async () => {
  const r = currentRow.value
  detailDeleteVisible.value = false
  if (!r) return
  try {
    await doPageDelete([r])
    await finishDelete()
    detailVisible.value = false
  } catch (e: any) { MessagePlugin.error(e?.message || '删除失败') }
}
const onDetailReExtract = async () => {
  const r = currentRow.value
  if (!r?.knowledgeId) return
  try {
    await extractBusinessDocument(kbId.value, r.knowledgeId, 'invoice', filterInvoiceType.value || undefined)
    MessagePlugin.success('已提交重新提取')
    detailVisible.value = false
    loadFiles(true)
  } catch (e: any) {
    if (!isExtractInProgress(e)) MessagePlugin.error(e?.message || '重新提取失败')
  }
}

// formatAmount / formatRate 已收入 businessFormat.ts（明细浮层中台组件共用同一口径）
// 发票内所有不同税率档（用于 tooltip 展示全部档位；列表展示金额最大项税率）
const rateVariants = (row: InvoiceRow): number[] => {
  const set = new Set<number>()
  for (const it of row.items || []) {
    const r = Number(it?.tax_rate)
    if (Number.isFinite(r) && r > 0) set.add(Math.round(r * 10000) / 10000)
  }
  if (set.size === 0) {
    const t = Number(row.taxRate)
    if (Number.isFinite(t) && t > 0) set.add(Math.round(t * 10000) / 10000)
  }
  return [...set]
}

// 税率列紧凑文本：多档税率以顿号拼接（13%、9%、6%），单档直接显示
const rateTextOf = (row: InvoiceRow): string => {
  const vs = rateVariants(row)
  return vs.length ? vs.map(formatRate).join('、') : formatRate(row.taxRate)
}

// ---- 浮动工具栏 ----
// 批量解析/提取的并发上限：后端提取为串行模型调用（内部排队），前端无需无上限并发，
// 3 并发足够掩盖请求排队抖动，又不至于把后端队列一次塞满。
const BATCH_CONCURRENCY = 3

// 轻量并发池：以 limit 上限消费 items，返回与入参同序的 allSettled 结果；
// 单个任务失败不中断整体，语义与 Promise.allSettled 一致（避免引入第三方库）。
async function settleInBatches<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<unknown>): Promise<PromiseSettledResult<unknown>[]> {
  const results: PromiseSettledResult<unknown>[] = new Array(items.length)
  let cursor = 0
  const worker = async () => {
    while (cursor < items.length) {
      const i = cursor++
      results[i] = await Promise.resolve().then(() => fn(items[i])).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason }),
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()))
  return results
}

/**
 * 第 102 轮：`handleReExtract` = 重新解析 → 等解析完成 → 自动提取（二合一串联）。
 *
 * 为什么必须串联而不是并列两个按钮：提取读的是**已解析**的 chunk 文本，
 * 源文件内容变了但没重解析时，提取出来的还是旧结果。真机上大量
 * 「点了重新提取、字段没变」都是这个原因（用户以为提取没生效）。
 *
 * 与「历史记录」页的串联口径完全一致（同一套阶段语义），
 * 差别只在批量并发：这里按 BATCH_CONCURRENCY 分批解析，再统一等完成。
 */
const REEXTRACT_POLL_MS = 2500
/** 单文件等待解析完成的上限（真机大 PDF 约 40~90s，留足余量）。 */
const REEXTRACT_TIMEOUT_MS = 240000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 读共享上传快照里的实时 parse_status。 */
function liveParseStatusOf(kid: string): string {
  const hit = getUploadHistoryFiles('invoice').find((r: any) => String(r.id) === kid)
  return String((hit as any)?.parse_status || '')
}

/** 等某个文件解析完成；failed / 超时返回 false。 */
async function waitParseSettled(kid: string): Promise<boolean> {
  const deadline = Date.now() + REEXTRACT_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(REEXTRACT_POLL_MS)
    await refreshUploadHistory('invoice')
    const st = liveParseStatusOf(kid)
    if (st === 'completed' || st === 'success') return true
    if (st === 'failed') return false
  }
  return false
}

/**
 * 「仅提取」：**跳过源文件重新解析**，直接对已有解析结果执行业务字段提取。
 *
 * 与 `handleReExtract`（全流程）的分工：
 *   · 仅提取 —— 换了提取规则 / 上次提取失败，但解析结果本身没问题。
 *     省掉几十秒的 PDF 重新拆页，是日常最高频的场景。
 *   · 确定 —— 源文件换了内容或解析本身出了问题，必须先从源文件重解析。
 *
 * 状态条口径：直接进「提取中」阶段，不出现「解析中」——
 * 否则用户会以为又在拆页，与实际行为不符。
 */
const handleExtractOnly = async () => {
  const all = selectedIds.value
  if (!all.length) { MessagePlugin.info('请先选中要重新提取的发票'); return }
  // 跳过已在提取中的文件（后端 extractMu 按文件防重入，重复提交会 409）
  const ids = all.filter(kid => !extractInFlight.value.has(kid))
  const skipped = all.length - ids.length
  if (!ids.length) {
    MessagePlugin.info('所选文件均正在提取中，请稍候')
    return
  }
  extractBusy.value = true
  const nameOfKid = (kid: string) => {
    const row = invoiceRows.value.find(r => String(r.knowledgeId) === kid)
    const hit = getUploadHistoryFiles('invoice').find((r: any) => String(r.id) === kid)
    return String(row?.fileName || (hit as any)?.file_name || (hit as any)?.title || kid)
  }
  // 直接进「提取中」阶段（不经过 parsing）
  uploadProgress.value = ids.map(kid => ({
    name: nameOfKid(kid),
    stage: 'extracting' as const,
    percent: null,
  }))
  for (const kid of ids) extractInFlight.value.add(kid)
  let ok = 0
  let conflict = 0
  try {
    for (const kid of ids) {
      extractFailed.value.delete(kid)
      try {
        await extractBusinessDocument(kbId.value, kid, 'invoice', filterInvoiceType.value || undefined)
        ok++
      } catch (e: unknown) {
        if (isExtractInProgress(e)) { conflict++; continue }
        extractFailed.value.set(kid, Date.now())
      }
    }
    const fail = ids.length - ok - conflict
    if (fail === 0 && conflict === 0 && skipped === 0) {
      MessagePlugin.success(`已重新提取 ${ok} 个文件`)
    } else {
      const parts: string[] = []
      if (ok) parts.push(`${ok} 个已提交`)
      if (conflict) parts.push(`${conflict} 个正在提取中`)
      if (fail) parts.push(`${fail} 个提交失败`)
      if (skipped) parts.push(`${skipped} 个已在提取中，未重复提交`)
      MessagePlugin.warning(parts.join('，'))
    }
    scanOnce()
    loadFiles(true)
    loadInvoiceOverview()
    // 第 115.6 轮：提交成功后清选并隐藏浮动栏。
    // 任务已进后端队列，勾选留着只会继续遮挡列表；顶部状态条会接管进度反馈。
    clearSelectionSafe()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重新提取失败')
  } finally {
    extractBusy.value = false
    uploadProgress.value = []
  }
}

const extractBusy = ref(false)
const handleReExtract = async () => {
  const all = selectedIds.value
  if (!all.length) { MessagePlugin.info('请先选中要重新提取的发票'); return }
  // 跳过已在提取中的文件（轮询自动提取或前一次手动提交仍在途）：
  // 后端 extractMu 按文件防重入，重复提交会 409；前端 in-flight 先挡一轮
  const ids = all.filter(kid => !extractInFlight.value.has(kid))
  const skipped = all.length - ids.length
  if (!ids.length) {
    MessagePlugin.info('所选文件均正在提取中，请稍候')
    return
  }
  extractBusy.value = true
  // 第 104 轮：点击确认的**瞬间**就把目标文件写进与上传共用的进度源，
  // 状态条立刻亮起（<=200ms），不再只剩底栏按钮干转圈。
  //
  // 旧实现是 `uploadProgress.value = []` 先清空，然后等 settleInBatches 的
  // 第一个 await 与下一轮 scanOnce 轮询（2.5~3s）才重新有内容 —— 中间这几秒
  // 用户完全看不到「我点的操作到底有没有生效」。
  // 现在先按「解析中」占位（阶段与 percent 口径与上传弹窗一致：
  // 后端只给状态枚举，没有真实百分比，因此 percent 传 null，只显示阶段与文件名）。
  const nameOfKid = (kid: string) => {
    const row = invoiceRows.value.find(r => String(r.knowledgeId) === kid)
    const hit = getUploadHistoryFiles('invoice').find((r: any) => String(r.id) === kid)
    return String(row?.fileName || (hit as any)?.file_name || (hit as any)?.title || kid)
  }
  uploadProgress.value = ids.map(kid => ({
    name: nameOfKid(kid),
    stage: 'parsing' as const,
    percent: null,
  }))
  // 标记为在途：让 displayProgress 优先展示这份本地进度，而不是等轮询派生
  for (const kid of ids) extractInFlight.value.add(kid)
  let ok = 0
  let conflict = 0
  let parseFail = 0
  try {
    // ① 批量重新解析（物理文件重新拆页）
    const parseResults = await settleInBatches(ids, BATCH_CONCURRENCY, kid => reparseKnowledge(kid))
    scanOnce()
    // ② 逐个等解析完成 → 自动衔接提取
    for (let i = 0; i < ids.length; i++) {
      const kid = ids[i]
      if (parseResults[i].status !== 'fulfilled') { parseFail++; continue }
      const parsed = await waitParseSettled(kid)
      if (!parsed) { parseFail++; continue }
      extractInFlight.value.add(kid)
      extractFailed.value.delete(kid)
      try {
        // 携带当前细分分类：锚定同文件多页发票的类型，避免缺 fleet_cert_type
        // 的历史文件被降级成「其它票据」
        await extractBusinessDocument(kbId.value, kid, 'invoice', filterInvoiceType.value || undefined)
        ok++
      } catch (e: unknown) {
        // 409 = 后端 extractMu 判定该文件正被提取（另一标签/请求在途），
        // 属重复提交而非失败 —— 不写 extractFailed，避免状态列误报「提取失败」。
        if (isExtractInProgress(e)) { conflict++; continue }
        extractFailed.value.set(kid, Date.now())
      }
    }
    const fail = ids.length - ok - conflict - parseFail
    if (parseFail === 0 && fail === 0 && conflict === 0 && skipped === 0) {
      MessagePlugin.success(`已重新提取 ${ok} 个文件`)
    } else {
      const parts: string[] = []
      if (ok) parts.push(`${ok} 个已提交`)
      if (conflict) parts.push(`${conflict} 个正在提取中`)
      if (parseFail) parts.push(`${parseFail} 个解析失败或超时`)
      if (fail) parts.push(`${fail} 个提交失败`)
      if (skipped) parts.push(`${skipped} 个已在提取中，未重复提交`)
      MessagePlugin.warning(parts.join('，'))
    }
    scanOnce()
    loadFiles(true)
    loadInvoiceOverview()
    // 第 115.6 轮：解析+提取全部提交后清选并隐藏浮动栏（同上，状态条接管进度）
    clearSelectionSafe()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '重新提取失败')
  } finally {
    extractBusy.value = false
    // 第 104 轮：本地占位进度必须在本轮结束时撤掉，否则状态条会一直停在
    // 「正在解析…」——后续真实进度由 displayProgress 的轮询派生分支接手
    // （pendingFiles 里仍有在途文件时状态条自然继续显示）。
    uploadProgress.value = []
  }
}


// 打印：把所有选中发票的页面合并为一个 PDF，单 iframe 预览打印
// （跨文件、同文件任意组合均支持；图片发票自动转 PDF 页；无页码记录回退整文件页）
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'tif', 'tiff']
const isImageRow = (r: any, blob: any) => {
  const ext = String(r.fileType || '').toLowerCase().replace(/^\./, '').split('/').pop() || ''
  if (IMAGE_EXTS.includes(ext)) return true
  const mime = (blob?.type || '').toLowerCase()
  return mime.startsWith('image/')
}
const handleBatchPrint = async () => {
  const rows = selectedRows.value
  if (!rows.length) return
  printBusy.value = true
  revokePrintUrl()
  printLoaded.value = false
  printCount.value = rows.length
  printVisible.value = true
  try {
    const out = await PDFDocument.create()
    const notes: string[] = []
    let mergedPages = 0
    for (const r of rows) {
      const blob: any = await previewKnowledgeFile(r.knowledgeId)
      if (!blob) { notes.push(`${r.invoiceNo || r.fileName}（获取源文件失败）`); continue }
      try {
        const src = await blob.arrayBuffer()
        // 图片格式发票：转为 PDF 页合并（支持跨文件/同文件任意组合）
        if (isImageRow(r, blob)) {
          const ext = String(r.fileType || '').toLowerCase()
          const isPng = ext.includes('png') || (blob?.type || '').toLowerCase().includes('png')
          const img = isPng ? await out.embedPng(src) : await out.embedJpg(src)
          const page = out.addPage([img.width, img.height])
          page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height })
          mergedPages++
          continue
        }
        const pdf = await PDFDocument.load(src, { ignoreEncryption: true })
        const pageCount = pdf.getPageCount()
        // 物理页码优先：page_no（SourceLocators）才是 PDF 里的真实页，
        // page 是票号序号（同页两票/同票跨页时两者不等）。
        const pdfPage = pdfPageOf(r)
        if (pdfPage >= 1) {
          if (pdfPage <= pageCount) {
            const [pg] = await out.copyPages(pdf, [pdfPage - 1])
            out.addPage(pg)
            mergedPages++
          } else {
            notes.push(`${r.invoiceNo || r.fileName}（页码 ${pdfPage} 超出文件 ${pageCount} 页，已并入整文件）`)
            const pages = await out.copyPages(pdf, pdf.getPageIndices())
            pages.forEach(p => out.addPage(p))
            mergedPages += pages.length
          }
        } else {
          notes.push(`${r.invoiceNo || r.fileName}（无页码，已并入整文件）`)
          const pages = await out.copyPages(pdf, pdf.getPageIndices())
          pages.forEach(p => out.addPage(p))
          mergedPages += pages.length
        }
      } catch {
        notes.push(`${r.invoiceNo || r.fileName}（页抽取失败，已并入整文件）`)
        try {
          const src = await blob.arrayBuffer()
          const pdf = await PDFDocument.load(src, { ignoreEncryption: true })
          const pages = await out.copyPages(pdf, pdf.getPageIndices())
          pages.forEach(p => out.addPage(p))
          mergedPages += pages.length
        } catch { /* 整文件也失败则跳过 */ }
      }
    }
    if (mergedPages === 0) {
      MessagePlugin.error('未获取到可打印的发票页面')
      printVisible.value = false
      return
    }
    const bytes = await out.save()
    revokePrintUrl()
    printUrl.value = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }))
    if (notes.length) {
      setTimeout(() => MessagePlugin.warning(notes.join('；')), 300)
    }
    // 第 115.6 轮：合并 PDF 生成成功、预览已可展示后立即清选并隐藏浮动栏。
    // 放在「mergedPages === 0」的早退之后——生成失败时保留勾选，用户可直接重试。
    clearSelectionSafe()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '打印预览生成失败')
    printVisible.value = false
  } finally {
    printBusy.value = false
  }
}

// 打印：调用预览 iframe 内的 PDF 查看器打印（打印完整合并 PDF，
// 无水印、无裁剪、含全部选中页面）
const doPrint = () => {
  const frame = document.querySelector('.print-preview-frame') as HTMLIFrameElement | null
  if (frame?.contentWindow) {
    try { frame.contentWindow.print(); return } catch { /* fallback */ }
  }
  window.print()
}

// 目录生成：把选中记录按「当前列表展示字段」生成表格式清单 PDF（A4 横/纵自适应），
// 复用打印弹窗预览，支持打印与下载
// 抽屉「提取状态」只读中文化（与列表 statusOf 中文口径一致）

// 项目明细 → 多行文本（列表列宽 / tooltip / 打印共用）
const itemsTextOf = (row: InvoiceRow): string =>
  (row.items || []).map((it: any) => {
    const q = it.qty !== undefined && it.qty !== null && it.qty !== '' ? ` ×${it.qty}` : ''
    const p = it.price !== undefined && it.price !== null && it.price !== '' ? ` ${formatAmount(it.price)}` : ''
    return `${it.name || ''}${q}${p}`
  }).join('\n')

// 字段配置开启「项目明细」后，抽屉才渲染明细编辑面板

const catalogValueOf = (row: InvoiceRow, key: string): string => {
  // 引用字段先解析（打印列表 / 导出 Excel 与列表同一口径，第 114 轮）
  const ref = refFieldValue(row, key)
  if (ref !== undefined) return ref
  switch (key) {
    case 'invoiceNo': return row.invoiceNo || ''
    case 'invoiceDate': return row.invoiceDate || ''
    case 'accounting_period': return row.accounting_period || ''
    case 'invoiceType': return row.invoiceType || ''
    case 'amount': return formatAmount(row.amount)
    case 'taxRate': return rateVariants(row).length ? rateVariants(row).map(formatRate).join('、') : formatRate(row.taxRate)
    case 'tax': return formatAmount(row.tax)
    case 'totalAmount': return formatAmount(row.totalAmount)
    case 'buyerName': return row.buyerName || ''
    case 'sellerName': return row.sellerName || ''
    case 'issuer': return row.issuer || ''
    case 'remark': return row.remark || ''
    case 'extractStatus': { const s = statusOf(row).label; return s === '--' ? '' : s }
    case 'tags': return rowTags(row).map((t: any) => t.name).join('、')
    case 'sellerTaxNo': return row.sellerTaxNo || ''
    case 'buyerTaxNo': return row.buyerTaxNo || ''
    case 'items': return itemsTextOf(row)
    case 'fileName': return row.fileName || ''
    default: {
      const v = (row as any)[key]
      // 第 108 轮：多选枚举是 string[]，String() 会打印成「高中,大学」。
      // 导出目录/打印清单与列表用同一套顿号口径，避免同一份数据两种写法。
      if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean).join('、')
      return String(v ?? '')
    }
  }
}
const handleBatchCatalog = async () => {
  const rows = selectedRows.value
  if (!rows.length) return
  catalogBusy.value = true
  try {
    const cols: CatalogColumn[] = [
      ...visibleColDefs.value.map((c: any) => ({ key: c.key, label: c.label, value: (r: any) => catalogValueOf(r, c.key) })),
    ]
    // 第 102 轮：标题必须准确反映「这份清单是哪一屏导出的」——
    // 旧实现恒为「发票目录」，用户在同一天导出多张卡片的清单后无法区分文件。
    const cardLabel = cardOfCards(invoiceCards.value, activeCard.value)?.label || '发票'
    const subLabel = subTabOptions.value.length ? activeSubTab.value : ''
    const title = subLabel ? `发票 - ${cardLabel} · ${subLabel}` : `发票 - ${cardLabel}`
    const bytes = await generateCatalogPdf({ title, columns: cols, rows })
    printMode.value = 'catalog'
    printCount.value = rows.length
    revokePrintUrl()
    printUrl.value = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }))
    printVisible.value = true
    // 第 115.6 轮：预览弹窗打开成功后立即清选并隐藏浮动栏。
    // 弹窗是独立层，清选不影响它继续展示；若等关闭才清，用户中途去做别的事时
    // 浮动栏会长时间遮挡列表（真机反馈的主要观感问题）。
    clearSelectionSafe()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '目录生成失败')
  } finally {
    catalogBusy.value = false
  }
}
const downloadCatalogPdf = () => {
  if (!printUrl.value) return
  const a = document.createElement('a')
  a.href = printUrl.value
  a.download = `发票目录-${Date.now()}.pdf`
  a.click()
}

/**
 * 第 102 轮：导出 Excel（当前勾选行 + 当前可见列）。
 *
 * 与「打印列表」同源：列取 `visibleColDefs`、值取 `catalogValueOf`，
 * 保证「屏幕上看到的列」= 「PDF 里的列」= 「Excel 里的列」。
 * 没有勾选时导出当前筛选后的全部行（与打印一致）。
 */
const excelBusy = ref(false)
const handleBatchExportExcel = async () => {
  // 第 115.6 轮：严格只导出**当前勾选**的记录。
  // 旧实现是 `selectedRows.length ? selectedRows : filteredRows`——未选中时会静默导出
  // 全表，与浮动栏「批量动作」的语义完全不符（用户以为在导出勾选的那几条，
  // 实际拿到整张表）。现在未选中直接提示并返回，绝不回退全量。
  const targets = selectedRows.value
  if (!targets.length) {
    MessagePlugin.warning('请先勾选要导出的记录')
    return
  }
  excelBusy.value = true
  try {
    const cols = visibleColDefs.value as any[]
    const header = cols.map((c: any) => String(c.label || c.key))
    // 全部按字符串写入：金额/税率已被列表格式化（9%、123.45），
    // 再按数字写入会被 Excel 重新格式化，与屏幕显示不一致。
    const body = targets.map((r: any) => cols.map((c: any) => String(catalogValueOf(r, c.key) ?? '')))
    const sheet = XLSX.utils.aoa_to_sheet([header, ...body])
    // 列宽按表头长度给一个可用下限，避免打开就是「##」一片
    sheet['!cols'] = header.map((h: string, i: number) => ({
      wch: Math.min(60, Math.max(10, h.length * 2, ...body.slice(0, 200).map((row: string[]) => String(row[i] || '').length + 2))),
    }))
    const book = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(book, sheet, '发票')
    const cardLabel = cardOfCards(invoiceCards.value, activeCard.value)?.label || '发票'
    const subLabel = subTabOptions.value.length ? activeSubTab.value : ''
    const name = [cardLabel, subLabel, new Date().toISOString().slice(0, 10)].filter(Boolean).join('-')
    XLSX.writeFile(book, `${name}.xlsx`)
    MessagePlugin.success(`已导出 ${targets.length} 条记录`)
    // 第 115.6 轮：执行后自动清选并隐藏浮动栏（统一交互收尾铁律）
    clearSelectionSafe()
  } catch (e: any) {
    MessagePlugin.error(e?.message || '导出失败')
  } finally {
    excelBusy.value = false
  }
}

// 删除记录：有页码的行按页删除该发票（同文件其它发票保留）；无页码（历史数据）删整份文件
// 批量删除二选一：选中记录若来自多页文件集合，先让用户选择「仅删选中发票」或「整份删除该文件」；
// 仅删选中：按页删除（无页码的行等价整份删除该文件）；整份删除：对选中行涉及的文件整体软删并从上传历史移除。
// 删除编排走中台 useBusinessListSync：乐观移除 + 延迟对账 + 级联顺序（先大页码）
// 全部由它负责，本页只注入发票自己的删除接口与文案。
const listSync = useBusinessListSync(invoiceRows, {
  reload: (silent) => loadFiles(!!silent),
  reloadStats: () => loadInvoiceOverview(),
  deletePage: (kid, page) => deleteInvoicePage(kbId.value, kid, page),
  deleteFiles: (ids) => batchDeleteKnowledge(kbId.value, ids),
  onError: (e, ctx) => MessagePlugin.error(e?.message || (ctx.page ? `删除发票（${ctx.page}）失败` : '删除失败')),
})
const optimisticRemoveInvoiceRows = (fileIds: Set<string>, pageKeys: Set<string>) =>
  listSync.removeRows(fileIds, pageKeys)
const schedulePostDeleteRefresh = () => listSync.schedulePostDeleteRefresh()
const doPageDelete = (rows: InvoiceRow[]) => listSync.deletePages(rows)
const doFileDelete = (rows: InvoiceRow[]) => listSync.deleteFiles(rows)
const finishDelete = async () => {
  MessagePlugin.success('删除成功')
  selectedRowKeys.value = []
  // 异步删除：不立即 loadFiles（会把乐观移除的行又拉回来），交由延迟对账权威纠正
  schedulePostDeleteRefresh()
}
// 删除确认：气泡内二选一（多页文件「删除此页/删除文件」，否则普通确认），杜绝二次弹窗
const delPopVisible = ref(false)
const closeDelPop = () => { delPopVisible.value = false }
// 选中记录涉及的多页文件数量（同一上传文件含多张发票）
const delMultiCount = computed(() => {
  const set = new Set<string>()
  for (const r of selectedRows.value) {
    if (!r.knowledgeId) continue
    const count = fileInvoiceCounts.value.get(r.knowledgeId) || 0
    if (count > 1) set.add(r.knowledgeId)
  }
  return set.size
})
/**
 * 第 117-B12.1 轮：本次删除会让「源文件删后无剩余发票」的文件数（情况 B）。
 *
 * 判定：该文件的发票总数（行上 linkedCount = 后端 invoice_count，即该源文件
 * invoices[] 张数；缺省回退当前列表统计）<= 本次选中该文件的行数 → 删除后归零，
 * 后端会级联删除源文件。删除确认文案必须明确提醒用户。
 */
const delCascadeFileCount = computed(() => {
  const total = new Map<string, number>()
  const selected = new Map<string, number>()
  for (const r of selectedRows.value) {
    if (!r.knowledgeId) continue
    selected.set(r.knowledgeId, (selected.get(r.knowledgeId) || 0) + 1)
    if (!total.has(r.knowledgeId)) {
      const n = Number((r as any).linkedCount) || 0
      total.set(r.knowledgeId, n > 0 ? n : (fileInvoiceCounts.value.get(r.knowledgeId) || 1))
    }
  }
  let n = 0
  for (const [kid, sel] of selected) {
    if ((total.get(kid) || 0) <= sel) n += 1
  }
  return n
})
const confirmPageDelete = async () => {
  closeDelPop()
  try { await doPageDelete(selectedRows.value); await finishDelete() } catch (e: any) { MessagePlugin.error(e?.message || '删除失败') }
}
const confirmFileDelete = async () => {
  closeDelPop()
  try { await doFileDelete(selectedRows.value); await finishDelete() } catch (e: any) { MessagePlugin.error(e?.message || '删除失败') }
}

// 多选清除：先调用 t-table 实例 clearSelected（内部清空并 emit select-change 同步外部），
// 再兜底清空 selectedRowKeys，杜绝 TDesign 受控反向写回旧 key 导致浮条不消失
// 清除选择（中台浮条的「清除」按钮走这里）。
//
// 必须同时关闭删除确认弹窗：浮条在选中时一直在，用户可能先点开「删除」的
// 三选一气泡、再点「清除」—— 只清 selectedRowKeys 会让气泡留在屏幕上，
// 而它指向的记录已经不选中了（点「删除此页」会删掉 0 条）。
const clearSelectionSafe = () => {
  // 第 115.6 轮：清选必须做到「数据源 + DOM 视觉态」双清。
  //
  // 根因（真机实测，`vueSel: 1 → 0` 但 `tbodyChecked` 恒为 1）：
  // 该表是虚拟滚动（>100 行仅渲染视口内 DOM）。TDesign 的 `clearSelected()`
  // 只遍历**当前已渲染**的行改 checkbox，且在数据源已变的情况下不会重算，
  // 于是视口内恒残留一个 `t-checkbox__former` 仍是 checked（纯视觉假象）。
  //
  // 唯一可靠解法：清数据源 + 递增 `tableRenderKey` 强制表格整体重建，
  // 新表格按空数据渲染，DOM 与数据源必然一致。代价是一次表格重挂载
  // （列表已是数据驱动，无副作用；用户此刻刚做完动作，不感知闪烁）。
  selectedRowKeys.value = []
  delPopVisible.value = false
  tableRenderKey.value++
}
/** 表格重建键：仅在「强制清空勾选视觉态」时递增（见 clearSelectionSafe）。 */
const tableRenderKey = ref(0)

/**
 * 只刷新「分类字典」——详情抽屉「发票类型」下拉、胶囊、左侧方块标签的唯一数据源。
 *
 * 第 115 轮：把它从 reloadColumns 里**解耦出来**。旧实现只有 reloadColumns(true)
 * 一条路径，而它在最前面会 `await loadInvoiceCards(force)`：新建卡片/分组时卡片集合
 * 正在变化，这一步一旦抛错或提前 return，后面重拉 cats 的代码根本走不到 ——
 * 于是出现「左侧方块标签已经显示新分类（走的是另一条卡片链），详情抽屉的下拉还是旧 9 项」。
 * 分类字典的刷新绝不能依赖列重建是否成功。
 */
const refreshInvoiceCats = async () => {
  try {
    const res: any = await listFleetCategories({ scope: 'invoice' })
    const list: any[] = Array.isArray(res?.data) ? res.data : []
    if (list.length) invoiceCats.value = list
    return list
  } catch {
    return [] // 失败保留旧值，下一轮事件/轮询会补
  }
}

// 六同步：字段/分类配置变更后重建动态列与概览统计（类型卡/下拉由 invoiceCats computed 自动派生）
const onCategoriesChanged = () => {
  // 先无条件刷分类字典（下拉的唯一来源），再做列重建 —— 后者可能中途失败
  void refreshInvoiceCats()
  reloadColumns(true)
  loadInvoiceOverview()
}

// ---- 第 115 轮任务 6：批量转移归属分类 ----
const transferDialogRef = ref<any>(null)

/** 打开转移弹窗：所选行即待转移对象，来源分类取当前胶囊。 */
const openTransferDialog = () => {
  if (!selectedRows.value.length) return
  transferDialogRef.value?.open?.()
}

/**
 * 转移完成后的强制刷新。
 *
 * 顺序有讲究：**先刷分类字典、再刷列表**。
 * 若只刷列表，详情抽屉的「发票类型」下拉仍会是旧集合（它读 invoiceCats）；
 * 而列表的 reloadColumns(true) 内部虽也兜底刷新字典，但它前面会 await 卡片链，
 * 卡片链一旦抛错就永远走不到字典刷新（第 115 轮已解耦，此处仍显式前置一次，
 * 双保险）。转移会改归属分类，因此概览统计必须一并重算。
 */
const onTransferDone = async () => {
  await refreshInvoiceCats()
  await loadFiles(true)
  loadInvoiceOverview()
  selectedRowKeys.value = []
}

// ---- 表头右侧滚动条轨道遮罩（Q5）：宽度=真实滚动条宽度、高度=表头实测高度，
// 背景与表头 th 同令牌（container）→ 主题切换同步变色，无色差残留 ----

// ---- 生命周期 ----
/**
 * 路由带来的分类名（`?type=电费发票`）。
 *
 * 第 98 轮卡片改为异步加载：onMounted 时卡片集合还没到，无法立刻反查卡片。
 * 这里先记住目标分类，等 reloadInvoiceCards 完成后在 reloadColumns 里落地。
 */
let routeQueryCategory = ''

onMounted(() => {
  installListFootHoistAll()
  // 路由 query 回填：type / failed 直达状态。
  // type 可能是子分类（电费发票）也可能是卡片名（通行费发票），统一反查卡片。
  if (typeof route.query.type === 'string' && route.query.type) {
    routeQueryCategory = route.query.type
    filterInvoiceType.value = routeQueryCategory
  }
  // 第 97 轮：默认「当月开票日期」（清空后看全部历史）
  dateRange.value = defaultRollingMonthRange()
  if (route.query.failed === '1') activeCard.value = HISTORY_CARD_KEY
  loadKb()
  // 第 107 轮补漏：卡片列表必须**显式**加载。
  //
  // 真机取证：`onMounted` 此前只调 `loadKb()` + `reloadColumns()`，两者都不碰
  // `fleet/invoice-cards`；而 `overviewCards` 完全由 store 派生 —— 于是真实卡片
  // （含用户自建卡）永远不会出现在顶部，页面长期停在 store 初值上。
  // 现在改成「先渲染缓存/兜底结构（标题立即可见）→ 立刻拉真实数据覆盖」。
  // 放在 `reloadColumns()` 之前：路由 `?type=` 的反查依赖卡片集合。
  void reloadInvoiceCards()
  reloadColumns()
  measureTableHeaderFix()
  // 六同步：设置页字段/分类保存后全局事件 -> 重建动态列/类型卡/下拉
  window.addEventListener('fleet-categories-changed', onCategoriesChanged)
})
onBeforeUnmount(() => {
  clearAddCardTimer()
  stopPolling()
  listSync.destroy()
  revokePrintUrl()
  window.removeEventListener('fleet-categories-changed', onCategoriesChanged)
})

// 打印弹窗关闭时释放 Blob URL
watch(printVisible, (v) => {
  if (!v) revokePrintUrl()
})

// 列表空态/加载态禁止横向滚动条（第 37 轮）：loading 或 0 行时挂 is-table-flat，
// 样式在 styles/business-list-shared.css 统一收口。
const { isTableFlat } = useTableFlatState({ loading: listLoading, rows: filteredRows })
const listViewClass = computed(() => flatClassOf(isTableFlat.value))
</script>

<style scoped lang="less">
.invoice-management-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  padding: 24px 32px;
  overflow: hidden;
}

.header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 16px;

  .header-title {
    h2 { font-size: 20px; font-weight: 600; color: var(--td-text-color-primary); margin: 0 0 6px 0; }
    .header-subtitle { font-size: 14px; color: var(--td-text-color-secondary); margin: 0; }
  }
}

.loading-area, .empty-area {
  flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 16px; min-height: 300px;
}
/* 只有转圈时不需要 gap，避免视觉上被顶偏 */
.loading-area { gap: 0; }

.invoice-main { display: flex; flex-direction: column; gap: 12px; flex: 1; min-height: 0; }

/* 子标签栏：与人事管理 .hr-subview-bar 同款（TDesign radio-button outline 方块） */
/*
  穿透返回带（第 117-B6 轮）。

  刻意做得极轻：一行 24px、无底色、无边框，只有一个文字按钮 + 一句灰字说明。
  理由：它是「来源提示」而不是「本页主操作」—— 主操作仍是工具栏右侧的
  「上传发票」（唯一实心绿）。如果给它加底色或边框，视觉重量会超过工具栏，
  读者会误以为这是本页的主要动作。
*/
.invoice-back-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
  margin-bottom: 8px;
}
.invoice-back-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 6px;
  font-size: 12px;
  line-height: 1;
  color: var(--td-text-color-secondary);
  background: none;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, background-color 0.15s;
  &:hover {
    color: var(--td-brand-color);
    background: var(--td-bg-color-secondarycontainer);
  }
}
/* 箭头用 1px 描边旋转 45°（与视角栏的返回箭头同一画法，保持两处一致） */
.invoice-back-arrow {
  width: 6px;
  height: 6px;
  border-left: 1px solid currentColor;
  border-bottom: 1px solid currentColor;
  transform: rotate(45deg);
}
.invoice-back-hint {
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}

.invoice-subview-bar {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 2px 0;
  flex: 0 0 auto;
  margin-bottom: 14px;
}

/* ---- 概览紧凑卡（由中台组件 DashboardKpiGroup 渲染，样式内置组件） ---- */
.overview-group {
  margin-bottom: var(--td-comp-margin-m);
}
/* ---- 第 102 轮：添加卡片（历史记录右侧 36px 触发条，轻移/点击原地展开 220×96） ---- */
/* 折叠态 36×96：宽度只够一个 +，因此不放 40px 图标框（会溢出被裁）。
   展开态与 .dash-kpi-card 完全同构：220×96 / padding 18px 20px / 图标框 40px(radius 10)
   / 标题 14px·500 —— 视觉上就是「同一排里的另一张卡」。 */
.card-add-slot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  width: 36px;
  min-width: 36px;
  height: 96px;
  box-sizing: border-box;
  padding: 0;
  overflow: hidden;
  border: 1px dashed var(--td-component-border);
  border-radius: var(--td-radius-large);
  background: transparent;
  color: var(--td-text-color-secondary);
  cursor: pointer;
  /* 只过渡尺寸与配色：不碰 transform / box-shadow，避免与相邻卡片的 hover 上浮打架 */
  transition: width 0.18s ease, min-width 0.18s ease, padding 0.18s ease,
    border-color 0.18s ease, background-color 0.18s ease;
}
.card-add-slot:hover {
  border-color: var(--td-brand-color);
  color: var(--td-brand-color);
}
.card-add-slot.is-expanded {
  width: 220px;
  min-width: 220px;
  padding: 18px 20px;
  justify-content: flex-start;
  border-style: solid;
  border-color: var(--td-component-stroke);
  background: var(--wk-kpi-bg);
  color: var(--td-text-color-primary);
}
.card-add-slot.is-expanded:hover {
  border-color: var(--td-brand-color);
  background: var(--wk-kpi-hover-bg);
}
/* 展开态的 + 图标底座：与业务卡 __icon 同尺寸同圆角同底色 */
.card-add-icon {
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--wk-kpi-icon-bg);
  color: var(--td-brand-color);
}
.card-add-label {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-add-plus { color: var(--td-text-color-secondary); }
.card-add-slot.is-expanded .card-add-plus { color: var(--td-brand-color); }
.card-add-input { width: 100%; }
/* 尊重系统的减少动效偏好：尺寸过渡是纯视觉反馈，可安全关闭 */
@media (prefers-reduced-motion: reduce) {
  .card-add-slot { transition: none; }
}

/* 悬浮操作组：右上角两个小图标。
   第 104 轮：显隐**完全由 v-if 控制**（悬停满 3 秒 / 删除气泡打开中），
   这里不再写 `opacity: 0` + `:hover` —— 那套写法会让「元素在但看不见」，
   与 JS 的悬停判定叠加后表现为「等 3 秒也不出现」。
   只保留一段轻量淡入，尊重减少动效偏好。 */
.card-hover-ops {
  position: absolute;
  top: 5px;
  right: 5px;
  display: flex;
  align-items: center;
  gap: 2px;
  z-index: 3;
  animation: card-ops-in 0.16s ease both;
}
@keyframes card-ops-in {
  from { opacity: 0; transform: translateY(-2px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .card-hover-ops { animation: none; }
}
.card-op-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
  box-shadow: var(--td-shadow-1);
  cursor: pointer;
}
.card-op-btn:hover { color: var(--td-brand-color); }
.card-op-btn.is-danger:hover { color: var(--td-error-color); }

/* 第 109 轮：卡片删除确认弹窗正文。
   图标只做「这是破坏性操作」的一次提示，与文案同一行顶端对齐；
   不加背景块、不加描边，避免把一句短提示做成告警面板。 */
.card-delete-body {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 0 8px;
}
.card-delete-icon {
  flex: 0 0 auto;
  margin-top: 1px;
  color: var(--td-error-color);
}
.card-delete-text {
  flex: 1;
  min-width: 0;
  font-size: var(--td-font-size-body-medium, 14px);
  line-height: 22px;
  color: var(--td-text-color-primary);
}

/* 编辑态：整卡轻微高亮 + 晃动一次，提示「已进入可编辑」 */
.card-edit-mask {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  border-radius: var(--td-radius-large);
  background: var(--td-bg-color-container);
  box-shadow: inset 0 0 0 1.5px var(--td-brand-color);
  animation: card-wiggle 0.36s ease;
  z-index: 4;
}
.card-edit-input { width: 100%; }
@keyframes card-wiggle {
  0%, 100% { transform: rotate(0deg); }
  25% { transform: rotate(-0.6deg); }
  75% { transform: rotate(0.6deg); }
}


/* ---- 发票列表视图 ---- */
.invoice-list-view {
  display: flex; flex-direction: column; gap: 0;
  flex: 1; min-height: 0;
}
/* ---- 筛选工具栏 ---- */
/* 筛选控件样式随组件走：见 BusinessFilterBar.vue（.bfs-select / .bfs-date-range） */
/* 明细浮层样式随组件走：见 BusinessSubItemsPopover.vue（.biz-sub-popover） */


/* ---- 字段筛选弹层 ---- */
:global(.invoice-field-popup) {
  padding: 0 !important;
}
.field-popup-content {
  width: 240px;
  padding: 12px;
  box-sizing: border-box;
  .field-popup-head {
    display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;
    .field-popup-title { font-size: 13px; font-weight: 600; color: var(--td-text-color-primary); }
    .field-popup-actions { display: flex; gap: 0; }
  }
  .field-popup-list {
    display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow-y: auto;
    .field-popup-item { display: flex; align-items: center; }
  }
}

/* ---- 列表 ---- */
@keyframes doc-list-spin { to { transform: rotate(360deg); } }

/* 底部悬浮工具条 / 列内边距：统一走四模块共享样式文件（.biz-page 前缀） */

/* scrollbar-gutter:stable 保证滚动条占位宽度恒定，列与滚动条不错位 */
/* 表头右侧滚动条轨道遮罩：滚动条属于滚动容器 UI 层，绘制层级高于 sticky 表头，
   无法靠表头背景覆盖。在滚动容器父层(.doc-list-view)挂绝对定位色块，
   宽度=真实滚动条宽度(--invoice-sbw，JS 实测)、高度=表头实测高度(--invoice-thh)，
   盖住表头高内的轨道段 → 垂直滚动条仅在表体区域可见；
   底边框与 th 底边框同色同位 → 表头横线在滚动条区单线闭合（无缝隙、无双线）。
   背景与 th 同令牌(container)，深色主题下两者同步变化，不产生主题色差 */

.doc-list-header, .doc-list-row {
  display: grid;
  align-items: center;
  padding: 0 16px;
  min-width: 100%;
  box-sizing: border-box;
}

.doc-list-header {
  position: sticky;
  top: 0;
  z-index: 5;
  height: 40px;
  font-size: 12px;
  font-weight: 500;
  color: var(--td-text-color-secondary);
  background: var(--td-bg-color-secondarycontainer);
  border-bottom: 1px solid var(--td-component-stroke);
  .cell { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
}

.doc-list-body { display: flex; flex-direction: column; }

.doc-list-row {
  position: relative;
  min-height: 52px;
  font-size: 13px;
  color: var(--td-text-color-primary);
  border-bottom: 1px solid var(--td-component-stroke);
  cursor: pointer;
  transition: background-color 0.2s ease;
  &:last-child { border-bottom: 0; }
  &:hover:not(.selected) { background: var(--td-bg-color-secondarycontainer); }
  &.selected { background: var(--td-brand-color-1); }
}

.cell {
  display: flex;
  align-items: center;
  justify-content: center; /* 表头/内容居中 */
  min-width: 0;
  padding: 0 8px;
  text-align: center;
}

.cell-check {
  justify-content: center;
  position: sticky;
  left: 0;
  z-index: 2;
  background: transparent; /* 跟随行/容器背景，避免白色块 */
  padding: 0;
}

.cell-invoiceNo, .cell-buyerName, .cell-sellerName, .cell-remark, .cell-fileName {
  justify-content: flex-start;
  text-align: left;
}

.row-invoice-no {
  min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  font-size: 13px; font-weight: 600; color: var(--td-text-color-primary);
}
/* 票号缺失：用弱化的占位色，与「真票号」在视觉上明确区分开
   （第 104 轮：绝不能再拿文件名顶替，那会让缺口看起来像数据） */
.row-invoice-no.is-missing {
  color: var(--td-text-color-placeholder);
  font-weight: 400;
}
/* 文件级占位行徽章：源文件仍在库但未提取出票据，提示用户可重新提取/删除 */
.row-placeholder-badge {
  flex-shrink: 0; min-width: 0;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 页码徽标（P1 / P2）：**中性色**，与「提取成功」的绿色状态徽标解耦。
   之前借用 success 色，用户会把「第 2 页」误读成「第 2 页提取成功」；
   页码是定位信息，不是状态，必须用中性 token。 */
.row-page-badge {
  flex-shrink: 0; margin-left: 6px; height: 18px; padding: 0 6px; border-radius: 4px;
  background: var(--td-bg-color-container-hover);
  color: var(--td-text-color-secondary);
  border: 1px solid var(--td-component-stroke);
  font-size: 11px; font-weight: 600; line-height: 16px; box-sizing: border-box;
  white-space: nowrap;
}
.row-text { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.row-mono { font-variant-numeric: tabular-nums; font-size: 12px; color: var(--td-text-color-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.row-amount { font-size: 13px; color: var(--td-text-color-primary); font-weight: 500; }
.row-muted { color: var(--td-text-color-disabled); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 状态标签（.row-status-tag）与 .icon-spin 统一走四模块共享样式文件 */

.row-tag-chips {
  display: inline-flex; align-items: center; gap: 4px; flex-wrap: nowrap; cursor: pointer;
}
.row-tag-more {
  display: inline-flex; align-items: center; justify-content: center; height: 20px; min-width: 20px; padding: 0 4px;
  border-radius: 999px; border: 1px solid var(--td-component-stroke); color: var(--td-text-color-secondary); font-size: 10px;
}
.row-tag-add {
  font-size: 11px; color: var(--td-text-color-placeholder); border: 1px dashed var(--td-component-stroke);
  border-radius: 999px; padding: 0 6px; height: 20px; display: inline-flex; align-items: center; white-space: nowrap;
  &:hover { border-color: var(--td-brand-color); color: var(--td-brand-color); border-style: solid; }
}

.doc-load-more { display: flex; justify-content: center; padding: 12px 0; }
.doc-load-end {
  text-align: center; padding: 10px 0; font-size: 12px; color: var(--td-text-color-placeholder);
}

/* ---- 详情抽屉：竖向区块 + 可拖宽（复用知识库文档抽屉上下滚动样式） ---- */
.invoice-detail-drawer :deep(.t-drawer__body) {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 24px 24px;
}

.invoice-detail-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

// 详情抽屉底部取消/保存（置于源文件预览下方，无分割线）
.invoice-detail-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 4px 0 0;
  margin-top: 0;
}

// 标题页码标签：与列表行发票号码后的 P1/P2 标签一致（浅绿底深绿字）
.invoice-detail-drawer .setting-drawer__title { display: flex; align-items: center; }
.invoice-detail-drawer .setting-drawer__title .row-page-badge {
  display: inline-flex; align-items: center;
  font-size: inherit;
  height: 22px; line-height: 22px; padding: 0 10px; margin-left: 8px;
}

// 开票日期选择器与其它字段输入框对齐（同宽撑满 grid 单元格）
.invoice-detail-drawer .field-grid :deep(.t-date-picker) { width: 100%; }
.row-items { display: flex; flex-direction: column; gap: 2px; max-width: 100%; overflow: hidden; }
.row-items-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; gap: 4px; align-items: baseline; color: var(--td-text-color-primary); }
.row-items-name { max-width: 120px; overflow: hidden; text-overflow: ellipsis; }
.row-items-qty, .row-items-price { color: var(--td-text-color-secondary); font-family: var(--td-font-family-mono, monospace); }
.row-items-more { color: var(--td-text-color-disabled); font-size: var(--td-font-size-body-small); }
.detail-tags-readonly { display: flex; flex-wrap: wrap; gap: 4px; }
.detail-preview-collapse { margin-top: 0; }
.detail-readonly {
  display: inline-flex;
  align-items: center;
  height: 32px;
  color: var(--td-text-color-primary);
}

.detail-block { width: 100%; }
.detail-block-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--td-text-color-primary);
  margin-bottom: 12px;
  &::before { content: ''; width: 3px; height: 14px; background: var(--td-brand-color); border-radius: 2px; flex-shrink: 0; }
}
.detail-block-content { width: 100%; }



.detail-fields { padding-bottom: 0; }

.field-group { margin-bottom: 4px; }
.field-group-title {
  display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600;
  color: var(--td-text-color-primary); margin-bottom: 12px;
  &::before { content: ''; width: 3px; height: 14px; background: var(--td-brand-color); border-radius: 2px; flex-shrink: 0; }
}
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); column-gap: 20px; row-gap: 12px; }
.field-grid--full { grid-template-columns: 1fr; }
.field-grid__full { grid-column: 1 / -1; }
.field-grid :deep(.t-form__item) { margin-bottom: 0; }

.items-section { border-top: 1px solid var(--td-component-stroke); padding-top: 14px; margin-top: 4px;
  .items-header { display: flex; align-items: center; justify-content: flex-end; margin-bottom: 10px; }
}
// 明细行按分类 sub_fields 动态渲染（通行费/电费列不同），flex 布局 + 固定列宽类，
// 表头与数据行共用同一组列宽类保证强对齐；列数多时横向滚动而非挤压
.items-table { overflow-x: auto; }
.items-row { display: flex; gap: 8px; align-items: center; margin-bottom: 8px;
  &--head { font-size: 12px; color: var(--td-text-color-secondary); margin-bottom: 4px; }
}
.item-cell { min-width: 0; }
.item-cell--name { width: 140px; flex-shrink: 0; }
.item-cell--text { width: 100px; flex-shrink: 0; }
.item-cell--num { width: 90px; flex-shrink: 0; }
.item-cell--date { width: 118px; flex-shrink: 0; }
.item-op { width: 44px; flex-shrink: 0; display: flex; justify-content: center; }
.items-empty { font-size: 13px; color: var(--td-text-color-placeholder); padding: 12px 0; }
.detail-save-hint { display: flex; align-items: center; gap: 6px; margin-top: 16px; font-size: 12px; color: var(--td-text-color-placeholder); }

/* ---- 打印预览（合并单个 PDF，单 iframe 全高预览；白色背景、页脚固定） ---- */
.invoice-print-dialog :deep(.t-dialog) {
  display: flex;
  flex-direction: column;
  height: 82vh !important;
  max-height: 92vh !important;
  background: var(--td-bg-color-container);
}
.invoice-print-dialog :deep(.t-dialog__wrap) {
  align-items: center;
}
.invoice-print-dialog :deep(.t-dialog__header) { color: var(--td-text-color-primary); }
.invoice-print-dialog :deep(.t-dialog__body) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 8px 24px 0;
  background: var(--td-bg-color-container);
}
.invoice-print-dialog :deep(.t-dialog__footer) {
  padding: 12px 24px;
  background: var(--td-bg-color-container);
  border-top: 1px solid var(--td-component-stroke);
}
.print-preview-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  .print-preview-frame {
    width: 100%;
    flex: 1;
    min-height: 0;
    border: 1px solid var(--td-component-stroke);
    border-radius: 6px;
    background: var(--td-bg-color-container);
  }
  .print-preview-loading {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--td-text-color-placeholder);
    font-size: 14px;
  }
}
.print-preview-footer { display: flex; justify-content: center; gap: 8px; }
</style>

<style lang="less">
/* 打印预览弹窗：自定义实现（弃用 TDesign dialog），Teleport 到 body，全局样式 */
.invoice-print-mask {
  position: fixed;
  top: 0; left: 0; right: 0; bottom: 0;
  z-index: 3000;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
}
.invoice-print-dialog {
  width: min(900px, calc(100vw - 32px));
  max-width: calc(100vw - 32px);
  height: 82vh;
  max-height: 92vh;
  background: var(--td-bg-color-container);
  border-radius: 8px;
  box-shadow: 0 8px 40px rgba(0, 0, 0, 0.2);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.invoice-print-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px 12px 24px;
  border-bottom: 1px solid var(--td-component-stroke);
  flex-shrink: 0;
  background: var(--td-bg-color-container);
}
.invoice-print-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--td-text-color-primary);
}
.invoice-print-close {
  flex-shrink: 0;
}
.invoice-print-body {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: var(--td-bg-color-container);
}
.invoice-print-body .print-preview-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.invoice-print-body .print-preview-loading {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--td-text-color-placeholder);
  font-size: 14px;
}
.invoice-print-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 24px;
  flex-shrink: 0;
  background: var(--td-bg-color-container);
  border-top: 1px solid var(--td-component-stroke);
}


.del-pop-body {
  min-width: 200px;
  .del-pop-title { font-size: 13px; color: var(--td-text-color-primary); line-height: 1.5; margin-bottom: 12px; }
  .del-pop-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; }
}
</style>
