<!--
  标准页头（第 84 轮）。

  唯一视觉基准 = `发票管理` 顶部：
    主标题 20px / 600 / 主文本色，下留 6px；
    副标题 14px / 次级文本色，单行紧凑。

  为什么抽出来：能耗 / 车队 / 人事 / 发票 四个顶层入口此前各自实现页头，
  字号（18/20/22）、间距（4/6/8）、副标题有无各不相同 —— 切换模块时标题
  会「跳一下」。统一到本组件后，4 个入口的顶部视觉完全一致。

  用法：
    <StandardPageHeader title="能耗管理" subtitle="账单归档、水电气核算与费用清单管理" />
  需要右侧操作位时用 #extra 插槽（不传则纯标题，不占右侧空间）。
-->
<template>
  <div class="standard-page-header" data-page-header>
    <div class="sph-title-wrap">
      <h2 class="sph-title">{{ title }}</h2>
      <p v-if="subtitle" class="sph-subtitle">{{ subtitle }}</p>
    </div>
    <div v-if="$slots.extra" class="sph-extra">
      <slot name="extra" />
    </div>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  /** 主标题（必填）。 */
  title: string
  /** 副标题（单行；留空则不渲染，避免出现空行留白）。 */
  subtitle?: string
}>(), {
  subtitle: '',
})
</script>

<style scoped>
.standard-page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  /* 与发票页原有 .header 完全一致：下方 16px 是工具栏前的呼吸位 */
  margin-bottom: 16px;
}

.sph-title {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--td-text-color-primary);
  margin: 0 0 6px 0;
}

.sph-subtitle {
  font-size: 14px;
  line-height: 1.4;
  color: var(--td-text-color-secondary);
  margin: 0;
}

.sph-extra {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}
</style>
