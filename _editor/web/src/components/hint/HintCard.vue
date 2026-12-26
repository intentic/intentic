<!-- The inside of a setting's hover card (Row.vue `#hint`, OverviewSettingRow.vue): one line saying what the setting comes
     to, then its drawing. Every card is this, so they read as one set; what each draws is its own. -->
<script setup lang="ts">
defineProps<{ title: string }>();
</script>

<template>
    <div class="flex flex-col gap-3 text-xs">
        <p class="m-0 font-medium text-content">{{ title }}</p>
        <slot />
    </div>
</template>
