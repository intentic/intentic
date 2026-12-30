<script setup lang="ts">
import type { ResultTally } from "@intentic/sandbox-contract/schemas/results";
import type { SkillSummary } from "@intentic/sandbox-contract/schemas/settings";
import { Button, formatPercent, Meter } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";

// Whether the skill helps, by holding it out of half the conversations that reach for it: started here, drawn as two bars
// that fill while it runs, and as the two shares that were right the first time once both are full.

const t = useT();

const { skill, disabled } = defineProps<{ skill: SkillSummary; disabled: boolean }>();

const emit = defineEmits<{ test: [on: boolean] }>();

const trial = computed(() => skill.trial);
const running = computed(() => trial.value?.outcome === `running`);

const verdict = computed(() => {
    switch (trial.value?.outcome) {
        case `helps`:
            return { words: t(`sandbox.results.helps`), tone: `text-success` };
        case `hurts`:
            return { words: t(`sandbox.results.hurts`), tone: `text-warning` };
        case `same`:
            return { words: t(`sandbox.results.same`), tone: `text-content` };
        default:
            return undefined;
    }
});

const shareOf = ({ right, judged }: ResultTally): number => (judged === 0 ? 0 : right / judged);

const sides = computed(() => {
    const read = trial.value;
    if (read === undefined) {
        return [];
    }
    const drawn = (label: string, tally: ResultTally, tone: `accent` | `muted`) => ({
        label,
        tone,
        value: running.value ? Math.min(1, tally.judged / read.side) : shareOf(tally),
        figure: running.value ? String(Math.min(tally.judged, read.side)) : formatPercent(shareOf(tally) * 100, 0),
    });
    return [drawn(t(`sandbox.results.withIt`), read.with, `accent`), drawn(t(`sandbox.results.without`), read.without, `muted`)];
});

const signed = (points: number): string => (points > 0 ? `+${points}` : `${points}`);
const foot = computed(() => {
    const read = trial.value;
    if (read === undefined) {
        return t(`sandbox.results.testMeans`);
    }
    return read.difference === undefined
        ? t(`sandbox.results.waitsFor`, { count: read.side })
        : t(`sandbox.results.points`, { points: signed(read.difference.points), low: signed(read.difference.low), high: signed(read.difference.high) });
});
</script>

<template>
    <div class="flex min-w-0 flex-col gap-1.5">
        <span v-if="verdict !== undefined" :class="verdict.tone">{{ verdict.words }}</span>
        <div v-if="sides.length > 0" class="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-1 text-xs">
            <template v-for="side in sides" :key="side.label">
                <span class="text-muted">{{ side.label }}</span>
                <Meter :value="side.value" :tone="side.tone" />
                <span class="text-right text-content tabular-nums">{{ side.figure }}</span>
            </template>
        </div>
        <Button
            v-if="trial === undefined"
            size="small"
            tier="boring"
            class="self-start"
            :label="t(`sandbox.results.startTest`)"
            :disabled="disabled"
            @click="emit(`test`, true)"
        />
        <span class="text-xs text-muted">{{ foot }}</span>
        <Button
            v-if="trial !== undefined"
            size="small"
            tier="quiet"
            class="-ml-3 self-start"
            :label="running ? t(`sandbox.results.stopTest`) : t(`sandbox.results.testAgain`)"
            :disabled="disabled"
            @click="emit(`test`, !running)"
        />
    </div>
</template>
