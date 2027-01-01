<template>
  <span class="block text-xs text-gray-600 dark:text-gray-400">
    <span class="font-semibold text-gray-900 dark:text-white">{{ rule.groupId }}</span> {{ rule.ruleId }}
  </span>
  <span class="block">{{ rule.title }}</span>
</template>

<script setup lang="ts">
defineProps<{ rule: { groupId: string; ruleId: string; title: string } }>();
</script>
