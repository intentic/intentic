<script setup lang="ts">
import type { SafetyLogEntry } from "@intentic/sandbox-contract/policy/safety-policy";
import {
    Await,
    Code,
    DisclosureRow,
    FilterBar,
    formatDateTime,
    Icon,
    type IconName,
    Notice,
    RowGroup,
    RowNote,
    Section,
    SegmentedControl,
    SkeletonRows,
    StatusBadge,
    type StatusVariant,
    timeAgo,
} from "@intentic/ui";
import { computed, ref } from "vue";
import { useSafetyLog } from "../environment/useSafetyPolicy";
import { judgeOff } from "../../../models/sandbox/guardrails/guardrailWords";
import { useGuardrails } from "../../../models/sandbox/guardrails/useGuardrails";
import { useT } from "@intentic/ui/i18n";

// Every judged command, including allowed ones: what the policy actually did, not just what it says. Collapsed rows are
// a scannable timeline; expanded shows the judge's full assessment, the command, and triage metadata.

const t = useT();

type OutcomeFilter = "all" | "ran" | "asked" | "refused";

const { entries, loaded } = useSafetyLog();
// A re-read that failed is said in place of the decisions, as a first read that failed is.
const error = computed(() => (loaded.value.state === `ready` ? loaded.value.refreshError : undefined));
// Only used to pick the correct empty-state message: judge off differs from an empty judged history.
const guardrails = useGuardrails();
const judgeIsOff = computed(() => judgeOff(guardrails.served.value, guardrails.decide(`sandbox.commands`)?.rule));

interface DecisionStatus {
    label: string;
    variant: StatusVariant;
    dot: boolean;
    icon: IconName;
    iconTone: string;
}

const statusOf = (entry: SafetyLogEntry): DecisionStatus => {
    if (entry.answer === `allowed`) {
        return { label: t(`sandbox.agentSafetyLog.allowed`), variant: `success`, dot: true, icon: `check`, iconTone: `text-success` };
    }
    if (entry.answer === `declined`) {
        return { label: t(`sandbox.agentSafetyLog.declined`), variant: `danger`, dot: true, icon: `times`, iconTone: `text-danger` };
    }
    // Outcome allowed with decision not allow means watch mode: the judge would have stopped it and couldn't, so the
    // label must say both halves, not just "Ran".
    if (entry.outcome === `allowed` && entry.decision !== `allow`) {
        return {
            label: entry.decision === `refuse` ? t(`sandbox.agentSafetyLog.ranWouldRefuse`) : t(`sandbox.agentSafetyLog.ranWouldAsk`),
            variant: `warning`,
            dot: true,
            icon: `exclamation-triangle`,
            iconTone: `text-warning`,
        };
    }
    if (entry.outcome === `refused`) {
        return { label: t(`sandbox.agentSafetyLog.refused`), variant: `danger`, dot: true, icon: `times`, iconTone: `text-danger` };
    }
    if (entry.outcome === `asked`) {
        return { label: t(`sandbox.agentSafetyLog.asked`), variant: `warning`, dot: true, icon: `question-circle`, iconTone: `text-warning` };
    }
    return { label: t(`sandbox.agentSafetyLog.ran`), variant: `neutral`, dot: false, icon: `check`, iconTone: `text-subtle` };
};

const counts = computed(() => {
    let ran = 0;
    let asked = 0;
    let refused = 0;
    for (const entry of entries.value) {
        if (entry.outcome === `allowed`) {
            ran++;
        }
        if (entry.outcome === `asked` || entry.answer !== undefined) {
            asked++;
        }
        if (entry.outcome === `refused` || entry.answer === `declined`) {
            refused++;
        }
    }
    return { all: entries.value.length, ran, asked, refused };
});

const filterOptions = computed(() => [
    { label: t(`sandbox.agentSafetyLog.all`), value: `all` as const, badge: counts.value.all },
    { label: t(`sandbox.agentSafetyLog.ran`), value: `ran` as const, badge: counts.value.ran },
    { label: t(`sandbox.agentSafetyLog.asked2`), value: `asked` as const, badge: counts.value.asked },
    { label: t(`sandbox.agentSafetyLog.refused`), value: `refused` as const, badge: counts.value.refused },
]);

const query = ref(``);
const outcomeFilter = ref<OutcomeFilter>(`all`);
// The empty state names the filter in the reader's language, lower-cased as it sits mid-sentence.
const outcomeFilterWord = computed(() => (filterOptions.value.find((option) => option.value === outcomeFilter.value)?.label ?? ``).toLowerCase());

const matchesSearch = (entry: SafetyLogEntry, q: string): boolean => {
    if (!q) {
        return true;
    }
    const lower = q.toLowerCase();
    return (
        entry.program.toLowerCase().includes(lower) ||
        entry.sentence.toLowerCase().includes(lower) ||
        (entry.machine !== undefined && entry.machine.toLowerCase().includes(lower)) ||
        entry.classes.some((c) => c.toLowerCase().includes(lower))
    );
};

const filteredEntries = computed(() => {
    const q = query.value.trim();
    return entries.value.filter((entry) => {
        if (outcomeFilter.value === `ran` && entry.outcome !== `allowed`) {
            return false;
        }
        if (outcomeFilter.value === `asked` && entry.outcome !== `asked` && entry.answer === undefined) {
            return false;
        }
        if (outcomeFilter.value === `refused` && entry.outcome !== `refused` && entry.answer !== `declined`) {
            return false;
        }
        return matchesSearch(entry, q);
    });
});

const INITIAL_LIMIT = 15;
const expandedList = ref(false);
const isFiltering = computed(() => query.value.trim() !== `` || outcomeFilter.value !== `all`);
const shouldCollapse = computed(() => !isFiltering.value && filteredEntries.value.length > INITIAL_LIMIT);
const visibleEntries = computed(() => {
    if (!shouldCollapse.value || expandedList.value) {
        return filteredEntries.value;
    }
    return filteredEntries.value.slice(0, INITIAL_LIMIT);
});
const hiddenCount = computed(() => filteredEntries.value.length - INITIAL_LIMIT);

const opened = ref<Set<string>>(new Set());
const entryKey = (entry: SafetyLogEntry): string => `${entry.at}-${entry.program}`;
const toggle = (key: string, open: boolean): void => {
    const next = new Set(opened.value);
    if (open) {
        next.add(key);
    } else {
        next.delete(key);
    }
    opened.value = next;
};

const commandSummary = (program: string): string => {
    const trimmed = program.trim();
    const firstLine = trimmed.split(`\n`)[0]?.trim() ?? ``;
    return firstLine || program;
};
</script>

<template>
    <!-- The filter bar and the list stand in as one, drawn as they last looked in this sandbox, so the bar does not push
         the list down when it arrives. Until then the shape a log with entries has: the filter bar (drawn only once there
         are entries, so a block of its height) and decisions with their reason under them and a verdict at their end. -->
    <Await :of="loaded" imprint="sandbox.agent.safety-log">
        <template #fallback>
            <div class="flex flex-col gap-3">
                <span class="flex gap-2" aria-hidden="true">
                    <span class="skeleton block h-8 flex-1 rounded-md" />
                    <span class="skeleton block h-8 w-52 rounded-md" />
                </span>
                <RowGroup :label="t(`sandbox.words.recentDecisions`)"><SkeletonRows :rows="3" description control /></RowGroup>
            </div>
        </template>
        <template #failed="{ error: unread }">
            <RowGroup :label="t(`sandbox.words.recentDecisions`)">
                <RowNote variant="block"><Notice tone="danger">{{ unread }}</Notice></RowNote>
            </RowGroup>
        </template>
        <div class="flex flex-col gap-3">
            <FilterBar v-if="entries.length > 0" v-model="query" :placeholder="t(`sandbox.agentSafetyLog.filterDecisionsByCommand`)" clearable>
                <template #controls>
                    <SegmentedControl v-model="outcomeFilter" size="xs" :options="filterOptions" />
                </template>
            </FilterBar>

            <RowGroup :label="t(`sandbox.words.recentDecisions`)">
                <RowNote v-if="error !== undefined" variant="block">
                    <Notice tone="danger">{{ error }}</Notice>
                </RowNote>

                <!-- Off and "nothing judged yet" are different empty states; the message must not blur them. -->
                <RowNote v-else-if="entries.length === 0" variant="empty">
                    <template v-if="judgeIsOff">{{ t(`sandbox.agentSafetyLog.safetyJudgeOffNothing`) }}</template>
                    <template v-else>
                        {{ t(`sandbox.agentSafetyLog.nothingNeededJudgingYet`) }}
                    </template>
                </RowNote>

                <RowNote v-else-if="visibleEntries.length === 0" variant="empty">
                    <template v-if="query.trim() !== ''">{{ t(`sandbox.agentSafetyLog.noDecisionsMatch`, { trim: query.trim() }) }}</template>
                    <template v-else>{{ t(`sandbox.agentSafetyLog.noDecisionsRecordedYet`, { outcomeFilter: outcomeFilterWord }) }}</template>
                </RowNote>

                <template v-else>
                    <DisclosureRow
                        v-for="entry in visibleEntries"
                        :key="entryKey(entry)"
                        :open="opened.has(entryKey(entry))"
                        body="rail"
                        @update:open="(val) => toggle(entryKey(entry), val)"
                    >
                        <template #lead="{ iconClass }">
                            <Icon :name="statusOf(entry).icon" :class="[iconClass, statusOf(entry).iconTone]" />
                        </template>

                        <template #title>
                            <span class="block truncate font-mono text-xs text-content" v-tooltip.top="entry.program">
                                {{ commandSummary(entry.program) }}
                            </span>
                        </template>

                        <template #description>
                            <span class="block truncate text-2xs text-muted" v-tooltip.top.overflow="entry.sentence">
                                {{ entry.sentence }}
                            </span>
                        </template>

                        <template #meta>
                            <span
                                v-if="entry.machine"
                                class="hidden items-center gap-1 font-mono text-2xs text-subtle @xl:inline-flex"
                                v-tooltip.top="t(`sandbox.agentSafetyLog.ranOn`)"
                            >
                                <Icon name="desktop" class="text-3xs" />
                                {{ entry.machine }}
                            </span>
                            <StatusBadge :variant="statusOf(entry).variant" :label="statusOf(entry).label" size="xs" :dot="statusOf(entry).dot" />
                            <span class="shrink-0 text-2xs text-subtle" v-tooltip.top="formatDateTime(entry.at)">
                                {{ timeAgo(entry.at) }}
                            </span>
                        </template>

                        <template #below>
                            <div class="flex flex-col gap-3 py-1 text-xs">
                                <Section :label="t(`sandbox.agentSafetyLog.judgeAssessment`)" density="dense">
                                    <p class="leading-relaxed text-content/90">{{ entry.sentence }}</p>
                                </Section>

                                <Section :label="t(`sandbox.agentSafetyLog.programCommand`)" density="dense">
                                    <Code :code="entry.program" lang="bash" :wrap="true" />
                                </Section>

                                <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-2xs text-muted">
                                    <span class="inline-flex items-center gap-1.5">
                                        <span class="text-subtle">{{ t(`sandbox.agentSafetyLog.judge`) }}</span>
                                        <span class="font-medium text-content capitalize">{{ entry.decision }}</span>
                                    </span>
                                    <span class="inline-flex items-center gap-1.5">
                                        <span class="text-subtle">{{ t(`sandbox.agentSafetyLog.gate`) }}</span>
                                        <span class="font-medium text-content capitalize">{{ entry.outcome }}</span>
                                    </span>
                                    <span v-if="entry.answer" class="inline-flex items-center gap-1.5">
                                        <span class="text-subtle">{{ t(`sandbox.agentSafetyLog.response`) }}</span>
                                        <span class="font-medium text-content capitalize">{{ entry.answer }}</span>
                                    </span>
                                    <span v-if="entry.machine" class="inline-flex items-center gap-1.5">
                                        <span class="text-subtle">{{ t(`sandbox.agentSafetyLog.target`) }}</span>
                                        <span class="font-medium text-content">{{ entry.machine }}</span>
                                    </span>
                                    <span v-if="entry.classes.length > 0" class="inline-flex items-center gap-1.5">
                                        <span class="text-subtle">{{ t(`sandbox.agentSafetyLog.triage`) }}</span>
                                        <span class="flex flex-wrap gap-1">
                                            <span
                                                v-for="cls in entry.classes"
                                                :key="cls"
                                                class="rounded bg-content/5 px-1.5 py-0.5 font-mono text-3xs text-subtle"
                                            >
                                                {{ cls }}
                                            </span>
                                        </span>
                                    </span>
                                    <span class="ml-auto font-mono text-subtle">
                                        {{ formatDateTime(entry.at) }}
                                    </span>
                                </div>
                            </div>
                        </template>
                    </DisclosureRow>

                    <RowNote
                        v-if="shouldCollapse"
                        variant="action"
                        :icon="expandedList ? 'chevron-up' : 'chevron-down'"
                        :label="
                            expandedList
                                ? t(`sandbox.agentSafetyLog.showFewerDecisions`)
                                : t(`sandbox.agentSafetyLog.showOlderDecisions`, { hiddenCount })
                        "
                        @click="expandedList = !expandedList"
                    />
                </template>
            </RowGroup>
        </div>
    </Await>
</template>
