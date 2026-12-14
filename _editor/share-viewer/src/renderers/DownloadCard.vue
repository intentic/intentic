<script setup lang="ts">
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import PrimaryButton from "../components/PrimaryButton.vue";

// A file this page has no view for: what it is, and the one thing to do with it.
const { name, type, size } = defineProps<{ name: string; type: string; size: number }>();
defineEmits<{ download: [] }>();
const t = useT();
</script>

<template>
    <section class="mx-auto flex min-h-full w-full max-w-sm flex-col items-center justify-center gap-4 px-6 py-10 text-center">
        <Icon name="file" class="text-4xl text-subtle" />
        <div class="flex max-w-full flex-col gap-1">
            <p class="text-sm font-medium break-all text-content">{{ name }}</p>
            <p class="text-xs text-subtle tabular-nums">{{ type ? `${type}, ${formatBytes(size)}` : formatBytes(size) }}</p>
        </div>
        <PrimaryButton @click="$emit(`download`)">
            <Icon name="download" />
            {{ t(`viewer.bar.download`) }}
        </PrimaryButton>
    </section>
</template>
