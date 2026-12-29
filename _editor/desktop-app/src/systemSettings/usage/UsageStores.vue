<script setup lang="ts">
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { Meter, RowGroup, RowNote } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { nameOfMoment } from "./usageWords";

// WHAT FILLS THE DISK, under who read and wrote it: how full it is, then what Docker keeps on it, the largest first. The
// system reads it about once an hour, so it says of when it is.

const t = useT();
const { stores, now, isShort } = defineProps<{ stores: NonNullable<IntenticOsUsage[`stores`]>; now: number; isShort: boolean }>();

const used = computed(() => Math.max(0, stores.total - stores.free));
const lines = computed(() => {
    const kept = ([`images`, `buildCache`, `containers`, `logs`] as const).map((key) => ({ key, bytes: stores[key] }));
    const rest = used.value - kept.reduce((sum, { bytes }) => sum + bytes, 0);
    return [...kept, { key: `rest` as const, bytes: Math.max(0, rest) }].filter(({ bytes }) => bytes > 0).sort((one, other) => other.bytes - one.bytes);
});
</script>

<template>
    <RowGroup :label="t(`desktop.os.usage.store.title`)">
        <template #actions>
            <span class="text-2xs text-subtle">{{ nameOfMoment(t, stores.at, now) }}</span>
        </template>
        <RowNote variant="block">
            <Meter size="md" :value="used / Math.max(1, stores.total)" :tone="isShort ? `warning` : `accent`" />
            <p class="mt-2 flex justify-between text-xs tabular-nums">
                <span>{{ t(`desktop.os.usage.usedOf`, { used: formatBytes(used), total: formatBytes(stores.total) }) }}</span>
                <span :class="isShort ? `text-warning` : `text-muted`">{{ t(`desktop.os.usage.isFree`, { free: formatBytes(stores.free) }) }}</span>
            </p>
            <dl class="mt-3 flex flex-col gap-1 text-xs">
                <div v-for="{ key, bytes } in lines" :key="key" class="flex justify-between gap-4" :data-store="key">
                    <dt class="text-muted">{{ t(`desktop.os.usage.store.${key}`) }}</dt>
                    <dd class="tabular-nums">{{ formatBytes(bytes) }}</dd>
                </div>
            </dl>
        </RowNote>
    </RowGroup>
</template>
