<script setup lang="ts">
import type { IntenticOsScanner, IntenticOsScanSource } from "@intentic/sandbox-contract/schemas/intentic-os-scanners";
import { Button, Picker, SegmentedControl } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { bedOf, dpisOf, howOn } from "./scannerCard";
import { how, scanEnded, scanNow, stopScan, table } from "./scanners";

// HOW A SCANNER IS TO SCAN, under its row: where the paper is, where there is more than one place for it; in colour or not; the
// paper's size and how fine; and the press that scans, which stops it while it does. Each page shows up with the others
// under the scanners (ScannedPages.vue).

const t = useT();
const { can } = defineProps<{ can: IntenticOsScanner }>();

const bed = computed(() => bedOf(can, how.value.source));
const sources = computed(() => can.sources.map(({ id }) => ({ value: id, label: t(`desktop.os.scanners.source.${id}`) })));
const colors = computed(() => [
    { value: `color`, label: t(`desktop.os.scanners.color`) },
    { value: `gray`, label: t(`desktop.os.scanners.gray`) },
]);
const papers = computed(() => (bed.value?.papers ?? []).map(({ id, name }) => ({ value: id, label: name })));
const dpis = computed(() => (bed.value === undefined ? [] : dpisOf(bed.value)).map((dpi) => ({ value: String(dpi), label: t(`desktop.os.scanners.dpi`, { count: dpi }) })));

const pickSource = (source: IntenticOsScanSource): void => {
    how.value = howOn(can, source, how.value);
};
const scanning = computed(() => table.value.scanning);
/** One page more for what lies there already. */
const more = computed(() => table.value.pages.length > 0 && table.value.saved.length === 0);
const ended = computed(() => {
    const { problem = null, reason = null } = scanEnded.value ?? {};
    return problem === null ? undefined : { said: t(`desktop.os.scanners.problem.${problem}`), reason };
});
</script>

<template>
    <div class="flex flex-col gap-3 pb-1" data-scan-form>
        <div class="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-6 gap-y-2 text-xs" :class="scanning && `pointer-events-none opacity-60`" :inert="scanning">
            <template v-if="sources.length > 1">
                <span class="text-muted">{{ t(`desktop.os.scanners.from`) }}</span>
                <SegmentedControl class="justify-self-start" wrap :options="sources" :model-value="how.source" @update:model-value="pickSource" />
            </template>
            <template v-if="bed?.color && bed.gray">
                <span class="text-muted">{{ t(`desktop.os.scanners.colors`) }}</span>
                <SegmentedControl
                    class="justify-self-start"
                    :options="colors"
                    :model-value="how.color ? `color` : `gray`"
                    @update:model-value="(value) => (how = { ...how, color: value === `color` })"
                />
            </template>
            <template v-if="papers.length > 1">
                <span class="text-muted">{{ t(`desktop.os.scanners.paper`) }}</span>
                <Picker
                    class="-ms-1.5 justify-self-start"
                    variant="ghost"
                    :options="papers"
                    :model-value="how.paper"
                    :aria-label="t(`desktop.os.scanners.paper`)"
                    :header="t(`desktop.os.scanners.paper`)"
                    @update:model-value="(paper) => paper !== undefined && (how = { ...how, paper })"
                />
            </template>
            <template v-if="dpis.length > 1">
                <span class="text-muted">{{ t(`desktop.os.scanners.resolution`) }}</span>
                <Picker
                    class="-ms-1.5 justify-self-start"
                    variant="ghost"
                    :options="dpis"
                    :model-value="String(how.dpi)"
                    :aria-label="t(`desktop.os.scanners.resolution`)"
                    :header="t(`desktop.os.scanners.resolution`)"
                    @update:model-value="(dpi) => dpi !== undefined && (how = { ...how, dpi: Number(dpi) })"
                />
            </template>
        </div>
        <div class="flex min-h-7 items-center gap-3">
            <Button v-if="scanning" size="small" tier="boring" :label="t(`desktop.os.scanners.stop`)" @click="stopScan" />
            <Button v-else size="small" tier="accent" :label="t(more ? `desktop.os.scanners.more` : `desktop.os.scanners.start`)" @click="scanNow" />
            <span v-if="scanning" class="flex items-center gap-1.5 text-2xs text-subtle" role="status">
                <Icon name="spinner" spin aria-hidden="true" />{{ t(`desktop.os.scanners.scanning`) }}
            </span>
            <p v-else-if="ended" class="min-w-0 text-2xs text-pretty text-warning" role="status">
                {{ ended.said }}<span v-if="ended.reason" class="block font-mono break-words">{{ ended.reason }}</span>
            </p>
        </div>
    </div>
</template>
