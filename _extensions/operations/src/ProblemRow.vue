<script setup lang="ts">
import {
    type ActionItem,
    AgentRunButton,
    type AgentRunBooking,
    type AgentRunChoice,
    appLink,
    DisclosureRow,
    fixStanceLook,
    fixStanceWords,
    Icon,
    Notice,
    OverflowActions,
    timeAgo,
    useAgentRunPick,
} from "@intentic/extension-ui";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { computed } from "vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { fixFree, owesReader, stepLeft } from "./owed";
import { OPERATIONS_FIX } from "./useOperations";
import type { Problem } from "./wire";
import { agentSaid, datedOf, lineOf, outcomeOf } from "./words";

// One open problem: what it is, where and since when, the agent on it, and the press that puts one on it, or that has one take
// the step it was left with. What an agent came to and what was read open under it.

const {
    problem,
    now,
    maintains,
    busy,
    open = false,
} = defineProps<{
    problem: Problem;
    now: number;
    // A maintainer: may hide a problem, and say yes to a step in production.
    maintains: boolean;
    // The problem a press is under way on, if any: one at a time.
    busy: string | undefined;
    open?: boolean;
}>();
const emit = defineEmits<{
    fix: [problem: Problem, pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined];
    hide: [problem: Problem];
    "update:open": [open: boolean];
}>();

const api = host();

const picker = useAgentRunPick(
    () => api.models,
    OPERATIONS_FIX,
    () => (problem.agent === undefined || takesStep.value ? undefined : { summary: fixStanceWords(problem.agent).label, continuable: problem.agent.stance === `ended` }),
);

const agentChip = computed(() => {
    const said = agentSaid(problem, now);
    if (said === undefined) {
        return undefined;
    }
    const link = appLink(api.href(api.links.agent(said.conversationId)), () => api.chat.openAgent(said.conversationId));
    return { ...fixStanceLook(said.stance), link, label: said.label, hint: said.hint };
});

const description = computed(() =>
    [problem.where === problem.title ? undefined : problem.where, lineOf(problem, now), timeAgo(datedOf(problem, now), { now })].filter((part) => part !== undefined && part !== ``).join(` · `),
);
const outcome = computed(() => outcomeOf(problem));
const takesStep = computed(() => maintains && stepLeft(problem) !== undefined);
const tone = computed(() => (owesReader(problem, now) ? problem.severity : undefined));

const startFix = (): void => {
    emit(`fix`, problem, picker.overridden.value ? picker.model.value : undefined, picker.resume.value, picker.booking.value);
    picker.clear();
};

const presses = computed<ActionItem[]>(() => [
    ...(maintains
        ? [{ id: `hide`, label: problem.hidden ? t(`row.show`) : t(`row.hide`), icon: problem.hidden ? (`eye` as const) : (`eye-slash` as const), disabled: busy !== undefined, run: () => emit(`hide`, problem) }]
        : []),
    ...(problem.url === undefined ? [] : [{ id: `open`, label: t(`row.openAddress`), icon: `external-link` as const, run: () => window.open(problem.url, `_blank`, `noopener`) }]),
]);
</script>

<template>
    <DisclosureRow icon="exclamation-circle" :title="problem.title" :description="description" :tone="tone" :open="open" @update:open="(next: boolean) => emit(`update:open`, next)">
        <template #control>
            <a v-if="agentChip" v-bind="agentChip.link" v-tooltip.bottom="agentChip.hint || undefined" class="ui-chip shrink-0 font-medium" :class="[agentChip.ink, agentChip.chip]">
                <Icon :name="agentChip.icon" :spin="agentChip.spin" class="text-2xs" />
                {{ agentChip.label }}
            </a>
            <AgentRunButton
                v-if="takesStep || fixFree(problem)"
                :label="takesStep ? t(`row.doStep`) : t(`row.fix`)"
                :picker="picker"
                :tier="problem.severity === `danger` && !problem.hidden && !takesStep ? `accent` : `quiet`"
                :loading="busy === problem.id"
                :disabled="busy !== undefined"
                @run="startFix"
            />
            <OverflowActions v-if="presses.length > 0" :actions="presses" :header="problem.title" />
        </template>
        <template #below>
            <div class="flex flex-col gap-3 py-1">
                <Notice v-if="outcome?.step" :of="{ tone: `warning`, title: problem.agent === undefined ? t(`row.stepBefore`) : t(`row.ownerStep`), detail: outcome.step }" />
                <p v-if="outcome?.why" class="text-sm break-words">{{ outcome.why }}</p>
                <!-- Text, never markup: the service wrote it. -->
                <p class="text-sm whitespace-pre-wrap break-words text-muted">{{ problem.detail }}</p>
            </div>
        </template>
    </DisclosureRow>
</template>
