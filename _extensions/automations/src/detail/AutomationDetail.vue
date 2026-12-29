<!-- One automation opened: what needs you first, then what it is for and what it did, in its agents' own words, beside its
     settings, each a value where it is changed. How it works comes last and shut: the prompt and the check are written by
     agents for agents, and filled the page over a history that said only "ran" (2026-12-29). -->
<script setup lang="ts">
import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { Button, formatDateTime, formatDayMonthTime, Icon, RowGroup, Section, toneFill, toneInk, useDevice } from "@intentic/extension-ui";
import { computed } from "vue";
import type { AvailableSource } from "../catalog";
import { since } from "../cronSchedule";
import { host } from "../host";
import AutomationProperties from "../properties/AutomationProperties.vue";
import AutomationHooks from "./AutomationHooks.vue";
import CheckRow from "./CheckRow.vue";
import InstructionsRow from "./InstructionsRow.vue";
import PurposeLine from "./PurposeLine.vue";
import RunHistory from "./RunHistory.vue";
import { failureStreak, unsaidRuns } from "./runHistory";
import { switchedOffForFailing } from "../shelves/grouping";
import { standingOf } from "../watch";
import { t } from "../i18n.js";

const props = defineProps<{
    automation: AutomationSummary;
    // What it does, as its row says it (grouping.ts gistOf).
    gist: string;
    // What fires it, in the row's own words, for a trigger that is not a clock.
    triggerLabel: string;
    // Where a fire goes when it is not a new agent ("Continues …", "Notifies you"); undefined for a new agent.
    targetPhrase: string | undefined;
    // A one-time wake that already fired.
    spent: boolean;
    listenerSources: readonly AvailableSource[];
    busy?: boolean;
}>();
// `settings` opens the full editor, for what has no place of its own here: a listener's filters, the tools, the people.
const emit = defineEmits<{ settings: []; run: []; install: []; remove: [] }>();
// The row's own Delete is a wide row's; a phone's row has no room for it.
const { mobile } = useDevice();

// The newest run failed: said first and in full, since the reason is what anybody opens a failing row to read.
const failure = computed(() => (props.automation.runs[0]?.outcome === `error` ? props.automation.runs[0] : undefined));
const streak = computed(() => failureStreak(props.automation.runs));
// Switched off by the sandbox for failing: said in the same strip, and still said once a run by hand went through, since
// nothing runs it on its own until somebody switches it back on.
const quarantine = computed(() => (switchedOffForFailing(props.automation) ? props.automation.quarantined : undefined));
const headline = computed(() => {
    if (quarantine.value !== undefined) {
        return t(`automationDetail.switchedOff`, { count: quarantine.value.failures }, quarantine.value.failures);
    }
    return streak.value > 1 ? t(`automationDetail.failedInARow`, { count: streak.value }, streak.value) : t(`automationDetail.lastRunFailed`);
});
const failedAt = computed(() => failure.value?.at ?? quarantine.value?.at);
const openFailure = (): void => {
    const id = failure.value?.conversationId;
    if (id !== undefined) {
        host().chat.openSession(id);
    }
};

// Its note is what it is for; one without is known by its instructions' first line, which is a press away below.
const purpose = computed(() => ((props.automation.note ?? ``).trim() === `` ? undefined : props.gist));
const standing = computed(() => standingOf(props.automation));
const history = computed(() => unsaidRuns(props.automation.runs, failure.value, standing.value?.text));
</script>

<template>
    <div class="@container flex flex-col gap-6 pr-3">
        <!-- What needs you, before anything about what it is: a tinted strip on the row's own ground, not a box inside it. -->
        <div v-if="failure || quarantine" class="flex items-start gap-3 rounded-lg px-3.5 py-3" :class="toneFill(`danger`, `soft`)">
            <Icon name="exclamation-circle" class="shrink-0 text-sm" :class="toneInk(`danger`)" />
            <div class="flex min-w-0 flex-1 flex-col gap-1">
                <p class="text-sm font-medium text-content">
                    {{ headline }}
                    <span v-if="failedAt !== undefined" class="font-normal text-subtle" v-tooltip.top="formatDateTime(failedAt)">· {{ since(failedAt) }}</span>
                </p>
                <p v-if="failure?.detail" class="text-sm leading-relaxed break-words text-muted">{{ failure.detail }}</p>
                <p v-if="quarantine" class="text-sm leading-relaxed text-muted">{{ t(`automationDetail.switchBackOn`) }}</p>
            </div>
            <Button v-if="failure?.conversationId" size="small" tier="quiet" class="shrink-0" :label="t(`automationDetail.openRun`)" @click="openFailure">
                <template #icon><Icon name="arrow-up-right" /></template>
            </Button>
        </div>

        <!-- Settings beside the document with room, under it without: what it did is what a row is opened for. -->
        <div class="flex flex-col gap-6 @3xl:flex-row @3xl:gap-8">
            <div class="flex min-w-0 flex-1 flex-col gap-6">
                <PurposeLine v-if="purpose" :automation="automation" :purpose="purpose" />
                <Section v-if="standing" :label="t(`automationDetail.now`)">
                    <p class="text-sm leading-relaxed break-words text-content">{{ standing.text }}</p>
                    <p v-if="standing.checkedAt !== undefined" class="text-xs text-subtle">
                        <template v-if="standing.since !== undefined">{{ t(`watch.since`, { date: formatDayMonthTime(standing.since) }) }} · </template
                        >{{ t(`watch.checked`, { when: since(standing.checkedAt) }) }}
                    </p>
                </Section>
                <!-- One that never ran says so, unless where it stands says it already. -->
                <Section v-if="history.length > 0 || (automation.runs.length === 0 && standing === undefined)" :label="t(`automationDetail.did`)">
                    <RunHistory :runs="history" />
                </Section>
                <AutomationHooks :automation="automation" @install="emit(`install`)" />
                <RowGroup :label="t(`automationDetail.how`)">
                    <InstructionsRow :automation="automation" />
                    <CheckRow :automation="automation" />
                </RowGroup>
            </div>

            <AutomationProperties
                :automation="automation"
                :trigger-label="triggerLabel"
                :target-phrase="targetPhrase"
                :spent="spent"
                :listener-sources="listenerSources"
                class="@3xl:w-1/3 @3xl:shrink-0 @3xl:border-l border-line-subtle @3xl:pl-6"
            />
        </div>

        <!-- The presses with no value of their own to sit on. -->
        <div class="flex flex-wrap items-center gap-2 border-t border-line-subtle pt-3">
            <Button
                v-if="automation.trigger.kind !== `listener`"
                size="small"
                tier="boring"
                :label="t(`automationRow.runNow2`)"
                :disabled="busy"
                @click="emit(`run`)"
            >
                <template #icon><Icon name="play" /></template>
            </Button>
            <Button size="small" tier="quiet" :label="t(`automationDetail.allSettings`)" @click="emit(`settings`)">
                <template #icon><Icon name="sliders-h" /></template>
            </Button>
            <Button v-if="mobile" size="small" tier="quiet" tone="danger" class="ml-auto" :label="t(`automationRow.delete2`)" @click="emit(`remove`)" />
        </div>
    </div>
</template>
