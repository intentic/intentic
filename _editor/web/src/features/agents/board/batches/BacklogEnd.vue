<!-- What a list's pace runs to, in words that open their own editor: the hour of a daily batch, or where a run of batches ends
     (when stopped, after so many, at a moment, once a month is done). -->
<script setup lang="ts">
import type { BacklogPace, BacklogSummary, BacklogUntil } from "@intentic/sandbox-contract/schemas/backlogs";
import { ChoiceRows, instantOf, localInputOf, MomentField, Picker, TimeField, ui } from "@intentic/ui";
import { formatClock, formatMonthYear, formatWhen } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { monthAt, type UntilKind, untilKind } from "../../../../models/fleet/batches/backlogStanding";
import WordsEditor from "../../../../parts/fleet/WordsEditor.vue";

const { backlog } = defineProps<{ backlog: Pick<BacklogSummary, `pace` | `months` | `batch`> }>();
const emit = defineEmits<{ set: [pace: BacklogPace] }>();

const t = useT();
const wordsOf = (until: BacklogUntil | undefined): string => {
    switch (until?.kind) {
        case `batches`:
            return t(`agents.batches.untilBatches`, { count: until.left }, until.left);
        case `time`:
            return t(`agents.batches.untilTime`, { when: new Date(until.at).toDateString() === new Date().toDateString() ? formatClock(until.at) : formatWhen(until.at) });
        case `month`:
            return t(`agents.batches.untilMonth`, { month: formatMonthYear(monthAt(until.month)) });
        default:
            return t(`agents.batches.untilStopped`);
    }
};
const words = computed(() => {
    const { pace } = backlog;
    return pace.kind === `daily` ? t(`agents.batches.dailyAt`, { time: pace.at }) : wordsOf(pace.kind === `going` ? pace.until : undefined);
});

// The months something still waits from, oldest first, as the list is worked through.
const months = computed(() =>
    backlog.months.flatMap(({ month, waiting }) =>
        waiting > 0 ? [{ value: month, label: formatMonthYear(monthAt(month)), description: t(`agents.batches.left`, { count: waiting }) }] : [],
    ),
);
const kinds = computed(() => [
    { value: `stopped` as UntilKind, title: t(`agents.batches.endStopped`) },
    { value: `batches` as UntilKind, title: t(`agents.batches.endBatches`) },
    { value: `time` as UntilKind, title: t(`agents.batches.endTime`) },
    ...(months.value.length > 0 ? [{ value: `month` as UntilKind, title: t(`agents.batches.endMonth`) }] : []),
]);

// The answer as it is being written, taken over from the pace each time it opens.
const kind = ref<UntilKind>(`stopped`);
const batches = ref(10);
const moment = ref(``);
const month = ref<string | undefined>(undefined);
const at = ref(``);
const takeOver = (): void => {
    const { pace } = backlog;
    const until = pace.kind === `going` ? pace.until : undefined;
    kind.value = untilKind(until);
    batches.value = until?.kind === `batches` ? until.left : 10;
    // Tomorrow morning: a run is mostly left going over a night.
    moment.value = localInputOf(until?.kind === `time` ? until.at : new Date(Date.now() + 86_400_000).setHours(8, 0, 0, 0));
    month.value = until?.kind === `month` ? until.month : months.value[0]?.value;
    at.value = pace.kind === `daily` ? pace.at : ``;
};

const until = computed((): BacklogUntil | null | undefined => {
    switch (kind.value) {
        case `batches`:
            return Number.isInteger(batches.value) && batches.value >= 1 && batches.value <= 500 ? { kind: `batches`, left: batches.value } : null;
        case `time`: {
            const ends = instantOf(moment.value);
            return Number.isNaN(ends) || ends <= Date.now() ? null : { kind: `time`, at: ends };
        }
        case `month`:
            return month.value === undefined ? null : { kind: `month`, month: month.value };
        default:
            return undefined;
    }
});
// Null while what is written is no answer yet.
const next = computed((): BacklogPace | null => {
    if (backlog.pace.kind === `daily`) {
        return at.value === `` ? null : { kind: `daily`, at: at.value };
    }
    return until.value === null ? null : { kind: `going`, ...(until.value === undefined ? {} : { until: until.value }) };
});
const save = (): void => {
    if (next.value !== null) {
        emit(`set`, next.value);
    }
};
</script>

<template>
    <WordsEditor
        :words="words"
        :title="backlog.pace.kind === `daily` ? t(`agents.batches.dailyTitle`) : t(`agents.batches.endTitle`)"
        :savable="next !== null"
        panel-class="w-80"
        @opened="takeOver"
        @save="save"
    >
        <TimeField v-if="backlog.pace.kind === `daily`" v-model="at" :aria-label="t(`agents.batches.dailyTitle`)" />
        <template v-else>
            <ChoiceRows v-model="kind" :options="kinds" :label="t(`agents.batches.endTitle`)" across="never" />
            <label v-if="kind === `batches`" class="flex items-center gap-2 text-xs text-muted">
                <input v-model.number="batches" type="number" inputmode="numeric" min="1" max="500" :aria-label="t(`agents.batches.endBatches`)" :class="ui.input({ size: `sm` }, `w-20 text-right tabular-nums`)" />
                {{ t(`agents.batches.ofItems`, { count: backlog.batch }, backlog.batch) }}
            </label>
            <MomentField v-else-if="kind === `time`" v-model="moment" :min="Date.now()" time="08:00" />
            <Picker v-else-if="kind === `month`" v-model="month" :options="months" :aria-label="t(`agents.batches.endMonth`)" />
        </template>
    </WordsEditor>
</template>
