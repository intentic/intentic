<script setup lang="ts">
import type { IntenticOsUsage } from "@intentic/sandbox-contract/schemas/intentic-os-usage";
import { LineChart, RowGroup, RowNote, SegmentedControl } from "@intentic/ui";
import { usePollWhile } from "@intentic/ui/async";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, shallowRef, watch } from "vue";
import { listed } from "../device/intenticOs/screen/sandboxWindows";
import { loadUsage, type Span, span, SPANS, usage, usageError } from "../device/intenticOs/usage/usage";
import { drawingOf } from "../device/intenticOs/usage/usageChart";
import { type Measure, measuresHere, rowsOf } from "../device/intenticOs/usage/usageMeasures";
import { wholeOf } from "../device/intenticOs/usage/usageSums";
import { type Trouble, troublesOf } from "../device/intenticOs/usage/usageTroubles";
import { followOnScreen, onScreen } from "../onScreen";
import SettingFailure from "./SettingFailure.vue";
import UsageFacts from "./usage/UsageFacts.vue";
import UsageFigures from "./usage/UsageFigures.vue";
import UsageList from "./usage/UsageList.vue";
import UsageLooks from "./usage/UsageLooks.vue";
import UsageRecord from "./usage/UsageRecord.vue";
import UsageStores from "./usage/UsageStores.vue";
import UsageVerdict from "./usage/UsageVerdict.vue";
import { factsOf, headlineOf, nameOfCard, nameOfRow, nameOfStep } from "./usage/usageWords";

// WHAT USES THIS COMPUTER, and whether something is wrong with it: one line that says so, a figure for each thing that can
// be used up, and for the one picked its curve over the time shown and who used it, heaviest first. Then the moments the
// system looked closer at, and last where all of this is kept.

const t = useT();

onMounted(followOnScreen);
watch(span, () => void loadUsage());
// allow(product-polling): the last hour is watched as it goes, only while it is what is shown and somebody can see it; ic answers from counters it keeps anyway
usePollWhile(() => span.value === `hour` && usage.value?.telemetry !== `off`, {
    everyMs: 10_000,
    check: () => loadUsage(),
    immediate: false,
    visible: onScreen,
});

/** What is drawn: the time picked, and until that is read the one before it, fainter. */
const shown = shallowRef<{ readonly span: Span; readonly usage: IntenticOsUsage } | undefined>(undefined);
watch(usage, (next) => (shown.value = next === undefined ? shown.value : { span: span.value, usage: next }), { immediate: true });
const isReading = computed(() => shown.value !== undefined && shown.value.span !== span.value);
const steps = computed(() => shown.value?.usage.steps ?? []);
const whole = computed(() => (shown.value?.usage.telemetry === `off` ? undefined : wholeOf(steps.value)));

// ic knows a sandbox by its slug, the app by the name its owner gave it.
const names = computed(() => {
    const bySlug = new Map(listed.value.map(({ slug, name }) => [slug, name?.trim()]));
    return Object.fromEntries(Object.entries(shown.value?.usage.names ?? {}).map(([part, slug]) => [part, bySlug.get(slug) || slug]));
});

const picked = ref<Measure>(`processor`);
const here = computed(() => (whole.value === undefined ? [] : measuresHere(whole.value)));
/** A graphics card or a battery taken away since it was picked gives way. */
const measure = computed(() => (here.value.includes(picked.value) ? picked.value : `processor`));

const troubles = computed(() => (whole.value === undefined || shown.value === undefined ? [] : troublesOf(shown.value.usage, whole.value)));
const MEASURE_OF: Readonly<Record<Exclude<Trouble[`kind`], `unexplained` | `looked`>, Measure>> = {
    memory: `memory`,
    memoryWaits: `memory`,
    disk: `disk`,
    heat: `processor`,
    processor: `processor`,
};
const short = computed(() => new Set(troubles.value.flatMap(({ kind }) => (kind === `unexplained` || kind === `looked` ? [] : [MEASURE_OF[kind]]))));
const isStray = computed(() => troubles.value.some((trouble) => trouble.kind === `unexplained` && (measure.value === `processor` || measure.value === `memory`) && trouble[measure.value] !== undefined));
const figures = computed(() =>
    whole.value === undefined ? [] : here.value.map((each) => ({ measure: each, value: headlineOf(each, whole.value!), isShort: short.value.has(each) })),
);

const rows = computed(() => (whole.value === undefined ? [] : rowsOf(whole.value, steps.value, measure.value, names.value)));
const open = ref<string | undefined>(undefined);
const openRow = computed(() => rows.value.find((row) => row.key === open.value));
const drawing = computed(() =>
    drawingOf(
        steps.value,
        measure.value,
        { total: t(`desktop.os.usage.total`), cardOf: nameOfCard },
        openRow.value === undefined
            ? undefined
            : {
                  name: nameOfRow(t, openRow.value, measure.value, rows.value.some((row) => row.family === `sandbox`)),
                  parts: new Set(openRow.value.family === `unexplained` ? [`unexplained`] : openRow.value.parts.map(({ part }) => part)),
              },
    ),
);
const places = computed(() => steps.value.map((step) => nameOfStep(shown.value?.span ?? span.value, step)));

const spans = computed(() => (Object.keys(SPANS) as Span[]).map((value) => ({ value, label: t(`desktop.os.usage.span.${value}`) })));
</script>

<template>
    <div class="@container flex flex-col gap-6">
        <SettingFailure v-model="usageError" :title="t(`desktop.os.usage.didntRead`)" />
        <template v-if="shown">
            <template v-if="whole">
                <div class="flex flex-col gap-4 transition-opacity" :class="isReading && `opacity-50`" :aria-busy="isReading">
                    <div class="flex flex-wrap justify-between gap-x-6 gap-y-3" :class="troubles.length > 1 ? `items-start` : `items-center`">
                        <UsageVerdict class="flex-1 basis-64" :troubles="troubles" :span="shown.span" :now="shown.usage.now" />
                        <SegmentedControl v-model="span" class="shrink-0" :options="spans" :aria-label="t(`desktop.os.usage.span.label`)" />
                    </div>
                    <RowGroup>
                        <RowNote variant="block" class="flex flex-col gap-4">
                            <UsageFigures class="-mx-1.5" :figures="figures" :picked="measure" @pick="(next) => (picked = next)" />
                            <LineChart
                                v-if="drawing.series.length > 0"
                                size="sm"
                                :x="places"
                                :series="drawing.series"
                                :unit="drawing.unit"
                                :limit="drawing.limit"
                                :label="t(`desktop.os.usage.measure.${measure}`)"
                            />
                            <UsageFacts :facts="factsOf(t, measure, whole, steps, shown.usage.stores)" />
                        </RowNote>
                        <UsageList
                            v-model:open="open"
                            :rows="rows"
                            :measure="measure"
                            :whole="whole"
                            :usage="shown.usage"
                            :drained="whole.machine.batteryJoules ?? 0"
                            :is-stray="isStray"
                        />
                        <RowNote v-if="measure === `battery` && rows.length > 0">{{ t(`desktop.os.usage.isEstimate`) }}</RowNote>
                    </RowGroup>
                </div>
                <UsageStores v-if="measure === `disk` && shown.usage.stores" :stores="shown.usage.stores" :now="shown.usage.now" :is-short="short.has(`disk`)" />
                <UsageLooks v-if="shown.usage.captures.length > 0" :captures="shown.usage.captures" :names="names" :now="shown.usage.now" />
            </template>
            <RowGroup v-else-if="shown.usage.telemetry !== `off`">
                <RowNote variant="empty">{{ t(`desktop.os.usage.starting`) }}</RowNote>
            </RowGroup>
            <UsageRecord :telemetry="shown.usage.telemetry" />
        </template>
    </div>
</template>
