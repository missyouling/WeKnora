<template>
  <div
    class="fleet-management-container"
    @dragenter.prevent
    @dragover.prevent
    @drop.stop.prevent
  >
    <!-- 第 84 轮：统一页头（第 77 轮曾移除，导致 4 个入口切换时顶部高度/字号不一致） -->
    <StandardPageHeader title="车队管理" subtitle="车辆证照、司机档案、维保记录与车队成本管理" />
    <!-- 主界面 -->
    <div class="fleet-main">
      <div class="fleet-layout">
        <!-- 侧边栏菜单 -->
        <!-- 第 82 轮：侧边栏极简为 4 项单级入口。
             旧的「成本管理」折叠组 + 7 个二级子菜单整体下线 —— 它们现在是
             「成本管理」页里的 4 张 KPI 卡片，侧边栏不再承载第二层导航。 -->
        <div class="fleet-sidebar">
          <div v-for="item in sideItems" :key="item.key" class="fleet-side-item"
            :class="{ active: activeTab === item.key }" @click="switchTab(item.key)">
            <t-icon :name="item.icon" size="16px" /><span>{{ item.label }}</span>
          </div>
        </div>
        <!-- 内容区：12 个菜单统一三段式中台布局（KPI + 工具栏 + 列表 + 抽屉）。
             不再用 :key 强制销毁重建 —— 切菜单只换数据源与分类，避免整页闪烁与状态丢失。 -->
        <div class="fleet-content">
          <FleetRecordList :record-type="activeTab" />
        </div>
      </div>
    </div>

  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import StandardPageHeader from '@/components/business/StandardPageHeader.vue'
import { useRoute, useRouter } from 'vue-router'
import FleetRecordList from './FleetRecordList.vue'

/**
 * 第 82 轮：车队只保留 4 个单级入口。
 *
 * 轮胎管理并入「维保记录 → 轮胎更换」卡片；年检管理下线（年检已由
 * 行驶证 → 年检日期 自动联动）；成本管理改为单页 4 卡片。
 */
const sideItems = [
  { key: 'vehicle-archive', label: '车辆档案', icon: 'view-module' },
  { key: 'driver-archive', label: '司机档案', icon: 'user' },
  { key: 'maintain-archive', label: '维保记录', icon: 'tools' },
  { key: 'cost', label: '成本管理', icon: 'money' },
]

const route = useRoute()
const router = useRouter()
const validTabs = sideItems.map((i) => i.key)
const queryTab = route.query.tab as string
const activeTab = ref(validTabs.includes(queryTab) ? queryTab : 'vehicle-archive')
const switchTab = (key: string) => {
  activeTab.value = key
  router.replace({ query: { ...route.query, tab: key } })
}
</script>

<style lang="less" scoped>
.fleet-management-container {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  box-sizing: border-box;
  padding: 12px 24px 16px;
  overflow: hidden;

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

  .fleet-main {
    flex: 1;
    min-height: 0;
    display: flex;

    .fleet-layout {
      flex: 1;
      min-width: 0;
      display: flex;
      gap: 16px;
    }

    .fleet-sidebar {
      flex: 0 0 140px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      overflow-y: auto;

      .fleet-side-item {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 9px 12px;
        border-radius: 8px;
        font-size: 13px;
        color: var(--td-text-color-secondary);
        cursor: pointer;
        transition: all 0.2s;
        user-select: none;
        white-space: nowrap;

        &:hover { background: var(--td-bg-color-container-hover); color: var(--td-text-color-primary); }
        &.active { background: var(--td-brand-color-light); color: var(--td-brand-color); font-weight: 500; }
        &--sub { padding-left: 26px; font-size: 12.5px; }
      }

      .fleet-side-group {
        display: flex;
        flex-direction: column;
        gap: 2px;
        margin-top: 4px;

        .fleet-side-group-head {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 9px 12px;
          border-radius: 8px;
          font-size: 13px;
          color: var(--td-text-color-primary);
          cursor: pointer;
          user-select: none;
          font-weight: 500;

          .fleet-side-group-arrow { margin-left: auto; color: var(--td-text-color-placeholder); }
        }

        .fleet-side-group-items {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
      }
    }

    .fleet-content {
      flex: 1;
      min-width: 0;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
  }
}
.side-group-enter-active, .side-group-leave-active { transition: opacity .15s ease; }
.side-group-enter-from, .side-group-leave-to { opacity: 0; }
</style>
