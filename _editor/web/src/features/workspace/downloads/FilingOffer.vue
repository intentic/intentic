<!-- Filing, offered over the files it would file: tried on them first, with what it would do drawn, and turned on after. -->
<script setup lang="ts">
import type { Filing } from "@intentic/sandbox-contract/schemas/filing";
import { Button, Icon, Meter, ui } from "@intentic/ui";
import { formatBytes } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import FilingPreview from "./FilingPreview.vue";
import { filingModel } from "../../../models/downloads/useFiling";

const { filing, getting, tryIt, turnOn } = defineProps<{
    filing: Filing;
    /** How far the model's download is, while it is on its way. */
    getting: string | undefined;
    // Handed in rather than emitted, for their buttons to stay pressed until they are done.
    tryIt: (own: boolean) => Promise<void>;
    turnOn: () => Promise<void>;
}>();
const emit = defineEmits<{ dismiss: []; folders: [] }>();

const t = useT();
const FOLDERS_SHOWN = 4;
const trial = computed(() => filing.trial);
const isRunning = computed(() => trial.value?.state === `running`);
const found = computed(() => (trial.value?.state === `done` ? trial.value.filed : []));
const total = computed(() => found.value.reduce((sum, { count }) => sum + count, 0));
const most = computed(() => Math.max(1, ...found.value.map(({ count }) => count)));
const rest = computed(() => {
    const { suggested = 0, left = 0 } = trial.value ?? {};
    return [suggested > 0 ? t(`downloads.filing.suggested`, { count: suggested }, suggested) : ``, left > 0 ? t(`downloads.filing.stay`, { count: left }, left) : ``]
        .filter((part) => part !== ``)
        .join(` · `);
});
// A model that could do it now, where this sandbox's own would have to be downloaded.
const other = computed(() => (filing.model.state === `missing` && filing.runsOn[0] !== undefined ? filingModel(filing.runsOn[0]) : undefined));
const model = computed(() =>
    t(filing.model.state === `missing` ? `downloads.filing.modelToGet` : `downloads.filing.modelHere`, {
        label: filing.model.label,
        size: formatBytes(filing.model.bytes),
    }),
);
</script>

<template>
    <section class="mb-1 flex flex-col gap-2 border-b border-line-subtle px-1.5 pt-1 pb-2.5" data-filing-offer :aria-busy="isRunning">
        <template v-if="isRunning && trial">
            <div class="flex items-baseline justify-between gap-3 text-xs">
                <span class="truncate text-content">{{
                    getting === undefined ? t(`downloads.filing.looking`) : t(`downloads.filing.getting`, { label: filing.model.label })
                }}</span>
                <span class="shrink-0 text-2xs text-muted tabular-nums">{{
                    getting ?? t(`downloads.filing.lookedAt`, { looked: trial.looked, of: trial.of })
                }}</span>
            </div>
            <Meter :value="getting === undefined && trial.of > 0 ? trial.looked / trial.of : undefined" :label="t(`downloads.filing.looking`)" />
        </template>
        <template v-else-if="trial?.state === `done`">
            <p class="text-xs text-content">
                {{ total === 0 ? t(`downloads.filing.foundNone`) : t(`downloads.filing.found`, { count: total, of: trial.of }, total) }}
            </p>
            <ul v-if="total > 0" class="flex flex-col gap-1 text-2xs text-muted">
                <li v-for="{ folder, count } in found.slice(0, FOLDERS_SHOWN)" :key="folder" class="flex items-center gap-2">
                    <span class="min-w-0 flex-1 truncate" :title="folder">{{ folder }}</span>
                    <Meter class="w-24" :value="count / most" />
                    <span class="w-4 text-right tabular-nums">{{ count }}</span>
                </li>
            </ul>
            <FilingPreview v-if="filing.reformat && trial.changes?.length" :changes="trial.changes" />
            <p v-if="rest" class="text-2xs text-muted">{{ rest }}</p>
            <div class="flex flex-wrap items-center gap-1">
                <Button tier="accent" size="small" :label="t(`downloads.filing.turnOn`)" @click="turnOn" />
                <Button tier="quiet" size="small" :label="t(`downloads.filing.sayFolders`)" @click="emit(`folders`)" />
                <Button tier="quiet" size="small" class="ml-auto" :label="t(`downloads.filing.notNow`)" @click="emit(`dismiss`)" />
            </div>
        </template>
        <template v-else>
            <div class="flex items-center gap-2">
                <div class="min-w-0 flex-1">
                    <p class="text-xs text-content">{{ t(`downloads.filing.offer`) }}</p>
                    <p class="text-2xs" :class="trial?.error ? `text-danger` : `text-muted`">{{ trial?.error ?? model }}</p>
                </div>
                <Button v-if="other === undefined" tier="accent" size="small" :label="t(`downloads.filing.tryIt`)" @click="tryIt(true)" />
                <button type="button" :class="ui.iconButton({ size: `sm`, round: true })" :aria-label="t(`downloads.filing.notNow`)" @click="emit(`dismiss`)">
                    <Icon name="times" class="text-2xs" />
                </button>
            </div>
            <div v-if="other !== undefined" class="flex flex-wrap items-center gap-1">
                <Button tier="accent" size="small" :label="t(`downloads.filing.tryIt`)" @click="tryIt(true)" />
                <Button tier="quiet" size="small" :label="t(`downloads.filing.use`, { label: other })" @click="tryIt(false)" />
            </div>
        </template>
    </section>
</template>
