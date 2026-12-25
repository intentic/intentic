<!-- A folder of this computer whose listing is not in yet, by name, where its files will be. -->
<script setup lang="ts">
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { onUnmounted, ref } from "vue";

const { name } = defineProps<{ name: string }>();

const t = useT();
// A wait long enough to need its reason: a big folder, or one in a WSL distro, is read for seconds the first time.
const SLOW_LOAD_MS = 4000;
const slow = ref(false);
const timer = setTimeout(() => (slow.value = true), SLOW_LOAD_MS);
onUnmounted(() => clearTimeout(timer));
</script>

<template>
    <div class="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center" role="status">
        <Icon name="spinner" spin class="text-lg text-muted" />
        <p class="text-sm text-content">{{ t(`local.localFiles.opening`, { name }) }}</p>
        <p v-if="slow" class="max-w-read-sm text-xs text-subtle">{{ t(`local.localFiles.openingSlow`) }}</p>
    </div>
</template>
