<script setup lang="ts">
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import { Button, meterSwatch } from "@intentic/ui";
import { useNow } from "@intentic/ui/async";
import { timeAgo } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, inject, ref } from "vue";
import { agentDisplayTitle, agentStandingMeta } from "../../../models/agent-status/agentStatus-meta";
import { useAgents } from "../../../models/fleet/useAgents";
import { showById } from "../../../models/fleet/useAgents-actions";
import { CARD_METRICS_KEY } from "../../../models/sandbox/liveMetrics";
import EaterRows from "./EaterRows.vue";
import { allUse, type EaterFace, whatUses, whoUses } from "./resourceEaters";
import ResourceGauge from "./ResourceGauge.vue";
import { type ResourceKey, useSandboxReadout } from "./sandboxFigures";
import { useDiskEaters } from "./useDiskEaters";

// WHAT IS EATING THE SANDBOX, the popover the board's metrics open (2026-12-27). Until then it was the gauges, five other
// figures and two lists of bars, each in a column of its own width, so half of it was blank, and nothing said which
// figure belonged to which resource or which of them was the answer. Now three tiles across the top say how full each
// thing that runs out is, and pick which one the rest is about: under them its own figures, as a legend of its bar, then
// who uses it beside what kind of work that is (for the disk, what fills it beside what could go), heaviest first. It opens
// on whatever is short, since that is what the reader pressed; on the memory while nothing is, as the first to run out.

const t = useT();

const props = defineProps<{
    metrics: SandboxMetrics;
}>();
// A press that takes the reader to a page this panel would lie over: a session's chat opens beside the board, the disk's
// pages in its place.
const emit = defineEmits<{ leave: [] }>();

const cards = inject(CARD_METRICS_KEY, undefined);
const disk = useDiskEaters();
const readout = useSandboxReadout(
    () => props.metrics,
    () => disk.freeableBytes.value,
);

const worst = readout.value.strains[0]?.key;
const picked = ref<ResourceKey>(worst === undefined ? `memory` : worst === `daemon` ? `cpu` : worst);
const gauge = computed(() => readout.value.gauges.find((each) => each.key === picked.value));

// A row as its card names it: a run by its name, a conversation by its title and how it stands, so one that finished and
// still holds memory is seen at once, and one the board carries no card for (archived, another reader's) by its id.
const { agentById } = useAgents();
const faceOf = (key: string): EaterFace => {
    const run = cards?.value?.runs.get(key);
    if (run !== undefined) {
        return { icon: `sitemap`, label: run.title };
    }
    const agent = agentById(key);
    if (agent === undefined) {
        return { icon: `comments`, label: key };
    }
    const { icon, spin, class: ink } = agentStandingMeta(agent);
    return { icon, ink, label: agentDisplayTitle(agent), ...(spin === true ? { spin } : {}) };
};
// A run's row opens one of its steps' chats, a run having none of its own.
const open = (key: string): void => {
    const id = cards?.value?.runs.get(key)?.opens ?? key;
    const agent = agentById(id);
    showById(id, agent === undefined ? undefined : agentDisplayTitle(agent));
};

const openDisk = (key: string): void => {
    disk.open(key);
    emit(`leave`);
};
const cleanUp = (): void => {
    disk.toCard();
    emit(`leave`);
};

const ranking = computed(() => (picked.value === `disk` ? undefined : picked.value));
const who = computed(() => (ranking.value === undefined ? undefined : whoUses(t, props.metrics, cards?.value, faceOf, ranking.value)));
const what = computed(() => (ranking.value === undefined ? undefined : whatUses(t, props.metrics, ranking.value)));

const clearable = computed(() => (disk.freeable.value?.rows.length ?? 0) > 0);
const now = useNow(() => disk.measuredAt.value !== undefined, 60_000);
const measured = computed(() =>
    disk.scanning.value
        ? t(`sandbox.sandboxStorageCard.measuring`)
        : disk.measuredAt.value === undefined
          ? undefined
          : t(`sandbox.sandboxStorageCard.measured`, { when: timeAgo(disk.measuredAt.value, { now: now.value, days: true }) }),
);
</script>

<template>
    <div class="@container flex flex-col gap-3">
        <div role="group" :aria-label="t(`agents.liveMetrics.sandboxLabel`)" data-section="gauges" class="grid auto-cols-fr grid-flow-col gap-1">
            <ResourceGauge v-for="each in readout.gauges" :key="each.key" :gauge="each" :picked="each.key === picked" @pick="picked = each.key" />
        </div>

        <!-- The picked bar read out, stretch by stretch, then what else is known of it. -->
        <dl data-section="facts" class="flex flex-wrap items-center gap-x-5 gap-y-1 px-2.5 text-2xs">
            <div v-for="fact in gauge?.facts ?? []" :key="fact.key" :data-fact="fact.key" class="flex items-center gap-1.5" v-tooltip.top="fact.hint">
                <dt class="flex items-center gap-1.5 text-muted">
                    <span
                        v-if="fact.stretch !== undefined"
                        class="size-2 shrink-0 rounded-2xs"
                        :class="meterSwatch(gauge?.warn ? `warning` : `accent`, fact.stretch)"
                    />{{ fact.label }}
                </dt>
                <dd class="tabular-nums" :class="fact.warn ? `text-warning` : `text-content`">{{ fact.value }}</dd>
            </div>
        </dl>

        <!-- Two readings of the same use, side by side where there is room for both. -->
        <div
            v-if="who !== undefined"
            :key="picked"
            class="grid items-start gap-x-4 gap-y-4"
            :class="what === undefined ? `` : `@xl:grid-cols-[3fr_2fr]`"
        >
            <EaterRows
                data-section="sessions"
                :label="t(`agents.liveMetrics.sessionsLabel`)"
                :sum="allUse(t, metrics, picked === `cpu` ? `cpu` : `memory`)"
                :sum-tip="t(`agents.liveMetrics.totalNote`)"
                :list="who"
                @open="open"
            />
            <EaterRows
                v-if="what !== undefined"
                data-section="roles"
                :label="t(`agents.liveMetrics.rolesLabel`)"
                :sum="picked === `cpu` ? t(`agents.liveMetrics.coresUnit`) : undefined"
                :list="what"
            />
        </div>
        <div
            v-else-if="disk.fills.value !== undefined && disk.freeable.value !== undefined"
            class="grid items-start gap-x-4 gap-y-4 @xl:grid-cols-[3fr_2fr]"
        >
            <EaterRows
                data-section="disk"
                :label="t(`agents.liveMetrics.diskFillsLabel`)"
                :sum="measured"
                :list="disk.fills.value"
                @open="openDisk"
            />
            <div class="flex min-w-0 flex-col gap-2">
                <EaterRows
                    v-if="clearable"
                    data-section="freeable"
                    :label="t(`sandbox.diskMap.freeable`)"
                    :list="disk.freeable.value"
                    @open="openDisk"
                />
                <p v-else class="px-2.5 text-xs text-muted">{{ t(`sandbox.diskReclaim.nothing`) }}</p>
                <div class="flex flex-wrap gap-2 px-2.5">
                    <Button v-if="clearable" size="small" tier="boring" :label="t(`sandbox.diskReclaim.cleanUp`)" @click="cleanUp" />
                    <Button
                        size="small"
                        tier="quiet"
                        :label="t(`sandbox.sandboxStorageCard.scanAgain`)"
                        :disabled="disk.scanning.value"
                        @click="disk.scan"
                    />
                </div>
            </div>
        </div>
        <!-- Never measured. A reader below the Disk card's own floor is told how full it is and no more. -->
        <div v-else-if="disk.available.value" class="flex flex-wrap items-center gap-3 px-2.5 pb-1 text-xs text-muted">
            <span class="min-w-0 flex-1">{{
                disk.scanning.value ? t(`sandbox.sandboxStorageCard.firstScan`) : t(`sandbox.sandboxStorageCard.intro`)
            }}</span>
            <Button
                size="small"
                tier="accent"
                :label="t(`sandbox.sandboxStorageCard.scan`)"
                :loading="disk.scanning.value"
                :disabled="disk.scanning.value"
                @click="disk.scan"
            />
        </div>
    </div>
</template>
