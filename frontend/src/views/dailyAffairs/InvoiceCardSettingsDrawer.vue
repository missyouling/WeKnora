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
    :storage-key="storageKey" :pref-key="storageKey"
    :show-extract-rule="true" :content-ref="contentRef" @saved="noop">
    <template #content>
      <div class="ics" data-invoice-card-settings :data-ics-card="cardLabel">
        <!-- 第 100 轮：抽屉顶部改「上下两层」——
             第 101 轮上下对调：第一层胶囊分组栏（单行 + 滚轮横滚），
             第二层模式控制栏（提取规则 / 高级模式两开关，右对齐）。
             旧实现把两者塞进同一行 nowrap + overflow-x:hidden 滚动条，
             真机 6 个胶囊就开始被裁切，10 个必然横向溢出。 -->
        <div class="ics-groupbar demo-groups" data-ics-groupbar>
          <div ref="groupsEl" class="ics-groups" data-ics-groups @wheel="onGroupsWheel"
            @pointermove="capsuleDrag.onPointerMove" @pointerup="capsuleDrag.onPointerUp"
            @pointercancel="capsuleDrag.onPointerCancel">
            <template v-for="g in groups" :key="g.id">
              <!-- 第 107 轮：改名输入框的退出路径必须三条全通。
                   真机根因：TDesign `t-input` 的 `formatAndEmitBlur` 在「清空图标」
                   分支里会重新 `focus()` 并**跳过** `onBlur` 回调，于是 `@blur`
                   在部分失焦路径下根本不触发 —— 实测改名后点面板空白处，
                   既不提交也没有退出编辑态，输入框就一直留成白色方框。
                   对策：在外层 `<span>` 上再加一条原生 `focusout`（**会冒泡**，
                   不受组件内部实现影响），与 `@blur` 形成双保险；
                   `confirmRename` 用 `renamingId` 做幂等守卫，重复调用只生效一次。 -->
              <span v-if="renamingId === g.id" class="ics-rename-wrap"
                @focusout="confirmRename(g)">
                <t-input v-model="renameValue" size="small" class="ics-rename-input"
                  :data-ics-rename-input="g.name"
                  @enter="confirmRename(g)" @blur="confirmRename(g)"
                  @keydown.esc="cancelRename(g)" />
              </span>
              <!-- 第 115 轮任务 5：长按 300ms 激活拖拽排序。
                   `data-key` 供 composable 定位元素；拖拽态下加 `.is-dragging`
                   （浅绿描边 + grabbing），并在目标位置渲染插入指示线。
                   单击/双击/滚轮三套既有手势由 composable 的时间+位移双闸门隔离。 -->
              <button v-else type="button" class="sfcf-group-tab"
                :class="{
                  active: g.name === activeGroup,
                  'is-dragging': capsuleDrag.isDragging.value && capsuleDrag.draggingKey.value === g.name,
                  'is-drop-target': capsuleDrag.isDragging.value && capsuleDrag.dropIndex.value === groups.indexOf(g),
                }" :data-ics-group="g.name" :data-key="g.name"
                :title="`${g.name} · 双击重命名 · 长按拖拽排序`"
                @pointerdown="(e: PointerEvent) => capsuleDrag.onPointerDown(e, g.name)"
                @click="pickGroup(g.name)" @dblclick.stop="startRename(g)">
                {{ g.name }}
                <span class="sfcf-group-count">{{ g.fieldCount }}</span>
                <!-- 第 106 轮：删除确认气泡必须**锚在这个 × 上**。
                     旧实现用一个游离的 <span class="ics-confirm-anchor" />（宽高 0、
                     挂在组件根部）当触发器，Popper 只能锚到文档流末尾 ——
                     真机表现为气泡瞬间闪现在**页面左下角**然后消失。
                     现在把 CompactConfirm 直接包住 ×，锚点 = 被点击的按钮本身。
                     受控 visible 按分组名精确匹配，多个 × 不会同开。 -->
                <CompactConfirm v-if="canDeleteGroup(g)" manual
                  :visible="deleteGroupName === g.name" placement="top"
                  :content="`确定删除分组「${g.name}」？该分组下的字段配置将一并清除。`"
                  @confirm="doDeleteGroup(g)" @cancel="deleteGroupName = ''"
                  @update:visible="(v: boolean) => { if (!v) deleteGroupName = '' }">
                  <span class="ics-group-del" title="删除分组" data-ics-group-del
                    @click.stop="askDeleteGroup(g)">
                    <t-icon name="close" size="11px" />
                  </span>
                </CompactConfirm>
              </button>
            </template>
            <!-- 新增胶囊分组：末尾轻量 +（第 117-B12.3 轮：输入框移到胶囊栏下方的
                 独立整行，不再塞进横向滚动的胶囊行 —— 旧实现 `+` 在最右端时输入框
                 被右边界裁切，1280 视口下几乎看不到在输入什么。） -->
            <button type="button" class="sfcf-group-tab ics-group-add" data-ics-add-group
              title="新增分组" @click="startAddGroup">
              <t-icon name="add" size="13px" />
            </button>
          </div>
        </div>

        <!-- 第 117-B12.3 轮：新增分类输入行（整行宽度，含确认/取消按钮，零裁切）。 -->
        <div v-if="addingGroup" class="ics-addrow" data-ics-add-group-row>
          <t-input ref="newGroupInput" v-model="newGroupName" size="small" class="ics-addrow-input"
            data-ics-new-group placeholder="请输入新分类名称" @enter="confirmAddGroup"
            @keydown.esc="cancelAddGroup" />
          <t-button size="small" variant="outline" class="ics-addrow-cancel" data-ics-new-group-cancel
            @click="cancelAddGroup">取消</t-button>
          <t-button size="small" theme="primary" class="ics-addrow-ok" data-ics-new-group-ok
            @click="confirmAddGroup">确认</t-button>
        </div>

        <!-- 第 101 轮：两层上下对调 —— 胶囊分组栏在上（单行可滚轮横滚），
             提取规则/高级模式开关栏在下（精简紧凑）。理由：胶囊是「选择在哪一类
             上工作」的主语义，应最靠近标题；开关是模式修饰，放次行更符合阅读顺序。 -->
        <!-- 第 109 轮：历史记录 9 个字段全是系统自动生成的源文件元数据，
             不参与正则/LLM 内容提取 —— 开关留在界面上只会误导用户
             「这里能配提取口径」。字段定义、列宽预览、表头、排序等能力全部保留。 -->
        <div v-if="!historyScope" class="ics-modebar" data-ics-modebar>
          <!-- 第 117-B12.3 轮：每分类「所属期取上月」开关（按当前胶囊分类独立配置）。
               关闭 = 默认取开票当月；开启 = 默认取开票上月；保存后自动重算该分类
               未手动锁定的记录的所属期（已锁定的用户值原样保留）。 -->
          <t-tooltip
            content="关闭：默认取开票当月；开启：默认取开票上月，保存后自动应用到本分类未手动锁定的记录"
            placement="top" :show-arrow="false">
            <span class="ics-ap-switch" data-ics-ap-prev-wrap>
              <span class="ics-switch-label">所属期取上月</span>
              <t-switch :model-value="!!apPrev[activeGroup]" size="small" data-ics-ap-prev-toggle
                @update:model-value="(v: any) => onApPrevChange(activeGroup, !!v)" />
            </span>
          </t-tooltip>
          <span class="ics-switch-label">提取规则</span>
          <t-switch v-model="extractMode" size="small" data-ics-extract-toggle />
          <span class="ics-switch-label ics-switch-label--gap">高级模式</span>
          <t-switch v-model="advancedMode" size="small" data-ics-advanced-toggle />
        </div>

        <!-- 字段列表：生产组件，无「必填」列 -->
        <StandardFieldConfigList v-if="!advancedMode" :fields="fieldRows" :groups="[]"
          :show-extract-rule="extractMode" :rules="draftRules" :data-type-options="dataTypeOptions"
          :dragging-key="dragName" :del-name="delName"
          :expandable-keys="expandableKeys" :expanded-keys="expandedItemsKeys"
          @label-change="onLabelChange" @type-change="onTypeChange" @width-change="onWidthChange"
          @default-change="onDefaultChange" @enabled-change="onEnabledChange"
          @rule-change="onRuleChange" @menu="onFieldMenu" @remove="onFieldRemove"
          @toggle-expand="onToggleItems"
          @del-visible="delName = $event"
          @drag-start="dragName = $event?.name || ''" @drag-end="dragName = ''" @drop="onFieldDrop">
          <template #name="{ row }">
            <div v-if="row.fd?.source" class="ics-ref-row" :data-ics-ref-row="row.name">
              <span class="ics-ref-badge">{{ row.fd.source.category }}</span>
              <t-input :model-value="row.label" size="small" placeholder="显示名称"
                @update:model-value="(v: string) => onLabelChange(row, v)" />
            </div>
            <t-input v-else :ref="(el: any) => setFieldInput(String(row.name || ''), el)" :model-value="row.label"
              size="small" placeholder="字段名"
              :disabled="row.locked" @update:model-value="(v: string) => onLabelChange(row, v)" />
          </template>

          <!-- 第 103 轮：明细子字段编辑区（展开「项目明细」后出现）。
               落库仍走本抽屉底部唯一「保存」→ toSubsPayload 会带上 sub_fields，
               因此发票详情抽屉的明细子表、后端 {{fields_schema}} 的明细定义
               与这里编辑的是**同一份**配置。 -->
          <template #row-extras="{ row }">
            <div v-if="row.itemsToggle && expandedItems[subHost(row)]" class="ics-sub"
              data-ics-sub-panel :data-ics-sub-list="subHost(row)">
              <div class="ics-sub-head" data-ics-sub-head>
                <span class="ics-sub-title">明细子字段</span>
                <span class="ics-sub-count">{{ subFieldsOf(subHost(row)).length }}</span>
                <t-button size="small" variant="text" class="ics-sub-add" data-ics-sub-add
                  @click="addSubField(subHost(row))">
                  <template #icon><t-icon name="add" size="14px" /></template>
                  新增子字段
                </t-button>
              </div>

              <div v-if="subFieldsOf(subHost(row)).length" class="ics-sub-list">
                <div v-for="(sf, i) in subFieldsOf(subHost(row))" :key="sf.key"
                  class="ics-sub-row" :class="{ 'is-dragging': subDragIndex === i }"
                  data-ics-sub-row :data-ics-sub-key="sf.key"
                  draggable="true"
                  @dragstart="subDragIndex = i"
                  @dragover.prevent
                  @drop.prevent="dropSubField(subHost(row), i)"
                  @dragend="subDragIndex = null">
                  <span class="ics-sub-drag" title="拖动调整顺序"><t-icon name="move" size="13px" /></span>
                  <t-input :model-value="sf.label" size="small" class="ics-sub-label"
                    :data-ics-sub-label="sf.key" placeholder="子字段名称"
                    @update:model-value="(v: string) => updateSubField(subHost(row), sf.key, { label: v })" />
                  <t-select :model-value="sf.dataType" size="small" class="ics-sub-type"
                    :data-ics-sub-type="sf.key" :options="subTypeOptions"
                    @update:model-value="(v: any) => updateSubField(subHost(row), sf.key, { dataType: String(v || 'text') })" />
                  <t-tooltip content="关闭后该子列不参与列表/详情/提取" placement="top">
                    <span class="ics-sub-swcell">
                      <t-switch :model-value="sf.enabled !== false" size="small"
                        :data-ics-sub-switch="sf.key"
                        @update:model-value="(v: any) => updateSubField(subHost(row), sf.key, { enabled: !!v })" />
                    </span>
                  </t-tooltip>
                  <CompactConfirm manual :visible="subDelKey === sf.key" placement="left"
                    :content="`确定删除子字段「${sf.label || sf.key}」？该列将不再出现在明细表与提取骨架中。`"
                    @confirm="removeSubField(subHost(row), sf.key)"
                    @cancel="subDelKey = ''"
                    @update:visible="(v: boolean) => { if (!v) subDelKey = '' }">
                    <t-button variant="text" size="small" shape="square" class="ics-sub-del"
                      :data-ics-sub-del="sf.key" title="删除子字段" @click.stop="subDelKey = sf.key">
                      <template #icon><t-icon name="delete" size="14px" /></template>
                    </t-button>
                  </CompactConfirm>
                </div>
              </div>
              <div v-else class="ics-sub-empty">暂无子字段，点右上角「新增子字段」添加</div>
            </div>

            <!-- 第 108 轮：枚举选项配置区。与「明细子字段」同一套视觉与坐标系：
                 白卡片 + 8px 圆角 + hairline 描边，顶栏「标题 + 计数 + 操作」，
                 行内 7 列 grid 与主字段行完全对齐（列模板与负边距补偿都复用）。
                 顶栏右侧两个控件各司其职：单选/多选是**字段级**语义，
                 新增选项是**选项列表**操作，放在同一行是为了让「配一组枚举」
                 这件事在一屏内完成，不再多一层弹窗。 -->
            <div v-if="row.dataType === 'enum' && expandedItems[subHost(row)]" class="ics-enum"
              data-ics-enum-panel :data-ics-enum-list="subHost(row)">
              <div class="ics-enum-head" data-ics-enum-head>
                <span class="ics-enum-title">枚举选项</span>
                <span class="ics-enum-count">{{ enumOptionsOf(subHost(row)).length }}</span>
                <span class="ics-enum-mode" data-ics-enum-multiple>
                  <t-radio-group :value="enumMultipleOf(subHost(row)) ? 'multi' : 'single'" size="small"
                    variant="default"
                    @change="(v: any) => setEnumMultiple(subHost(row), v === 'multi')">
                    <t-radio-button value="single">单选</t-radio-button>
                    <t-radio-button value="multi">多选</t-radio-button>
                  </t-radio-group>
                </span>
                <t-button size="small" variant="text" class="ics-enum-add" data-ics-enum-add
                  @click="addEnumOption(subHost(row))">
                  <template #icon><t-icon name="add" size="14px" /></template>
                  新增选项
                </t-button>
              </div>

              <div v-if="enumOptionsOf(subHost(row)).length" class="ics-enum-list">
                <div v-for="(op, i) in enumOptionsOf(subHost(row))" :key="i"
                  class="ics-enum-row" :class="{ 'is-dragging': enumDragIndex === i }"
                  data-ics-enum-row draggable="true"
                  @dragstart="enumDragIndex = i"
                  @dragover.prevent
                  @drop.prevent="moveEnumOption(subHost(row), i)"
                  @dragend="enumDragIndex = null">
                  <span class="ics-enum-drag" title="拖动调整顺序"><t-icon name="move" size="13px" /></span>
                  <t-input :model-value="op.label" size="small" class="ics-enum-label"
                    placeholder="选项文案"
                    @update:model-value="(v: string) => updateEnumOption(subHost(row), i, { label: v })" />
                  <t-tooltip content="关闭后该选项不出现在下拉与提取范围" placement="top">
                    <span class="ics-enum-swcell">
                      <t-switch :model-value="op.enabled !== false" size="small"
                        @update:model-value="(v: any) => updateEnumOption(subHost(row), i, { enabled: !!v })" />
                    </span>
                  </t-tooltip>
                  <CompactConfirm manual :visible="enumDelIndex === i" placement="left"
                    :content="`确定删除选项「${op.label || '未命名'}」？`"
                    @confirm="removeEnumOption(subHost(row), i)"
                    @cancel="enumDelIndex = null"
                    @update:visible="(v: boolean) => { if (!v) enumDelIndex = null }">
                    <t-button variant="text" size="small" shape="square" class="ics-enum-del"
                      data-ics-enum-del title="删除选项" @click.stop="enumDelIndex = i">
                      <template #icon><t-icon name="delete" size="14px" /></template>
                    </t-button>
                  </CompactConfirm>
                </div>
              </div>
              <div v-else class="ics-enum-empty" data-ics-enum-empty>暂无枚举选项，点右上角「新增选项」添加</div>
            </div>
          </template>

          <!-- 第 104 轮：「+ 新增字段」入口。
               解决 0 字段死锁 —— 新建卡片/新分组初始没有字段时，旧实现只能靠
               行内 `⋮ → 复制` 造新字段，而「没有行」时根本无处可点，用户被卡死。
               克制的轻量文本触发位（无描边大按钮、无底部输入栏），点一下在列表
               末尾插入一行可编辑新字段并自动聚焦。 -->
          <template #add-extra>
            <button v-if="!advancedMode" type="button" class="ics-add-field"
              data-ics-add-field @click="addField">
              <t-icon name="add" size="14px" />
              新增字段
            </button>
          </template>
        </StandardFieldConfigList>

        <!-- 第 100 轮：高级模式 = 按分类手风琴（默认全部折叠、互斥展开）。
             每个分类各自一份高级 Prompt，用户可在同一次打开里依次展开多个分类修改，
             底部唯一「保存」一次性统一落库。
             旧实现只渲染当前 activeGroup 一个编辑框，切分类就丢掉未保存的改动。 -->
        <div v-else class="ics-advanced" data-ics-advanced>
          <div class="ics-advanced-title">
            高级 Prompt 模板
          </div>
          <div class="ics-accordion" data-ics-accordion>
            <div v-for="g in groups" :key="`acc-${g.id}`" class="ics-acc-item"
              :class="{ 'is-open': expandedPromptCat === g.name }" :data-ics-acc-item="g.name">
              <button type="button" class="ics-acc-head" :data-ics-acc-head="g.name"
                :aria-expanded="expandedPromptCat === g.name"
                @click="togglePromptCat(g.name)">
                <t-icon :name="expandedPromptCat === g.name ? 'chevron-down' : 'chevron-right'" size="16px" />
                <span class="ics-acc-name">{{ g.name }}</span>
                <span class="ics-acc-count">{{ g.fieldCount }} 字段</span>
                <span v-if="promptEdited[g.name]" class="ics-acc-dot" title="已修改未保存">已修改</span>
              </button>
              <div v-show="expandedPromptCat === g.name" class="ics-acc-body" :data-ics-acc-body="g.name">
                <div class="ics-slots">
                  <span v-for="slot in PROMPT_SLOTS" :key="slot" class="ics-slot" role="button" tabindex="0"
                    :data-ics-slot="slot" @click="insertSlot(slot)" @keydown.enter="insertSlot(slot)">{{ slot }}</span>
                  <span class="ics-slot-hint">点击插入变量</span>
                  <!-- 第 107 轮：两个入口语义彻底分开（此前只有「恢复默认模板」，
                       而且它恢复的是「字段+正则」转储，不是出厂业务口径）：
                       · 复制通用提示词模板 —— 元提示词，拿去大模型里生成新分类的 Prompt；
                       · 恢复内置默认       —— 把当前分类还原成出厂的业务提取 Prompt。 -->
                  <t-button variant="text" size="small" data-ics-prompt-copy-generic
                    @click="copyGenericPrompt">复制通用提示词模板</t-button>
                  <t-button variant="text" size="small" data-ics-prompt-reset
                    @click="resetPrompt(g.name)">恢复内置默认</t-button>
                </div>
                <div :ref="(el) => setPromptWrap(g.name, el)" class="ics-prompt-wrap">
                  <t-textarea :model-value="prompts[g.name] || ''" class="ics-prompt"
                    :autosize="{ minRows: 8, maxRows: 20 }" :placeholder="PROMPT_PLACEHOLDER"
                    :data-ics-prompt="g.name"
                    @update:model-value="(v: string) => onPromptInput(g.name, v)" />
                </div>
                <!-- 第 108 轮：实际注入的 {{fields_schema}} 预览。
                     用原生 <details> 折叠：默认不占空间，需要核对时展开，
                     看到的就是模型真正收到的字段约束（枚举可选值、明细子列都在里面）。 -->
                <details v-if="fieldSchemas[g.name]" class="ics-schema" data-ics-schema>
                  <!-- 文案不写花括号字面量：`{{ '{{x}}' }}` 会让 Vue 模板编译器报
                       「Unterminated string constant」，整个组件 500、页面白屏（本轮踩过）。 -->
                  <summary class="ics-schema-sum">实际注入的字段 Schema 预览</summary>
                  <pre class="ics-schema-body" data-ics-schema-preview>{{ fieldSchemas[g.name] }}</pre>
                </details>
                <!-- 第 101 轮：必须等该分类 Prompt **加载完成**才判缺失。
                     旧实现直接用 prompts[name]（尚未加载 → 空串）计算缺失，
                     展开瞬间必然先闪一条「缺少必需变量」，等接口返回才消失。 -->
                <div v-if="promptLoaded[g.name] && missingOf(g.name).length" class="ics-prompt-warn" data-ics-prompt-warn>
                  <t-icon name="error-circle-filled" size="14px" />
                  模板缺少必需变量 {{ missingOf(g.name).join(' / ') }}，保存后该部分内容不会注入提示词
                </div>
              </div>
            </div>
            <div v-if="!groups.length" class="ics-acc-empty">当前卡片下暂无分类</div>
          </div>
        </div>

        <!-- 跨分类引用搜索：模块内任意其它分类的字段均可引用 -->
        <div v-if="!advancedMode" class="ics-ref-search" data-ics-ref>
          <!-- v-if 等候选源就绪再挂载：组件在 onMounted 里按 props.sources 取字段，
               挂载时若还是空数组就会退回「全模块抓一遍」的老路径，把真正的候选
               （含历史记录）挤掉。等一个 tick 的成本远低于一次错误的加载。 -->
          <SourceFieldPicker v-if="refSources.length" :exclude="refExclude" :sources="refSources"
            placeholder="搜索并引用模块内其它分类的字段（含历史记录）" @select="onRefSelect" />
        </div>
      </div>
    </template>
  </StandardSettingDrawer>

  <!-- 第 106 轮：删除分组的确认气泡已内联到每个胶囊的 × 上（CompactConfirm 直接
       包住触发器）。此前这里是全站唯一一份游离 <span class="ics-confirm-anchor" />，
       宽高 0 且位于文档流末尾 —— Popper 锚不到被点击的 ×，气泡会飘到页面左下角。 -->
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { MessagePlugin } from 'tdesign-vue-next'
import StandardSettingDrawer from '@/components/business/StandardSettingDrawer.vue'
import StandardFieldConfigList, { type StandardFieldRow } from '@/components/business/StandardFieldConfigList.vue'
import CompactConfirm from '@/components/business/CompactConfirm.vue'
import SourceFieldPicker from './SourceFieldPicker.vue'
import {
  listFleetCategories, updateFleetCategory, createFleetCategory, deleteFleetCategory,
  getExtractConfig, saveExtractConfig, sortFleetCategories, type ExtractFieldConfig,
} from '@/api/fleet'
// 第 115 轮任务 5：胶囊长按拖拽排序（手势互斥逻辑全部封装在 composable 内）。
import { useCapsuleDrag } from './useCapsuleDrag'
import {
  fromSubsPayload, toSubsPayload, copyFieldUniqueName,
  type EditableField, type EditableSubField, type EditableEnumOption,
} from './fleetCategorySubs'
import { buildExtractPrompt, missingPromptSlots, PROMPT_SLOTS } from './demo/demoSettings'
import { invoiceFieldLabel } from './invoiceFieldLabels'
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
  { label: '日期', value: 'date' }, { label: '月份', value: 'month' }, { label: '数组', value: 'array' },
  { label: '明细', value: 'items' },
  // 第 108 轮：枚举。可选值在行内展开区里配（单选 / 多选 + 选项列表）。
  { label: '枚举', value: 'enum' },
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
/** 每次打开各分组 subs 的 JSON 快照（保存时用于判断「这一组是否真的改过」）。 */
const baseline = ref<Record<string, string>>({})
/** 第 117-B12.3 轮：每分类「所属期取上月」草稿（按分类名索引）。 */
const apPrev = ref<Record<string, boolean>>({})
/** 「所属期取上月」打开时的快照（只在开关变化时随保存提交）。 */
const apBaseline = ref<Record<string, boolean>>({})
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
const deleteGroupName = ref('')
const deleteTarget = ref<GroupDef | null>(null)
/**
 * 第 100 轮：手风琴各分类的 textarea 挂载点（按分类名索引）。
 * insertSlot 需要拿到**当前展开分类**的 textarea 才能把变量插到光标处。
 */
/** 胶囊栏 DOM（滚轮横滚用）。 */
const groupsEl = ref<HTMLElement | null>(null)
const newGroupInput = ref<any>(null)

// ---------------------------------------------------------------------------
// 第 115 轮任务 5：胶囊长按拖拽排序
// ---------------------------------------------------------------------------
/** 胶囊顺序是否被拖拽改过（保存时据此决定是否提交 sort）。 */
const groupOrderDirty = ref(false)

/**
 * 拖拽控制器。
 *
 * `onReorder` 只改本地顺序并标记「顺序已变」，**不立即发请求** ——
 * 需求明确要求「点击底部保存后持久化」。这样做的两个理由：
 *  ① 用户拖错了可以再拖回去，不必等一次网络往返；
 *  ② 与抽屉既有的「保存是一次性提交」语义一致（字段/规则都攒到保存时写）。
 */
const capsuleDrag = useCapsuleDrag({
  container: groupsEl,
  itemSelector: '.sfcf-group-tab',
  keys: () => groups.value.map((g) => g.name),
  dataAttr: 'data-key',
  onReorder: (from: number, to: number) => {
    if (from === to) return
    const next = groups.value.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    groups.value = next
    groupOrderDirty.value = true
  },
})

/**
 * 第 101 轮：胶囊栏滚轮横滚。
 * 第 102 轮：叠加「碰壁橡皮筋回弹」——滚到左/右边界还想继续滚时，
 * 让胶囊栏短程位移一下再弹回，给用户「已经到头了」的物理反馈。
 *
 * 只在**内容溢出**时拦截；未溢出时页面纵向滚动保持原样。
 * 位移上限 12px + 阻尼 0.25：再大就会让胶囊看起来「脱轨」。
 */
const BOUNCE_LIMIT = 12
const BOUNCE_DAMPING = 0.25
const BOUNCE_RELEASE_MS = 90
let bounceOffset = 0
let bounceTimer: ReturnType<typeof setTimeout> | null = null
let snapTimer: ReturnType<typeof setTimeout> | null = null

/** 是否允许动效（系统开启「减少动效」时整体跳过）。 */
const motionAllowed = () => typeof window !== 'undefined'
  && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches

function paintBounce(px: number, withTransition: boolean) {
  const el = groupsEl.value
  if (!el) return
  el.classList.toggle('is-snapping', withTransition)
  // 第 106 轮：will-change 只在**动效期间**挂，静止态立刻摘掉。
  // 常驻会让胶囊栏永远是合成层 → 文字发糊（本轮任务 4① 的根因）。
  if (px) el.style.willChange = 'transform'
  el.style.transform = px ? `translateX(${px}px)` : ''
}

function releaseBounce() {
  if (!bounceOffset) return
  bounceOffset = 0
  paintBounce(0, true)
  if (snapTimer) clearTimeout(snapTimer)
  // 过渡结束后摘掉 class 与 will-change，避免下次累积位移被过渡拖慢，
  // 也避免胶囊栏长期停在合成层（字体发糊）。
  snapTimer = setTimeout(() => {
    paintBounce(0, false)
    const el = groupsEl.value
    if (el) el.style.willChange = ''
  }, 220)
}

// 胶囊栏的平滑滚动（第 104 轮）：与卡片栏共用同一套 rAF 缓动口径。
let groupsRaf = 0
let groupsTarget = 0
/** 从当前位置缓动到 target；时长随距离自适应（小步长不黏滞）。 */
function animateGroupsTo(target: number) {
  const el = groupsEl.value
  if (!el) return
  if (groupsRaf) cancelAnimationFrame(groupsRaf)
  const start = el.scrollLeft
  const dist = target - start
  if (Math.abs(dist) < 1) { groupsRaf = 0; return }
  const dur = Math.max(120, Math.min(260, Math.abs(dist) * 0.9))
  const t0 = performance.now()
  const tick = (now: number) => {
    const p = Math.min(1, (now - t0) / dur)
    const eased = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2
    el.scrollLeft = start + dist * eased
    if (p < 1) {
      groupsRaf = requestAnimationFrame(tick)
    } else {
      groupsRaf = 0
      groupsTarget = el.scrollLeft
    }
  }
  groupsRaf = requestAnimationFrame(tick)
}

function onGroupsWheel(e: WheelEvent) {
  const el = groupsEl.value
  if (!el) return
  if (el.scrollWidth <= el.clientWidth + 1) return
  const delta = e.deltaY || e.deltaX
  if (!delta) return
  e.preventDefault()

  const max = el.scrollWidth - el.clientWidth
  const atStart = el.scrollLeft <= 0
  const atEnd = el.scrollLeft >= max - 1
  const pushingOut = (atStart && delta < 0) || (atEnd && delta > 0)

  if (pushingOut && motionAllowed()) {
    bounceOffset = Math.max(-BOUNCE_LIMIT, Math.min(BOUNCE_LIMIT, bounceOffset + delta * BOUNCE_DAMPING))
    paintBounce(bounceOffset, false)
  } else {
    // 第 104 轮：与卡片栏同口径 —— 滚轮只累加**目标位**，由 rAF 缓动追过去。
    // 旧实现 `scrollLeft += delta` 是瞬时跳变，与左侧卡片栏（已是缓动）观感割裂，
    // 连续滚轮还会互相打断。目标位以「动画目标」为基准才能连续累加。
    const base = groupsRaf ? groupsTarget : el.scrollLeft
    groupsTarget = Math.max(0, Math.min(max, base + delta))
    if (!motionAllowed()) {
      el.scrollLeft = groupsTarget
    } else {
      animateGroupsTo(groupsTarget)
    }
    if (bounceOffset) releaseBounce()
  }

  // 停手即回弹：90ms 无新滚轮事件就当作「松手」
  if (bounceTimer) clearTimeout(bounceTimer)
  bounceTimer = setTimeout(releaseBounce, BOUNCE_RELEASE_MS)
}

onBeforeUnmount(() => {
  if (bounceTimer) clearTimeout(bounceTimer)
  if (snapTimer) clearTimeout(snapTimer)
  if (groupsRaf) cancelAnimationFrame(groupsRaf)
  // 改名兜底监听必须随组件销毁移除，否则抽屉关闭后点页面任何地方都会
  // 触发一次 confirmRename（对已卸载组件写状态）
  clearRenameOutside()
})

const promptWrapEls = ref<Record<string, HTMLElement | null>>({})
function setPromptWrap(name: string, el: any) {
  promptWrapEls.value[name] = (el as HTMLElement) || null
}

const PROMPT_PLACEHOLDER = '你是一个单据信息提取助手。请从以下文档中提取结构化信息：{{document_text}}。\n需要提取的字段定义见 {{fields_schema}}，严格按字段名输出 JSON，未找到的字段输出 null，不臆造内容。'

const activeDraft = computed<EditableField[]>(() => drafts.value[activeGroup.value] || [])
const draftRules = computed<Record<string, string>>(() => rules.value[activeGroup.value] || {})
/**
 * 手风琴展开态：'' = 全部折叠（默认）。
 *
 * 为什么默认全折叠：能耗卡片有 4 个分类，一次全展开会把抽屉拉成 4 屏长，
 * 用户找不到底部「保存」。折叠后每个分类只占一行标题，点谁展开谁。
 */
const expandedPromptCat = ref('')
/** 各分类 Prompt 是否被改过（用于标题行「已修改」标记，提示未保存）。 */
const promptEdited = ref<Record<string, boolean>>({})
/**
 * 后端回传的内置业务 Prompt（第 107 轮）。
 *
 * 「恢复内置默认」必须用它 —— 出厂口径（电费票的购销方判断依据、通行费票
 * 备注栏拆车牌等）写在 Go 侧 `defaultInvoicePromptTemplate`，前端不再维护副本。
 */
const builtinPrompts = ref<Record<string, string>>({})
/**
 * 后端算好的 {{fields_schema}}（第 108 轮）。
 *
 * 不在前端拼：Schema 的权威源是 Go 的 BuildFieldsSchema（枚举可选值、明细子列、
 * 金额类型都在那里），前端再写一份必然漂移 —— 预览一旦和模型收到的不一致，
 * 预览就变成误导。
 */
const fieldSchemas = ref<Record<string, string>>({})

/**
 * 各分类 Prompt **是否已完成首轮加载**。
 *
 * 第 101 轮：缺口校验必须以此为前提。旧实现拿「尚未加载的空串」去算缺失，
 * 展开手风琴时会先闪一条「模板缺少必需变量」，等接口返回才消失 —— 用户看到
 * 的就是「每次展开都闪一下红条」。
 */
const promptLoaded = ref<Record<string, boolean>>({})

function togglePromptCat(name: string) {
  // 互斥：展开一个即收起其它
  expandedPromptCat.value = expandedPromptCat.value === name ? '' : name
  if (expandedPromptCat.value === name) void loadRules(name)
}

/** 某分类当前 Prompt（手风琴用，取代原来只服务 activeGroup 的 promptModel）。 */
function promptOf(name: string): string {
  return prompts.value[name] || ''
}
function onPromptInput(name: string, v: string) {
  prompts.value = { ...prompts.value, [name]: v }
  promptEdited.value = { ...promptEdited.value, [name]: true }
}
function missingOf(name: string): string[] {
  return missingPromptSlots(promptOf(name))
}

/**
 * 父卡片名（卡片级名字，不是具体分类）。
 *
 * 第 104 轮修复：引用下拉里出现「能耗发票 发票号码」的根因 —— 库里存在一条
 * `name=能耗发票、group_id=空` 的历史残留分类（第 97 轮迁移前的父级桶），
 * 它既不是任何卡片下的子分类，也不该被当作可引用来源。用户引用后取到的是
 * 一张早已废弃的桶字段，六同步链路上完全对不上。
 *
 * 判据：与当前发票卡片 label 同名（能耗发票/通行费发票/其它票据/历史记录），
 * 或落在已知卡片级名字集合里。**通行费发票是例外**：它自己就是唯一分类
 * （没有子分类），此时显示 `通行费发票` 是正确的，因此只排除「卡片下有子分类
 * 但分类名等于卡片名」的那种幽灵行。
 */
const CARD_LEVEL_NAMES = new Set(['能耗发票', '其它票据', '历史记录'])

/**
 * 引用候选：模块内**具体子分类**（胶囊分组 = 方块标签），排除父卡片名与孤儿桶。
 *
 * 判定要点（第 104 轮踩过）：同名分类在库里可能并存多条历史行 ——
 * 一条挂在卡片下（有 group_id），一条是迁移前的孤儿桶（group_id 为空）。
 * 因此「是否有归属」必须看**该名字下任一行为有归属**，不能用
 * `find(同名).group_id` 取第一条：那会把真正的子分类（电费发票）连带排除掉，
 * 表现为「引用候选列表一条都没有」。
 */
const refCategories = computed(() => {
  // 先算出「哪些名字至少有一行挂在卡片下」—— 这才是有效的子分类
  const ownedNames = new Set<string>()
  for (const c of allCats.value) {
    const n = String(c?.name || '').trim()
    if (!n) continue
    if (!String(c?.group_id || '').trim()) continue
    ownedNames.add(n)
  }
  const names = allCats.value
    .filter((c: any) => c.enabled !== false)
    .map((c: any) => String(c.name || '').trim())
    .filter((n) => {
      if (!n) return false
      if (n === activeGroup.value) return false
      // 卡片级名字一律排除（能耗发票 / 其它票据 / 历史记录）
      if (CARD_LEVEL_NAMES.has(n)) return false
      // 只保留真正挂在卡片下的子分类（孤儿桶即便有同名有效行也由上面的
      // ownedNames 判定 —— 有归属就保留，没有就排除）
      return ownedNames.has(n)
    })
  // 去重（同名分类可能并存多条历史行）
  return Array.from(new Set(names))
})
/**
 * 引用池：`invoice` 与 `invoice-history` 两个 scope 合并（第 114 轮）。
 *
 * 历史记录不是一个独立模块，它是同一批源文件的「文件台账」视图，字段（文件名 /
 * 文件格式 / 文件大小 / 关联记录 / 上传时间 / 两态 / 异常说明）与业务分类一样是
 * 用户可配置的列。旧实现只加载当前 scope，于是：
 *   · 在电费发票里搜「文件名」→ 一条候选都没有；
 *   · 反向在历史记录里搜业务字段 → 同样为空。
 * 两个方向都断，用户的引用诉求 100% 落空。
 */
const HISTORY_REF_SCOPE = 'invoice-history'
const HISTORY_REF_CATEGORY = '历史记录'
const refPoolCats = ref<any[]>([])

/**
 * 候选来源清单（scope + category）。
 *
 * 只给 SourceFieldPicker 用它去拉 subs，不参与本卡片的胶囊渲染 ——
 * 合并后的分类列表若混进 `groups`，会让「能耗发票」卡片里冒出历史记录的胶囊。
 */
const refSources = computed<Array<{ scope: string; category: string }>>(() => {
  const out: Array<{ scope: string; category: string }> = []
  for (const c of refCategories.value) out.push({ scope: 'invoice', category: c })
  // 正在编辑历史记录自身时不列自己（没有自我引用的意义）
  if (activeGroup.value !== HISTORY_REF_CATEGORY) {
    const has = refPoolCats.value.some(
      (c: any) => String(c?.name || '') === HISTORY_REF_CATEGORY && c?.enabled !== false,
    )
    if (has) out.push({ scope: HISTORY_REF_SCOPE, category: HISTORY_REF_CATEGORY })
  }
  return out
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
  // 引用池：本 scope + 另一个 scope（发票 ↔ 历史记录互引）。失败降级为空，
  // 绝不影响抽屉本身的字段编辑。
  try {
    const pool: any[] = [...allCats.value]
    const other = scope.value === HISTORY_REF_SCOPE ? 'invoice' : HISTORY_REF_SCOPE
    const res2: any = await listFleetCategories({ scope: other })
    const list2: any[] = Array.isArray(res2?.data) ? res2.data : []
    pool.push(...list2.filter((c) => c && c.enabled !== false && !c.deleted_at))
    refPoolCats.value = pool
  } catch {
    refPoolCats.value = [...allCats.value]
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
    // 第 100 轮：按 builtin_key 定位权威行（与 InvoiceHistoryPanel 同口径）。
    // 库里可能并存两条同名「历史记录」（一条 seed 带 builtin_key、一条用户自建），
    // 取 [0] 会打开非权威行 —— 用户改完保存到 A 行，列表读 B 行，表现为「不生效」。
    const authoritative = allCats.value.find(
      (c) => String(c?.builtin_key || '') === 'invoice-history-fields',
    ) || allCats.value.find(
      (c) => String(c?.name || '') === '历史记录',
    ) || allCats.value[0]
    if (authoritative) mine.push(authoritative)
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
  // 第 117-B12.3 轮：每分类「所属期取上月」草稿 + 打开时快照。
  const nextAp: Record<string, boolean> = {}
  for (const c of mine) {
    nextAp[String(c.name || '')] = !!c.accounting_period_prev_month
  }
  apPrev.value = nextAp
  apBaseline.value = { ...nextAp }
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
    // 第 107 轮：内置业务 Prompt 由后端回传（出厂口径的唯一真相源），
    // 供「恢复内置默认」使用；不再用前端拼的规则转储顶替。
    builtinPrompts.value = { ...builtinPrompts.value, [category]: String(data.builtin_prompt || '') }
    fieldSchemas.value = { ...fieldSchemas.value, [category]: String(data.fields_schema || '') }
    ruleBaseline.value = { ...ruleBaseline.value, [category]: ruleSnapOf(category) }
    promptLoaded.value = { ...promptLoaded.value, [category]: true }
  } catch {
    rules.value = { ...rules.value, [category]: {} }
    prompts.value = { ...prompts.value, [category]: '' }
    ruleBaseline.value = { ...ruleBaseline.value, [category]: ruleSnapOf(category) }
    // 加载失败也置位：宁可对空模板报缺失，也不让校验永久沉默
    promptLoaded.value = { ...promptLoaded.value, [category]: true }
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

/**
 * kbId 晚到补偿（第 108 轮）。
 *
 * `loadRules` 在 kbId 为空时会把 `loadedKeys` 置真后**直接返回**（防重复请求），
 * 于是页面先挂载、知识库列表后返回的那几秒里打开设置抽屉，就再也不会请求
 * 提取规则/高级 Prompt —— 内置 Prompt、{{fields_schema}} 预览、恢复默认全部静默空白。
 * 真机取证：同一页面等 15s 再开抽屉能拿到 schema，早开就只有空对象。
 */
watch(() => props.kbId, (v, old) => {
  if (!v || v === old) return
  loadedKeys.value = {}
  promptLoaded.value = {}
  if (props.visible && activeGroup.value) void loadRules(activeGroup.value)
})

watch(() => props.visible, (v) => {
  if (!v) return
  extractMode.value = false
  advancedMode.value = false
  // 第 111 轮：每次打开必须回到全折叠。
  // 旧实现漏了 expandedItems —— 上次展开的「项目明细 / 枚举选项」面板会原样留着，
  // 用户再打开时看到一屏已经摊开的子面板，与「打开即收起」的既定交互相反。
  expandedItems.value = {}
  expandedPromptCat.value = ''
  promptEdited.value = {}
  promptLoaded.value = {}
  addingGroup.value = false
  renamingId.value = ''
  deleteGroupName.value = ''
  // 第 115 轮任务 5：顺序脏标记必须随打开重置。
  // 否则上一次打开拖过但取消保存，下次打开时「没拖也会提交一次 sort」。
  groupOrderDirty.value = false
  void loadAll()
}, { immediate: true })

function pickGroup(name: string) {
  if (name === activeGroup.value) return
  activeGroup.value = name
  advancedMode.value = false
  // 切胶囊等于换了一组字段：上一组的展开态没有意义，一并收起。
  expandedItems.value = {}
  expandedPromptCat.value = ''
  void loadRules(name)
}

// ---------------------------------------------------------------------------
// 胶囊分组：新增 / 重命名 / 删除
// ---------------------------------------------------------------------------
/**
 * 点 `+`：展开新增分组输入行（第 117-B12.3 轮改为胶囊栏下方的独立整行，
 * 不再受横向滚动容器裁切）。展开后自动 focus，Enter 确认 / Esc 取消。
 */
function startAddGroup() {
  addingGroup.value = true
  newGroupName.value = ''
  nextTick(() => {
    // TDesign 的 t-input 把原生 input 包在内部，需要拿 focus() 方法
    nextTick(() => newGroupInput.value?.focus?.())
  })
}

/** 取消新增（Esc）：不创建，直接收起。 */
function cancelAddGroup() {
  addingGroup.value = false
  newGroupName.value = ''
}

async function confirmAddGroup() {
  const name = newGroupName.value.trim()
  // 第 106 轮：空值（或仅空白）必须**先收起再返回** —— 否则输入框留在原地，
  // 用户以为操作卡住了。收起即恢复成 `+` 按钮。
  if (!name) {
    addingGroup.value = false
    newGroupName.value = ''
    return
  }
  addingGroup.value = false
  newGroupName.value = ''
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
/**
 * 胶囊改名的「点外部即提交」兜底（第 107 轮）。
 *
 * 为什么必须在文档层面兜：TDesign `t-input` 的 `formatAndEmitBlur` 在
 * `isClearIcon()` 为真时会**重新 focus()** 并跳过 `onBlur` 回调 ——
 * 实测「改名后点击抽屉空白处」正是走这条分支：既没有 blur 事件，
 * 也没有 focusout（焦点被抢回输入框），于是输入框永远留在编辑态。
 *
 * 用捕获阶段的 `mousedown` 判断点击点是否落在输入框外，是唯一不依赖
 * 组件内部实现的可靠信号（mousedown 早于 focus 变化，且一定发生）。
 */
let renameOutsideHandler: ((e: MouseEvent) => void) | null = null
function clearRenameOutside() {
  if (renameOutsideHandler) {
    document.removeEventListener('mousedown', renameOutsideHandler, true)
    renameOutsideHandler = null
  }
}
function startRename(g: GroupDef) {
  renamingId.value = g.id
  renameValue.value = g.name
  clearRenameOutside()
  // 延到下一个宏任务再注册：本次双击的 mousedown 已经发生，
  // 立刻注册会被同一次交互立刻判成「点外部」而当场提交。
  setTimeout(() => {
    if (renamingId.value !== g.id) return
    renameOutsideHandler = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null
      if (t && t.closest('.ics-rename-wrap')) return
      void confirmRename(g)
    }
    document.addEventListener('mousedown', renameOutsideHandler, true)
  }, 0)
}
/**
 * 取消改名（Esc）：丢弃改动，恢复胶囊外观。
 *
 * 与 `confirmRename` 共用「先退出编辑态」的顺序 —— 用户按 Esc 的意图是
 * 「不要这次修改」，界面必须立刻回到胶囊，不能等任何异步结果。
 */
function cancelRename(g: GroupDef) {
  if (renamingId.value !== g.id) return
  clearRenameOutside()
  renamingId.value = ''
  renameValue.value = ''
}
/**
 * 提交改名。
 *
 * 幂等守卫：`renamingId !== g.id` 说明本次编辑已经结束（可能是 `@blur` 与
 * `@focusout` 对同一次失焦各触发一次，或 Enter 之后又紧跟一次 blur），
 * 直接返回，避免重复发请求 / 重复弹提示。
 */
async function confirmRename(g: GroupDef) {
  if (renamingId.value !== g.id) return
  clearRenameOutside()
  const name = renameValue.value.trim()
  // 先退出编辑态：无论后面保存成功还是失败，输入框都必须立刻变回胶囊
  renamingId.value = ''
  renameValue.value = ''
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
  deleteGroupName.value = g.name
}
async function doDeleteGroup(g?: GroupDef) {
  const target = g || deleteTarget.value
  deleteGroupName.value = ''
  deleteTarget.value = null
  if (!target) return
  try {
    await deleteFleetCategory(target.id)
    groups.value = groups.value.filter((x) => x.id !== target.id)
    if (activeGroup.value === target.name) activeGroup.value = groups.value[0]?.name || ''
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
  const type = String(v || '')
  if (f && !row.locked) f.dataType = type
  // 第 108 轮：刚切成枚举时自动展开，让用户立刻看到「去配选项」的入口；
  // 已有字段的切换不动其它行（不强制关闭别人正在看的明细区）。
  if (type === 'enum') expandedItems.value = { ...expandedItems.value, [subHost(row)]: true }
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
/** 第 117-B12.3 轮：切换当前分类的「所属期取上月」草稿（保存后落库并触发重算）。 */
function onApPrevChange(category: string, v: boolean) {
  if (!category) return
  apPrev.value = { ...apPrev.value, [category]: v }
}
function onRuleChange(row: any, v: string) {
  const cat = activeGroup.value
  rules.value = { ...rules.value, [cat]: { ...(rules.value[cat] || {}), [row.name]: v } }
}
/**
 * 新增字段（第 104 轮）。
 *
 * 解决的问题：新建卡片 / 新分组初始 0 字段时，旧实现只能通过行内
 * `⋮ → 复制` 造字段 —— 但「没有行」就无处可点，用户彻底卡死。
 * 现在提供显式的「+ 新增字段」入口，点一下在列表末尾插入一行可编辑字段。
 *
 * 默认值遵循中台口径：类型 `单行文本`、列宽 `0`（= 自适应，不是 160）。
 * 字段名生成 `field1/field2…` 唯一键（用户看到的是 label，可随时改名），
 * 保证六同步链路上 name 不撞。
 */
const addFieldSeq = ref(0)
async function addField() {
  const cat = activeGroup.value
  if (!cat) {
    MessagePlugin.warning('请先选择要配置的分类')
    return
  }
  const taken = activeDraft.value.flatMap((x) => [x.name, x.label || ''])
  addFieldSeq.value += 1
  let name = `field${addFieldSeq.value}`
  while (taken.includes(name)) {
    addFieldSeq.value += 1
    name = `field${addFieldSeq.value}`
  }
  const draft: EditableField = {
    name,
    label: '',
    enabled: true,
    isDefault: false,
    dataType: 'text',
    width: 0,
  }
  drafts.value = { ...drafts.value, [cat]: [...activeDraft.value, draft] }
  // 自动聚焦新行的字段名输入（用户可立即打字，不必再点一次）
  await nextTick()
  focusNewFieldRow(name)
}

/** 新行字段名输入框实例（按 name 索引）。 */
const fieldInputEls = ref<Record<string, any>>({})
function setFieldInput(name: string, el: any) {
  if (el) fieldInputEls.value[name] = el
  else delete fieldInputEls.value[name]
}
async function focusNewFieldRow(name: string) {
  await nextTick()
  const inst = fieldInputEls.value[name]
  const fn = inst?.focus || inst?.$el?.querySelector?.('input')?.focus
  if (typeof fn === 'function') {
    try { fn.call(inst) } catch { /* 聚焦失败不影响新增 */ }
  }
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
  // 事件载荷是 `{ key, label, dataType, source }`（见 SourceFieldPicker.pick），
  // 分类 / 字段名 / scope 全在 `source` 里。旧实现读的是 `o.category / o.field`，
  // 而这两个键根本不存在 —— 于是引用出来的字段叫「字段_副本」、source 为空，
  // 保存后既不落 source 也取不到值（引用列整列 `-`）。
  const src = o.source || {}
  const rawField = String(src.field || o.field || '').trim()
  const rawCategory = String(src.category || o.category || '').trim()
  const rawLabel = String(o.label || src.label || rawField || '字段').trim()
  const name = copyFieldUniqueName(rawLabel || rawField || '字段', taken)
  const draft: EditableField = {
    name, label: rawLabel, enabled: true, isDefault: false,
    dataType: String(o.dataType || 'text'), width: 0,
    source: {
      category: rawCategory,
      field: rawField,
      mode: 'field',
      // 来源 scope：历史记录字段与业务分类字段同名时全靠它区分（第 114 轮）
      scope: String(src.scope || 'invoice'),
      ...(src.scope === 'invoice-history' ? { label: rawField } : {}),
      ...(src.group ? { group: String(src.group) } : {}),
      ...(src.groupLabel ? { groupLabel: String(src.groupLabel) } : {}),
    },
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
  // 第 100 轮：三级兜底「用户值 → 中文字典 → name」。
  // 历史库 subs[].label 为空时，直接回落 name 会让抽屉整列露出 invoiceNo。
  label: String(f.label || '').trim() || invoiceFieldLabel(f.name),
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
// 第 103 轮：明细子字段（items 行展开编辑）
// ---------------------------------------------------------------------------
/**
 * 展开态（按字段名）。默认全部折叠 —— 明细子字段有 8 行，默认展开会把
 * 抽屉首屏挤成两屏，用户找不到其它字段。
 */
const expandedItems = ref<Record<string, boolean>>({})
const expandedItemsKeys = computed(() => Object.keys(expandedItems.value).filter((k) => expandedItems.value[k]))
/** 可展开的行：只有 items（项目明细）有下一级结构。 */
// 第 108 轮：枚举与明细同款「行内展开」——两者都需要在字段行下方配一串子项
// （明细=子列，枚举=可选值），塞进弹窗会打断用户看上下文字段。
const expandableKeys = computed(() => activeDraft.value
  .filter((f) => f.dataType === 'items' || f.dataType === 'enum')
  .map((f) => f.name))

/** 子字段支持的数据类型：明细行只有这几种语义（没有 items 套 items）。 */
const subTypeOptions = [
  { label: '单行文本', value: 'text' },
  { label: '数字', value: 'number' },
  { label: '金额', value: 'amount' },
  { label: '日期', value: 'date' },
]

/** 删除确认中的子字段 key。 */
const subDelKey = ref('')
/** 子字段拖拽源下标。 */
const subDragIndex = ref<number | null>(null)

function onToggleItems(row: StandardFieldRow) {
  const name = String(row.name || '')
  if (!name) return
  const next = !expandedItems.value[name]
  expandedItems.value = { ...expandedItems.value, [name]: next }
  if (!next) {
    subDelKey.value = ''
    enumDelIndex.value = null
  }
}

/**
 * 模板里取行名的唯一出口。
 *
 * `StandardFieldRow.name` 是可选字段（header 行没有 name），模板里直接拿它做
 * 索引/传参会被 TS 判为 `string | undefined`；这里统一收敛成字符串。
 */
function subHost(row: StandardFieldRow): string {
  return String(row?.name || '')
}

/** 取当前分组里 items 字段的子字段列表（不存在时返回空数组）。 */
function subFieldsOf(fieldName: string): EditableSubField[] {
  const field = activeDraft.value.find((f) => f.name === fieldName)
  return field?.subFields || []
}

/**
 * 就地修改 items 字段的子字段。
 *
 * 为什么不重建数组：`drafts` 是深层响应式 ref，直接改嵌套对象即可触发
 * fieldRows/baseline 重算；重建整条 fields 反而会把用户正在编辑的其它行
 * 的输入焦点打断。
 */
function mutateSubFields(fieldName: string, fn: (list: EditableSubField[]) => EditableSubField[]) {
  const field = activeDraft.value.find((f) => f.name === fieldName)
  if (!field) return
  field.subFields = fn(Array.isArray(field.subFields) ? field.subFields : [])
}

function updateSubField(fieldName: string, key: string, patch: Partial<EditableSubField>) {
  mutateSubFields(fieldName, (list) => list.map((sf) => (sf.key === key ? { ...sf, ...patch } : sf)))
}

/** 新增子字段的唯一 key：ASCII 文案直接当 key，中文/重复一律 `sub_n`。 */
function newSubKey(label: string, taken: Iterable<string>): string {
  const used = new Set(Array.from(taken, (x) => String(x || '')))
  const ascii = String(label || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '')
  if (ascii && /^[a-z]/.test(ascii) && !used.has(ascii)) return ascii
  let n = used.size + 1
  let key = `sub_${n}`
  while (used.has(key)) { n += 1; key = `sub_${n}` }
  return key
}

function addSubField(fieldName: string) {
  const list = subFieldsOf(fieldName)
  const key = newSubKey('子字段', list.map((s) => s.key))
  mutateSubFields(fieldName, (cur) => ([
    ...cur,
    { key, label: `子字段${cur.length + 1}`, dataType: 'text', width: 0, enabled: true },
  ]))
}

function removeSubField(fieldName: string, key: string) {
  subDelKey.value = ''
  mutateSubFields(fieldName, (list) => list.filter((sf) => sf.key !== key))
}

// ---- 第 108 轮：枚举选项编辑 ----
//
// 选项没有独立 id（持久化形态只有 label + enabled），拖拽/编辑/删除一律用下标。
// 与明细子字段的差别：子字段有 key 可以稳定定位，选项只有文案 ——
// 所以文案编辑必须就地写回同一下标，不能按 label 查（改名途中就查不到了）。
const enumDelIndex = ref<number | null>(null)
const enumDragIndex = ref<number | null>(null)

function enumFieldOf(fieldName: string): EditableField | undefined {
  return activeDraft.value.find((f) => f.name === fieldName)
}

function enumOptionsOf(fieldName: string): EditableEnumOption[] {
  return enumFieldOf(fieldName)?.enumOptions || []
}

function enumMultipleOf(fieldName: string): boolean {
  return enumFieldOf(fieldName)?.enumMultiple === true
}

/** 就地改选项数组（不重建字段列表，避免打断正在输入的行）。 */
function mutateEnumOptions(fieldName: string, fn: (list: EditableEnumOption[]) => EditableEnumOption[]) {
  const field = enumFieldOf(fieldName)
  if (!field) return
  // 这里**不**调用 normalizeEnumOptions：它会把空文案的选项丢掉，
  // 用户按退格清空那一瞬间整行就消失了，输入框随之卸载（真机必踩）。
  // 清洗统一放在保存侧（toSubsPayload）做，那里才是落库前的最后一道。
  field.enumOptions = fn(Array.isArray(field.enumOptions) ? field.enumOptions : [])
}

function addEnumOption(fieldName: string) {
  const list = enumOptionsOf(fieldName)
  // 默认文案按序号起名：空文案的选项在保存时会被清掉（normalizeEnumOptions），
  // 用户点「新增」却什么都没多出来会以为按钮坏了。
  const label = `选项${list.length + 1}`
  mutateEnumOptions(fieldName, (cur) => [...cur, { label }])
}

function updateEnumOption(fieldName: string, index: number, patch: Partial<EditableEnumOption>) {
  mutateEnumOptions(fieldName, (list) => list.map((op, i) => (i === index ? { ...op, ...patch } : op)))
}

function removeEnumOption(fieldName: string, index: number) {
  enumDelIndex.value = null
  mutateEnumOptions(fieldName, (list) => list.filter((_op, i) => i !== index))
}

function moveEnumOption(fieldName: string, to: number) {
  const from = enumDragIndex.value
  enumDragIndex.value = null
  if (from === null || from === to) return
  mutateEnumOptions(fieldName, (list) => {
    const next = [...list]
    const [moved] = next.splice(from, 1)
    if (!moved) return list
    next.splice(to, 0, moved)
    return next
  })
}

function setEnumMultiple(fieldName: string, multiple: boolean) {
  const field = enumFieldOf(fieldName)
  if (!field) return
  field.enumMultiple = !!multiple
}

/** 拖拽排序：把 from 项移到 to 位置（与主字段列表同一套「落点即目标」语义）。 */
function dropSubField(fieldName: string, to: number) {
  const from = subDragIndex.value
  subDragIndex.value = null
  if (from === null || from === to) return
  mutateSubFields(fieldName, (list) => {
    if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list
    const next = list.slice()
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    return next
  })
}

/** 切换分类时收起所有展开态：不同分类的 items 字段是两套配置，展开态不该串。 */
watch(activeGroup, () => {
  expandedItems.value = {}
  subDelKey.value = ''
})

// ---------------------------------------------------------------------------
// 高级 Prompt
// ---------------------------------------------------------------------------
/**
 * 把变量胶囊插到**当前展开分类**的 textarea 光标处。
 *
 * 手风琴里同时可能存在多个 textarea（只有一个可见，但 DOM 都在），
 * 因此必须按分类名精确定位，不能像旧实现那样取「第一个 textarea」。
 */
function insertSlot(slot: string) {
  const cat = expandedPromptCat.value || activeGroup.value
  if (!cat) return
  const cur = prompts.value[cat] || ''
  const ta = promptWrapEls.value[cat]?.querySelector('textarea') as HTMLTextAreaElement | null
  if (!ta) {
    onPromptInput(cat, cur + slot)
    return
  }
  const start = ta.selectionStart ?? cur.length
  const end = ta.selectionEnd ?? cur.length
  onPromptInput(cat, cur.slice(0, start) + slot + cur.slice(end))
  void nextTick(() => {
    ta.focus()
    const pos = start + slot.length
    ta.setSelectionRange(pos, pos)
  })
}

/**
 * 恢复内置默认（第 107 轮重写）。
 *
 * 优先级：**后端内置业务 Prompt** > 前端按字段生成（兜底）。
 *
 * 为什么必须以前端拼装为兜底而不是首选：`buildExtractPrompt` 生成的是
 * 「字段清单 + 逐字段正则」的规则转储，它不含任何票种业务判断（例如电费票
 * 「购买方为用电企业、销售方为国家电网」、通行费票「车牌号藏在备注栏需拆分」）。
 * 用户点一次「恢复默认」就把出厂口径覆盖成规则列表，提取质量直接退化 ——
 * 这正是本轮任务 7 的根因。
 *
 * 兜底场景：自建分类在后端没有出厂 Prompt（`defaultInvoicePromptTemplate`
 * 只对内置票种给专属文案），此时才回落到按字段生成。
 */
function resetPrompt(category?: string) {
  const cat = category || expandedPromptCat.value || activeGroup.value
  if (!cat) return
  const builtin = String(builtinPrompts.value[cat] || '').trim()
  if (builtin) {
    onPromptInput(cat, builtin)
    MessagePlugin.success('已恢复内置默认')
    return
  }
  const fields = drafts.value[cat] || []
  if (!fields.some((f) => f.enabled)) {
    MessagePlugin.warning('当前分组没有启用字段，无法生成默认模板')
    return
  }
  const tpl = buildExtractPrompt({
    scopeLabel: cat,
    fields: fields.map((f) => ({
      name: f.name,
      // PromptField 要求 label 非空：三级兜底「用户值 → 中文字典 → name」
      label: String(f.label || '').trim() || invoiceFieldLabel(f.name),
      dataType: f.dataType,
      enabled: !!f.enabled,
      // 第 108 轮：枚举把可选值与单/多选带进 {{fields_schema}} 预览，
      // 用户在这里就能看到模型实际会拿到的约束文本。
      enumOptions: (f.enumOptions || []).filter((o) => o.enabled !== false).map((o) => o.label),
      enumMultiple: f.enumMultiple === true,
    })),
    rules: rules.value[cat] || {},
  })
  if (!tpl) {
    MessagePlugin.warning('当前分组没有启用字段，无法生成默认模板')
    return
  }
  onPromptInput(cat, tpl)
  MessagePlugin.success('已恢复默认模板')
}

/**
 * 通用 AI 提示词生成模板（第 107 轮）。
 *
 * 用途：给**新建的自定义分类**生成专属 Prompt —— 用户把它整段复制到豆包 /
 * DeepSeek 等大模型里，模型会产出一份符合本系统插槽规范的业务 Prompt，
 * 用户再粘回输入框保存。
 *
 * 与「内置业务 Prompt」的分工：
 *   · 内置 Prompt = 某个票种**怎么读票**（业务口径），出厂写好，用于真实提取；
 *   · 通用模板   = **怎么让别人帮你写 Prompt**（元提示词），只用于生成过程。
 * 两者不可互相替代，这也是本轮把入口拆成两个按钮的原因。
 */
const GENERIC_PROMPT_TEMPLATE = [
  '你是企业票据信息提取专家。请为我生成一份用于「{{scope}}」分类的提取提示词。',
  '',
  '【我的分类要提取的字段】',
  '{{fields_schema}}',
  '',
  '【你产出的提示词必须满足】',
  '1. 开头用一句话说明角色与该票种的识别要点（票面长什么样、哪些信息容易藏在哪里）；',
  '2. 必须原样保留这两个变量插槽，不得改名、不得省略：',
  '   {{fields_schema}} —— 运行时会替换成字段定义与逐字段规则；',
  '   {{document_text}} —— 运行时会替换成待提取的原文。',
  '3. 明确输出规范：只输出 JSON，键名与字段定义完全一致；',
  '   文档中没有的字段一律输出 null（数组输出 []），严禁编造或推测；',
  '   日期统一 YYYY-MM-DD，金额去掉千分位与货币符号，只保留数值。',
  '4. 列出该票种常见的坑（如金额与税额混排、购销方写反、票号与机器编号混淆）。',
  '',
  '【输入原文】',
  '{{document_text}}',
].join('\n')

/** 复制通用模板到剪贴板（失败时降级为「选中提示用户手动复制」）。 */
async function copyGenericPrompt() {
  const text = GENERIC_PROMPT_TEMPLATE.replace('{{scope}}', expandedPromptCat.value || activeGroup.value || '当前分类')
  try {
    await navigator.clipboard.writeText(text)
    MessagePlugin.success('已复制通用提示词模板，可粘贴到大模型中生成')
  } catch {
    MessagePlugin.warning('浏览器拒绝了剪贴板访问，请手动选中模板复制')
  }
}

// ---------------------------------------------------------------------------
// 保存 / 取消
// ---------------------------------------------------------------------------
const saving = ref(false)
/**
 * 第 101 轮：保存前的必需变量强校验。
 *
 * 必须拦在**落库之前**：缺 {{fields_schema}} 或 {{document_text}} 的模板会被
 * 后端幂等补插槽（EnsureFieldsSchemaSlot），但用户看不到自己写的口径到底生效没有；
 * 更糟的是缺 document_text 时整段文档不会进提示词，提取必然退化。与其静默降级，
 * 不如拦住并让用户补齐 —— 同时自动展开缺失的分类，不让用户自己去翻。
 *
 * 仅在**高级模式开启**时校验：未开高级模式不写 prompt_template，不存在该风险。
 */
function firstInvalidPromptCategory(): string {
  if (!advancedMode.value) return ''
  for (const g of groups.value) {
    // 只校验已加载完成的分类：未加载的空串不是「用户写错」，是「还没读到」
    if (!promptLoaded.value[g.name]) continue
    const tpl = String(prompts.value[g.name] || '')
    if (!tpl.trim()) continue
    if (missingPromptSlots(tpl).length > 0) return g.name
  }
  return ''
}

async function saveAll(): Promise<boolean> {
  if (saving.value) return false

  const badCat = firstInvalidPromptCategory()
  if (badCat) {
    expandedPromptCat.value = badCat
    const miss = missingPromptSlots(String(prompts.value[badCat] || '')).join(' / ')
    MessagePlugin.error(`「${badCat}」的高级 Prompt 缺少必需变量 ${miss}，已定位到该分类，请补齐后再保存`)
    return false
  }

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
      // 第 117-B12.3 轮：所属期开关变化也必须提交（后端据此持久化并同步重算）。
      const apVal = !!apPrev.value[g.name]
      const apChanged = !props.historyScope && apVal !== !!apBaseline.value[g.name]
      if (changed || apChanged) {
        await updateFleetCategory(g.id, {
          name: g.name,
          enabled: true,
          ...(changed ? { subs } : {}),
          ...(apChanged ? { accounting_period_prev_month: apVal } : {}),
        })
        if (changed) baseline.value = { ...baseline.value, [g.name]: snap }
        if (apChanged) apBaseline.value = { ...apBaseline.value, [g.name]: apVal }
      }
      // 提取规则随字段一并落库（只写用户真正打开过、且确实配置了规则的分组）
      if (loadedKeys.value[`${scope.value}|${g.name}`]) {
        const snapRule = ruleSnapOf(g.name)
        if (snapRule !== ruleBaseline.value[g.name]) {
          await saveExtractConfig(String(props.kbId || ''), {
            scope: scope.value,
            cert_type: g.name,
            fields: buildRuleFields(g.name, fields),
            // 第 100 轮：高级开关按**分类**独立落库（手风琴里可能只给某一类配了
            // 高级 Prompt，不能因为用户点过全局开关就把所有分类都标成 advanced）。
            advanced_enabled: !!advancedFlags.value[g.name] || !!promptEdited.value[g.name],
            prompt_template: prompts.value[g.name] || '',
          })
          ruleBaseline.value = { ...ruleBaseline.value, [g.name]: snapRule }
        }
      }
    }
    // 第 115 轮任务 5：胶囊顺序持久化。
    //
    // 必须在字段保存**之后**提交：sort 接口只写 fleet_categories.sort_order，
    // 若先排后存而字段保存失败，用户会看到「顺序变了但保存失败」的错乱状态。
    // 顺序未变时不发请求（一次拖拽都不做就不该产生额外 PUT）。
    if (groupOrderDirty.value && groups.value.length > 0) {
      await sortFleetCategories(scope.value, groups.value.map((g) => g.id))
      groupOrderDirty.value = false
    }
    MessagePlugin.success('设置已保存')
    emit('saved')
    emit('cards-changed')
    return true  } catch (e: any) {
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
      // 第 100 轮：三级兜底「用户值 → 中文字典 → name」。
  // 历史库 subs[].label 为空时，直接回落 name 会让抽屉整列露出 invoiceNo。
  label: String(f.label || '').trim() || invoiceFieldLabel(f.name),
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
/* ---- 第 100 轮：顶部两层布局 ----
   第一层 .ics-modebar：只有两个开关，右对齐、绝不换行、永不被胶囊挤压；
   第二层 .ics-groupbar：占满抽屉 100% 宽度，flex-wrap 自动换行。
   旧实现两者同排 nowrap + overflow-x:hidden（连滚动条都藏了），
   真机 6 个胶囊开始被裁切，10 个必然横向溢出且无法触达。 */
.ics-modebar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  /* 第 117-B12.3 轮：新增第三个开关（所属期取上月）后允许换行，
     避免窄视口下被 flex 压缩裁切。 */
  flex-wrap: wrap;
  row-gap: 6px;
  width: 100%;
  min-height: 24px;
}
.ics-groupbar {
  width: 100%;
  min-width: 0;
}
/* 第 101 轮：胶囊**单行**展示，超宽时用滚轮横向滚动（隐藏原生粗滚动条）。
   旧实现 flex-wrap: wrap 会在 6 个胶囊后换行，抽屉头部被撑成两层，
   把下方的字段表头挤下去；改成单行后头部高度恒定。 */
.ics-groups {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
  width: 100%;
  min-width: 0;
  overflow-x: auto;
  overflow-y: hidden;
  /* 第 105 轮：横向滚动到两端时不再把滚轮/触控板惯性传给抽屉。
     没有这一条时，胶囊滚到最右仍继续滚，外层抽屉会跟着上下跳 ——
     用户以为「滚胶囊把整页带跑了」。contain = 允许自身滚，但不连锁外层。 */
  overscroll-behavior-x: contain;
  overscroll-behavior-y: contain;
  scrollbar-width: none;      /* Firefox */
  -ms-overflow-style: none;   /* 旧 Edge */
  /* 第 102 轮：删除常驻左右渐隐遮罩。
     这是 mask 的 alpha 通道（不参与配色），但它是**无条件的**：
     只有 4 个胶囊、根本没溢出时，左端 12px 仍在做透明渐变，
     真机上表现为「第一个胶囊左边莫名发白」。
     溢出的可发现性交给「碰壁回弹 + 箭头/滚轮」表达，不再靠遮罩。 */

  /* 第 106 轮：**删掉常驻 will-change: transform**。
     它会让整个胶囊栏常驻独立合成层，Windows/Chromium 下子像素定位 +
     非整数缩放 → 所有胶囊文字发糊（真机肉眼可见，计算样式里 transform
     是 none 但 willChange 仍是 transform）。
     现在只在回弹动效期间由 paintBounce 动态加/摘，静止态是 auto。 */
  transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
/* 回弹过渡只在「松手」时启用：滚轮累积阶段若带过渡，位移会明显滞后于手指 */
.ics-groups.is-snapping { transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1); }
@media (prefers-reduced-motion: reduce) {
  .ics-groups { transition: none; }
}
.ics-groups::-webkit-scrollbar { display: none; }  /* Chrome / Safari */
.ics-groups .sfcf-group-tab { flex: 0 0 auto; }
/* 第 115 轮任务 5：长按拖拽态。
   unslop 约束：只允许「浅绿描边 + grabbing 光标」两项反馈，
   不引入新色值、不加阴影、不做缩放动画 —— 拖拽是工具态，不是表演态。 */
.ics-groups .sfcf-group-tab.is-dragging {
  cursor: grabbing;
  border-color: var(--td-brand-color);
  outline: 1px solid var(--td-brand-color);
  outline-offset: -1px;
}
/* 拖拽经过的目标位：左侧 2px 插入指示线（用品牌色阶，不硬编码色值）。 */
.ics-groups .sfcf-group-tab.is-drop-target::before {
  content: '';
  position: absolute;
  left: -5px;
  top: 2px;
  bottom: 2px;
  width: 2px;
  border-radius: 1px;
  background: var(--td-brand-color);
}
.ics-groups .sfcf-group-tab.is-drop-target { position: relative; }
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
.ics-switch-label { font-size: 13px; color: var(--td-text-color-secondary); }
.ics-switch-label + :deep(.t-switch) { margin-right: 8px; }
.ics-switch-label--gap { margin-left: 10px; }
/* 第 117-B12.3 轮：所属期取上月开关（modebar 内，与其它开关并排）。 */
.ics-ap-switch { display: inline-flex; align-items: center; gap: 6px; margin-right: 8px; }
.ics-ap-switch .ics-switch-label + :deep(.t-switch) { margin-right: 0; }
/* 第 117-B12.3 轮：新增分类输入行（整行宽度，含确认/取消，1280 下也完整可见）。 */
.ics-addrow {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}
.ics-addrow-input { flex: 1 1 auto; min-width: 0; }
.ics-addrow-ok, .ics-addrow-cancel { flex: 0 0 auto; }
.ics-rename-wrap { display: inline-flex; }
.ics-rename-input { width: 120px; }
/* 第 106 轮：新增分组输入框的展开动效。
   与「添加卡片」同款口径（宽度 0 → 148px + 透明度），时长 180ms 同一条缓动曲线。
   不用 transform: scaleX —— 那会把输入框文字一起横向拉伸，视觉上像被压扁。 */
.ics-rename-wrap.is-open {
  animation: ics-add-expand 0.18s cubic-bezier(0.22, 1, 0.36, 1);
}
@keyframes ics-add-expand {
  from { opacity: 0; width: 0; }
  to { opacity: 1; width: 148px; }
}
@media (prefers-reduced-motion: reduce) {
  .ics-rename-wrap.is-open { animation: none; }
}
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
/* ---- 手风琴（按分类的高级 Prompt） ---- */
.ics-accordion {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ics-acc-item {
  border: 1px solid var(--td-component-stroke, #e7e7e7);
  border-radius: 8px;
  background: var(--td-bg-color-container, #fff);
  overflow: hidden;
  &.is-open { border-color: var(--td-brand-color, #07c05f); }
}
.ics-acc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px 12px;
  border: none;
  background: transparent;
  color: var(--td-text-color-primary);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  &:hover { background: var(--td-bg-color-container-hover, #f5f7fa); }
}
.ics-acc-name { font-weight: 600; }
.ics-acc-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}
.ics-acc-dot {
  padding: 0 6px;
  height: 18px;
  line-height: 18px;
  border-radius: 9px;
  background: var(--td-warning-color-1, #fff1e9);
  color: var(--td-warning-color-7, #b25e00);
  font-size: 11px;
}
.ics-acc-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 4px 12px 12px;
}
.ics-acc-empty {
  padding: 12px;
  color: var(--td-text-color-placeholder);
  font-size: 13px;
  text-align: center;
}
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
/* 第 106 轮：`.ics-confirm-anchor` 已彻底删除 —— 那是旧实现里给「删除分组气泡」
   当锚点的 0×0 空 span，挂在组件根部导致 Popper 飘到页面左下角。
   现在气泡直接锚在每个胶囊的 × 上，不再需要任何空锚点。 */

/* ---- 第 103/110 轮：明细子字段编辑区（与主行合并为一张卡） ----
   第 110 轮重排（unslop）：
   ① 归属感 —— 主行（白）+ 面板（浅底阶）共用上方圆角与 1px 描边，
      面板自己只画左/右/下三边与一条 border-top 分割线，中间没有 6px 行距；
   ② 取消横向外扩 —— 旧实现用 `margin: 0 -11px 0 -35px` 把子行硬拽回主行网格，
      在父容器里溢出 11px（真机上看得出边框被切），且与主行之间断开；
      现在面板与主行同宽同起点，行内用自己的一列语义排布；
   ③ 消除空白 —— 旧网格照抄主行 7 列，子行没有「列宽 / 表头」两列，
      中间因此空出 116px。新网格 20 | 1.5fr | 112 | 44 | 28，控件互不打架。
   所有尺寸落 4px 栅格，颜色全部取设计令牌。 */
.ics-sub,
.ics-enum {
  /* 吃掉 .sfcf-list 的 6px 行距，让面板与主行共边（纵向闭合，不是横向外扩） */
  margin: -6px 0 0;
  padding: 12px 0 8px;
  border: 0;
  border-top: 1px solid var(--td-component-stroke);
  border-radius: 0 0 8px 8px;
  background: var(--td-bg-color-secondarycontainer, #f3f3f3);
  /* 下/左/右三边与主行的上三边拼成一个完整 1px 外框（box-shadow 不占布局） */
  box-shadow:
    0 1px 0 var(--td-component-stroke),
    -1px 0 0 var(--td-component-stroke),
    1px 0 0 var(--td-component-stroke);
}
.ics-sub-head,
.ics-enum-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 0 14px;
}
.ics-sub-title,
.ics-enum-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--td-text-color-primary);
  white-space: nowrap;
}
.ics-sub-count,
.ics-enum-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 18px;
  padding: 0 6px;
  box-sizing: border-box;
  border-radius: 9px;
  background: var(--td-bg-color-container);
  color: var(--td-text-color-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.ics-sub-add,
.ics-enum-add { flex: 0 0 auto; margin-left: auto; }
.ics-sub-add + .ics-sub-add { margin-left: 0; }
.ics-sub-list,
.ics-enum-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
}
.ics-sub-row,
.ics-enum-row {
  display: grid;
  align-items: center;
  gap: 8px;
  min-height: 32px;
  padding: 0 14px;
  border-radius: 6px;
  transition: background-color 0.15s ease;
}
/* 明细子字段：拖拽 | 名称 | 类型 | 开关 | 删除 */
.ics-sub-row { grid-template-columns: 20px minmax(0, 1.5fr) 112px 44px 28px; }
/* 枚举选项：没有类型列，名称列独占剩余空间 —— 旧实现留了 116px 的空轨道 */
.ics-enum-row { grid-template-columns: 20px minmax(0, 1fr) 44px 28px; }
.ics-sub-row:hover,
.ics-enum-row:hover { background: var(--td-bg-color-container-hover); }
.ics-sub-row.is-dragging,
.ics-enum-row.is-dragging { opacity: 0.5; }
.ics-sub-drag,
.ics-enum-drag {
  grid-column: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--td-text-color-placeholder);
  cursor: grab;
}
.ics-sub-label { grid-column: 2; min-width: 0; }
.ics-sub-type { grid-column: 3; }
.ics-sub-swcell { grid-column: 4; }
.ics-sub-del { grid-column: 5; }
.ics-enum-label { grid-column: 2; min-width: 0; }
.ics-enum-swcell { grid-column: 3; }
.ics-enum-del { grid-column: 4; }
.ics-sub-swcell,
.ics-enum-swcell {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ics-sub-del,
.ics-enum-del {
  justify-self: center;
  color: var(--td-text-color-secondary);
}
.ics-sub-del:hover,
.ics-enum-del:hover { color: var(--td-error-color); }
.ics-sub-empty,
.ics-enum-empty {
  margin-top: 8px;
  padding: 4px 14px 8px;
  font-size: 12px;
  color: var(--td-text-color-placeholder);
}

/* 第 108 轮：{{fields_schema}} 预览。原生 details，默认收起；展开后等宽字体、
   浅底、限高滚动 —— 它是一段给机器看的 JSON，不该和正文抢视觉重量。 */
.ics-schema { margin-top: 6px; }
.ics-schema-sum {
  cursor: pointer;
  font-size: 12px;
  color: var(--td-text-color-secondary);
  list-style-position: inside;
}
.ics-schema-sum:hover { color: var(--td-brand-color); }
.ics-schema-body {
  margin: 6px 0 0;
  padding: 8px 10px;
  max-height: 220px;
  overflow: auto;
  border: 1px solid var(--td-component-stroke);
  border-radius: 6px;
  background: var(--td-bg-color-secondarycontainer);
  color: var(--td-text-color-secondary);
  font-family: var(--td-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  line-height: 18px;
  white-space: pre;
}

/* ---- 第 108/110 轮：枚举选项编辑区 ----
   容器/顶栏/子行的通用规则与「明细子字段」共用上面那一组（两处必须同构，
   否则相邻两张面板一上一下立刻看得出差别）。这里只保留枚举独有的部分。 */
/* 单选 / 多选推到右侧，与「新增选项」同组：前者是字段语义，后者是列表操作。 */
.ics-enum-mode {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  height: 28px;
}
/* 分段控件：外框 28 高、外圆角 8，内部按钮圆角 = 8 − 1（描边厚度）。
   第 110 轮修复截断：旧实现里这个 flex 项默认可收缩（flex-shrink:1），
   顶栏一挤就把 t-radio-group 压窄，而组件自带 max-width:100%，
   标签因此被裁掉 1~2px 描边；同时祖先的 overflow 也会切掉外框边缘。
   这里显式禁止收缩、放开 overflow，并给按钮定高定行高。 */
.ics-enum-mode :deep(.t-radio-group) {
  height: 28px;
  padding: 0;
  border-radius: 8px;
  overflow: visible;
  flex-wrap: nowrap;
}
.ics-enum-mode :deep(.t-radio-button) {
  display: inline-flex;
  align-items: center;
  height: 28px;
  padding: 0 12px;
  box-sizing: border-box;
  font-size: 12px;
  line-height: 26px;
  overflow: visible;
}
.ics-enum-mode :deep(.t-radio-button:first-child) { border-radius: 8px 0 0 8px; }
.ics-enum-mode :deep(.t-radio-button:last-child) { border-radius: 0 8px 8px 0; }
.ics-enum-mode :deep(.t-radio-button__label) { padding: 0; }

/* 第 104 轮：「+ 新增字段」轻量文本触发位。
   克制到只有图标 + 文字 + 一条 hover 底色，不做描边大按钮 ——
   字段配置抽屉里已经有「保存」一个主操作，这里再加实心按钮会抢焦点。 */
.ics-add-field {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  padding: 4px 8px;
  border: none;
  border-radius: var(--td-radius-small, 4px);
  background: transparent;
  font-size: 13px;
  color: var(--td-text-color-secondary);
  cursor: pointer;
  transition: background-color 0.16s ease, color 0.16s ease;
}
.ics-add-field:hover {
  background: var(--td-bg-color-container-hover);
  color: var(--td-brand-color);
}
.ics-add-field:focus-visible {
  outline: 2px solid var(--td-brand-color);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .ics-add-field { transition: none; }
}
</style>
