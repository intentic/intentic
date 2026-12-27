<!-- THE COMPUTERS ON A PHONE, one line each (2026-12-27): a mark, a name and a dot, and under the name only what the computer
     wants or is doing. The tiles of a desktop's board stood four to a screen here, each saying its processor, its memory
     and its systems, which nobody away from the desk opens this for; its own screen has them under About. What does not
     answer is a list of its own under the ones that do, with how long it has been gone. -->
<script setup lang="ts">
import { BrandMark, formatAge, Icon, Row, RowGroup, toneInk } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import { boardBody, machineMark, type MachineRow, machineVerdict } from "../../../../models/sandbox/devices/deviceRows";
import { machineWork } from "../../../../models/sandbox/devices/work/deviceWork";
import { boardNews, boardShelves, lastSeenAt } from "./phoneLines";
import StateMark from "./StateMark.vue";

const t = useT();

const { machines, needle, ownSlug, readAt } = defineProps<{
    machines: readonly MachineRow[];
    /** The board's filter, lower-cased: a computer it found by a sandbox says which. */
    needle: string;
    ownSlug: string | undefined;
    readAt: number;
}>();

const lineOf = (machine: MachineRow) => {
    const verdict = machineVerdict(machine, readAt);
    const seen = lastSeenAt(machine);
    return {
        machine,
        verdict,
        mark: machineMark(machine),
        doing: machineWork(machine.key),
        news: verdict.status === `attention` ? boardNews(machine, readAt) : undefined,
        matches: boardBody(machine, needle, ownSlug, readAt).matches.join(`, `),
        gone: verdict.status === `offline` && seen !== undefined ? formatAge(seen, readAt) : undefined,
    };
};
const shelves = computed(() => {
    const { up, away } = boardShelves(machines, readAt);
    return [
        { key: `up`, label: undefined, lines: up.map(lineOf) },
        { key: `away`, label: t(`sandbox.deviceBoard.offline`), lines: away.map(lineOf) },
    ].filter((shelf) => shelf.lines.length > 0);
});
</script>

<template>
    <div class="flex flex-col gap-6">
        <RowGroup v-for="shelf in shelves" :key="shelf.key" :label="shelf.label">
            <RouterLink v-for="line in shelf.lines" :key="line.machine.key" :to="deviceRoute(line.machine.key)" class="block" data-machine-row>
                <Row interactive chevron lead="face">
                    <template #lead="{ mark }">
                        <StateMark :tone="line.verdict.variant" :pulsing="line.verdict.presence.returning">
                            <BrandMark :size="mark" :name="line.machine.label" :icon="line.mark.icon" :tint="line.mark.tint" :idle="line.verdict.status === `offline`" />
                        </StateMark>
                    </template>
                    <template #title>
                        <span class="block truncate" :class="line.verdict.status === `offline` ? `text-muted` : ``">{{ line.machine.label }}</span>
                        <span class="sr-only">{{ line.verdict.word }}</span>
                    </template>
                    <template v-if="line.doing || line.news || line.matches !== ``" #description>
                        <span v-if="line.doing" :class="toneInk(`info`, `flex min-w-0 items-center gap-1.5`)">
                            <Icon name="spinner" spin class="shrink-0" aria-hidden="true" /><span class="min-w-0 truncate">{{ line.doing }}</span>
                        </span>
                        <span v-else-if="line.news" class="flex min-w-0 items-center gap-1.5">
                            <span class="min-w-0 truncate"
                                ><template v-if="line.news.about">{{ line.news.about }} · </template
                                ><span :class="toneInk(`warning`)">{{ line.news.text }}</span></span
                            >
                            <span v-if="line.news.more > 0" class="shrink-0 tabular-nums text-subtle">+{{ line.news.more }}</span>
                        </span>
                        <span v-if="line.matches !== ``" class="block truncate">{{ line.matches }}</span>
                    </template>
                    <template v-if="line.gone" #meta>{{ line.gone }}</template>
                </Row>
            </RouterLink>
        </RowGroup>
    </div>
</template>
