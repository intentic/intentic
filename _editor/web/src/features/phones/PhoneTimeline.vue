<!-- What the phone reported, newest first and by day; a day's use opens onto its apps, and older days come on asking. -->
<script setup lang="ts">
import type { PhoneSignalRow } from "@intentic/sandbox-contract/schemas/phone-rules";
import { Await, BarChart, DisclosureRow, Notice, Row, RowGroup, RowNote, SkeletonRows, useDevice } from "@intentic/ui";
import { formatClock, formatDayHeading } from "@intentic/ui/format";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import type { HeldTitle } from "../../models/phone-rules/closureWords";
import type { AppName } from "../../models/phone-rules/phoneApps";
import { minutesWords } from "../../models/phone-rules/phoneRuleWords";
import { signalLine } from "../../models/phone-rules/signalWords";
import type { usePhoneSignals } from "../../models/phone-rules/usePhoneRules";

const t = useT();
const { reported, titleOf, nameOf } = defineProps<{
    reported: ReturnType<typeof usePhoneSignals>;
    titleOf: HeldTitle;
    nameOf: AppName;
}>();

// How many apps an opened day names: the few that made it, not every app that was in front for a minute.
const APPS_SHOWN = 8;

const lineOf = (signal: PhoneSignalRow) => {
    const line = signalLine(signal, titleOf, nameOf);
    return {
        ...line,
        key: signal.key,
        at: formatClock(signal.at),
        bars: (line.usage ?? []).slice(0, APPS_SHOWN).map((app) => ({ label: app.label, value: app.minutes, display: minutesWords(app.minutes) })),
    };
};

const days = computed(() => {
    const groups: { readonly day: string; readonly lines: ReturnType<typeof lineOf>[] }[] = [];
    for (const signal of reported.signals.value) {
        const day = formatDayHeading(signal.at);
        const last = groups.at(-1);
        if (last?.day === day) {
            last.lines.push(lineOf(signal));
        } else {
            groups.push({ day, lines: [lineOf(signal)] });
        }
    }
    return groups;
});

// A phone opens on the newest day alone: a week of them was most of the page's height.
const { mobile } = useDevice();
const allDays = ref(false);
const shownDays = computed(() => (mobile.value && !allDays.value ? days.value.slice(0, 1) : days.value));
const older = (): void => {
    if (shownDays.value.length < days.value.length) {
        allDays.value = true;
        return;
    }
    void reported.loadOlder();
};

const open = ref<string>();
</script>

<template>
    <Await :of="reported.loaded.value" imprint="phones.timeline">
        <template #fallback>
            <RowGroup :label="t(`phoneRules.timeline.title`)"><SkeletonRows :rows="4" description /></RowGroup>
        </template>
        <template #failed="{ error, retry }">
            <RowGroup :label="t(`phoneRules.timeline.title`)">
                <RowNote variant="block"
                    ><Notice tone="danger" :retry>{{ error }}</Notice></RowNote
                >
            </RowGroup>
        </template>
        <div class="flex flex-col gap-6">
            <RowGroup v-if="days.length === 0" :label="t(`phoneRules.timeline.title`)">
                <RowNote variant="empty">{{ t(`phoneRules.timeline.empty`) }}</RowNote>
            </RowGroup>
            <!-- The first day names the list as well: what follows are more of its days. -->
            <RowGroup
                v-for="(group, index) in shownDays"
                :key="group.day"
                :label="index === 0 ? `${t(`phoneRules.timeline.title`)} · ${group.day}` : group.day"
            >
                <template v-for="line in group.lines" :key="line.key">
                    <DisclosureRow
                        v-if="line.bars.length > 0"
                        :icon="line.icon"
                        :title="line.title"
                        :open="open === line.key"
                        @update:open="(on) => (open = on ? line.key : undefined)"
                    >
                        <template #meta
                            ><span class="text-2xs tabular-nums text-subtle">{{ line.at }}</span></template
                        >
                        <template #below><BarChart :items="line.bars" /></template>
                    </DisclosureRow>
                    <Row v-else :icon="line.icon" :tone="line.tone" :title="line.title" :description="line.detail">
                        <template #meta
                            ><span class="text-2xs tabular-nums text-subtle">{{ line.at }}</span></template
                        >
                    </Row>
                </template>
                <RowNote
                    v-if="group === shownDays.at(-1) && (shownDays.length < days.length || reported.hasOlder.value)"
                    variant="action"
                    icon="history"
                    :label="t(`phoneRules.timeline.older`)"
                    :disabled="reported.loadingOlder.value"
                    @click="older"
                />
            </RowGroup>
            <Notice v-if="reported.failure.value !== undefined" :of="reported.failure.value" />
        </div>
    </Await>
</template>
