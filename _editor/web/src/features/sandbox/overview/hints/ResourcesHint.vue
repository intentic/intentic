<!-- ITS SHARE OF THE COMPUTER, DRAWN: its memory and its cores against what the computer has, how much of the memory it uses
     now, and what else it was given. -->
<script setup lang="ts">
import type { DeviceSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { type EngineFacts, Icon, type IconName, Meter } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { FIGURE } from "../../../../components/explainerAtoms";
import HintCard from "../../../../components/hint/HintCard.vue";

const { row, engine, machine } = defineProps<{
    row: DeviceSandbox;
    engine: EngineFacts | undefined;
    /** The computer it runs on, as the page names it. */
    machine: string;
}>();

const t = useT();
const GIB = 1024 ** 3;
// A tenth of a GiB where it is not whole, as the row itself writes it.
const gib = (bytes: number): number => Math.round((bytes / GIB) * 10) / 10;

interface Share {
    readonly key: `memory` | `cpus`;
    readonly icon: IconName;
    readonly label: string;
    readonly value: string;
    readonly part: number;
}
const shares = computed((): Share[] => {
    const has = row.resources;
    if (has === undefined || engine === undefined) {
        return [];
    }
    const memory = has.memoryBytes ?? engine.memoryBytes;
    const cpus = has.cpus ?? engine.cpus;
    return [
        {
            key: `memory`,
            icon: `memory`,
            label: t(`ui.sandboxResourcesDialog.memory`),
            value: t(`sandbox.overviewHint.resources.memory`, { part: gib(memory), whole: gib(engine.memoryBytes) }),
            part: memory / engine.memoryBytes,
        },
        {
            key: `cpus`,
            icon: `cpu`,
            label: t(`ui.sandboxResourcesDialog.cpus`),
            value: t(`sandbox.overviewHint.resources.cpus`, { part: cpus, whole: engine.cpus }),
            part: cpus / engine.cpus,
        },
    ];
});
const facts = computed((): { icon: IconName; text: string }[] => [
    ...(row.usage?.memoryBytes === undefined
        ? []
        : [{ icon: `usage` as const, text: t(`sandbox.overviewHint.resources.inUse`, { size: gib(row.usage.memoryBytes) }) }]),
    ...(row.resources?.gpu ? [{ icon: `check` as const, text: t(`sandbox.overviewHint.resources.gpu`) }] : []),
    ...(row.resources?.privileged ? [{ icon: `unlock` as const, text: t(`sandbox.overviewHint.resources.privileged`) }] : []),
]);
</script>

<template>
    <HintCard :title="t(`sandbox.overviewHint.resources.title`, { machine })">
        <figure v-if="shares.length > 0" :class="FIGURE" class="gap-3">
            <div v-for="share in shares" :key="share.key" class="flex flex-col gap-1.5" :data-share="share.key">
                <span class="flex items-center gap-1.5 text-2xs">
                    <Icon :name="share.icon" class="shrink-0 text-subtle" aria-hidden="true" />
                    <span class="flex-1 text-muted">{{ share.label }}</span>
                    <span class="tabular-nums text-content">{{ share.value }}</span>
                </span>
                <Meter :value="share.part" size="md" />
            </div>
        </figure>
        <ul v-if="facts.length > 0" class="flex flex-col gap-1.5 text-2xs text-muted">
            <li v-for="fact in facts" :key="fact.text" class="flex items-center gap-2">
                <Icon :name="fact.icon" class="shrink-0 text-subtle" aria-hidden="true" />{{ fact.text }}
            </li>
        </ul>
    </HintCard>
</template>
