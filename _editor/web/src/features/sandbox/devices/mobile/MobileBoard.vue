<!-- THE COMPUTERS ON A PHONE, one line each (2026-12-27): a mark, a name and a dot, and under the name only what the computer
     wants or is doing, in the words of a desktop's tile (board/computerLine.ts). What does not answer
     is a list of its own under the ones that do, with how long it has been gone. -->
<script setup lang="ts">
import { BrandMark, Row, RowGroup } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { deviceRoute } from "../../../../models/sandbox/devices/deviceLinks";
import type { MachineRow } from "../../../../models/sandbox/devices/deviceRows";
import { computerLine, hasWords } from "../board/computerLine";
import ComputerWords from "../board/ComputerWords.vue";
import StateMark from "../StateMark.vue";
import { boardShelves } from "./phoneLines";

const t = useT();

const { machines, needle, ownSlug, readAt } = defineProps<{
    machines: readonly MachineRow[];
    /** The board's filter, lower-cased: a computer it found by a sandbox says which. */
    needle: string;
    ownSlug: string | undefined;
    readAt: number;
}>();

const lineOf = (machine: MachineRow) => computerLine(machine, needle, ownSlug, readAt);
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
                            <BrandMark
                                :size="mark"
                                :name="line.machine.label"
                                :icon="line.mark.icon"
                                :tint="line.mark.tint"
                                :idle="line.verdict.status === `offline`"
                            />
                        </StateMark>
                    </template>
                    <template #title>
                        <span class="block truncate" :class="line.verdict.status === `offline` ? `text-muted` : ``">{{ line.machine.label }}</span>
                        <span class="sr-only">{{ line.verdict.word }}</span>
                    </template>
                    <template v-if="hasWords(line)" #description><ComputerWords :line="line" /></template>
                    <template v-if="line.gone" #meta>{{ line.gone }}</template>
                </Row>
            </RouterLink>
        </RowGroup>
    </div>
</template>
