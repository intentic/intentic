<script setup lang="ts">
import { localModelGb } from "@intentic/capability-catalog";
import type { LocalModelFitResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { Meter, RowGroup, ui } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import type { MenuItem } from "primevue/menuitem";
import { computed, ref } from "vue";
import { useCapabilities } from "../../../../models/capabilities/useCapabilities";
import { useOperation } from "../../../../workbench/operations/operations";
import ConnectionRow from "../rows/ConnectionRow.vue";
import RowMore from "../rows/RowMore.vue";
import SpeechModelRows from "../speech/SpeechModelRows.vue";
import { entryRunning, laneRungs, roomFor } from "./localRungs";
import MemoryExplainer from "./MemoryExplainer.vue";
import { type DiscardAsk, MODEL_DISCARD } from "./modelDiscard";
import ModelDiscard from "./ModelDiscard.vue";

// WHAT LOCAL MODELS TAKE, the panel's Advanced half: the machine's memory with each model set into it at its size, then the
// files on its disk that no row above stands for, each with the way to give it back: a download nothing uses, and what the
// sandbox hears and speaks with, fetched by whatever first needed it and set up nowhere.

const t = useT();

const { fit } = defineProps<{ fit: LocalModelFitResponse }>();

const { capabilities } = useCapabilities();
const installedFor = (model: string) => entryRunning(capabilities.value ?? [], model);

const rungs = computed(() => {
    const { coding, decisions } = laneRungs(fit, installedFor);
    return [...coding, ...decisions];
});

// One bar for the whole of the memory: what everything else holds, each model at what it takes (solid while it runs), and
// the rest is free. A model that would not fit is seen not to.
const memory = computed(() => {
    const room = roomFor(fit);
    const total = localModelGb(fit.memoryBytes);
    if (room === undefined) {
        return { line: total, parts: undefined };
    }
    const share = (bytes: number): string => `${Math.min(100, (bytes / Math.max(1, fit.memoryBytes)) * 100)}%`;
    const others = Math.max(0, fit.memoryBytes - room);
    const models = rungs.value.flatMap(({ model, label, memoryBytes, stage }) =>
        memoryBytes === undefined ? [] : [{ key: model, label, bytes: memoryBytes, running: stage.kind === `ready` }],
    );
    const free = Math.max(0, room - models.reduce((sum, { running, bytes }) => (running ? sum + bytes : sum), 0));
    return {
        line: `${t(`connect.localModelLane.memoryFree`, { free: localModelGb(free) })} ${t(`connect.localModelLane.memoryOf`, { memory: total })}`,
        parts: [
            { key: ``, label: t(`connect.localStorage.inUse`), size: localModelGb(others), width: share(others), fill: `bg-content/35` },
            ...models.map(({ key, label, bytes, running }) => ({
                key,
                label,
                size: localModelGb(bytes),
                width: share(bytes),
                fill: running ? `bg-primary-600` : `bg-primary-600/50`,
            })),
        ],
    };
});

// Downloads no entry runs on and no row above stands for: only their disk is left to give back.
const leftovers = computed(() => {
    const listed = new Set(rungs.value.map(({ model }) => model));
    return [...fit.options, ...(fit.decisions ?? [])].filter((option) => option.held && !listed.has(option.model) && installedFor(option.model) === undefined);
});

const discarding = useOperation<void>(MODEL_DISCARD);
const isGoing = (model: string): boolean => discarding.busy.value && discarding.operation.value?.tag === model;
const refusalFor = (model: string): string | undefined =>
    discarding.operation.value?.tag === model ? (discarding.failure.value?.detail ?? discarding.failure.value?.title) : undefined;

const asked = ref<DiscardAsk>();
const moreOf = (ask: DiscardAsk): MenuItem[] => [
    { label: t(`connect.localModelLane.deleteDownload`), icon: `trash`, danger: true, disabled: discarding.busy.value, command: () => (asked.value = ask) },
];
</script>

<template>
    <RowGroup :label="t(`connect.localStorage.title`)" data-local-group="storage">
        <template #info><MemoryExplainer :label="t(`sandbox.dataProtection.about`, { name: t(`connect.localStorage.title`) })" /></template>

        <ConnectionRow density="compact" icon="memory" state="connected" :title="t(`connect.localModelLane.memory`)" :status="memory.line" indent data-local-memory>
            <template v-if="memory.parts" #below>
                <div class="flex flex-col gap-2 px-[calc(0.25rem+1px)]">
                    <!-- The bar repeats the figures printed under it, so a screen reader is given those. -->
                    <Meter size="md" :value="undefined" data-local-memory-bar>
                        <span class="absolute inset-0 flex gap-px">
                            <span v-for="part in memory.parts" :key="part.key" class="h-full shrink-0" :class="part.fill" :style="{ width: part.width }" />
                        </span>
                    </Meter>
                    <ul class="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-2xs text-muted">
                        <li v-for="part in memory.parts" :key="part.key" class="flex items-center gap-1.5">
                            <span :class="ui.dot({ size: `md` }, part.fill)" aria-hidden="true" />{{ part.label }}
                            <span class="tabular-nums text-content">{{ part.size }}</span>
                        </li>
                    </ul>
                </div>
            </template>
        </ConnectionRow>

        <ConnectionRow
            v-for="left in leftovers"
            :key="left.model"
            density="compact"
            icon="download"
            state="missing"
            :title="left.label"
            :status="localModelGb(left.weightsBytes)"
            :data-local-leftover="left.model"
            indent
        >
            <template #facts>{{ t(`connect.localStorage.notInUse`) }}</template>
            <template #control>
                <RowMore :items="moreOf({ model: left.model, label: left.label, size: localModelGb(left.weightsBytes), entry: undefined })" :name="left.label" :busy="isGoing(left.model)" />
            </template>
            <template v-if="refusalFor(left.model)" #below>
                <p class="px-[calc(0.25rem+1px)] text-2xs text-danger">{{ refusalFor(left.model) }}</p>
            </template>
        </ConnectionRow>

        <SpeechModelRows />

        <ModelDiscard v-model="asked" />
    </RowGroup>
</template>
