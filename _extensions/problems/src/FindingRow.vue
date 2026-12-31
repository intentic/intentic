<script setup lang="ts">
import {
    type ActionItem,
    AgentRunButton,
    appLink,
    Button,
    DisclosureRow,
    fixStanceLook,
    fixStanceWords,
    Icon,
    OverflowActions,
    StatusBadge,
    useAgentRunPick,
} from "@intentic/extension-ui";
import { computed } from "vue";
import FindingEvidence from "./FindingEvidence.vue";
import { host } from "./host";
import { t } from "./i18n.js";
import { fixFree, isWatched, stepLeft } from "./owed";
import { agentSaid, boardLineOf, type SectionId, titleOf } from "./sections";
import { jobOf, type pressOn, type RunPress } from "./useProblems";
import type { Finding } from "./wire";

// One finding: its title and the one line its source's words make, the agent on it (as the Pipelines board draws a fix
// agent's chip), the press that puts one on it, or that has one take the step it was left with, and the rest of its presses
// behind the row's ⋯. The evidence opens under it.

const {
    finding,
    section,
    now,
    many,
    maintains,
    busy,
    open = false,
} = defineProps<{
    finding: Finding;
    section: SectionId;
    now: number;
    // More than one PostHog connection: each row names its own.
    many: boolean;
    // A maintainer or the owner: may change a problem for everybody, and say yes to a step in production.
    maintains: boolean;
    // The finding a press is under way on, if any: one at a time.
    busy: string | undefined;
    open?: boolean;
}>();
type Verb = Parameters<typeof pressOn>[1];
const emit = defineEmits<{
    fix: [finding: Finding, press: RunPress];
    press: [finding: Finding, verb: Verb];
    wire: [connection: string];
    "update:open": [open: boolean];
}>();

const api = host();

// The step its agent left, which a maintainer's yes has an agent take.
const takesStep = computed(() => maintains && stepLeft(finding) !== undefined);

// The attempt already on this finding rides into the picker, so its bar ends in Continue / Start over.
const picker = useAgentRunPick(
    () => api.models,
    jobOf(finding),
    () => (finding.agent === undefined || takesStep.value ? undefined : { summary: fixStanceWords(finding.agent).label, continuable: finding.agent.stance === `ended` }),
);

// The agent's chip: its stance in the reader's words, linked to its conversation.
const agentChip = computed(() => {
    const said = agentSaid(finding, now);
    if (said === undefined) {
        return undefined;
    }
    const link = appLink(api.href(api.links.agent(said.conversationId)), () => api.chat.openAgent(said.conversationId));
    return { ...fixStanceLook(said.stance), link, label: said.label, hint: said.hint };
});

const fixLabel = computed(() => {
    if (takesStep.value) {
        return t(`row.doStep`);
    }
    if (finding.lane === `decide`) {
        return t(`row.decide`);
    }
    return finding.lane === `setup` ? t(`row.setupFix`) : isWatched(finding) ? t(`row.investigate`) : t(`row.fix`);
});
// On a phone the chip and the press take a line of their own under the title; a lone ⋯ stays beside it.
const onItsLine = computed(() => (agentChip.value !== undefined || finding.actions.includes(`wire`) || takesStep.value || fixFree(finding) ? `under` : undefined));
// The accent goes to what owes the reader most: something critical that nobody is on.
const loud = computed(() => section === `fix` && finding.severity === `critical` && !takesStep.value);
const tone = computed(() => {
    if (finding.cameBack === true) {
        return `danger`;
    }
    return section !== `fix` || finding.severity === `info` ? undefined : finding.severity === `critical` ? `danger` : `warning`;
});

const startFix = (): void => {
    emit(`fix`, finding, { pick: picker.overridden.value ? picker.model.value : undefined, resume: picker.resume.value, booking: picker.booking.value });
    picker.clear();
};

// The presses that change it for everybody, in the order they are offered.
const VERBS = [
    { id: `resolve`, icon: `check`, note: `row.resolveHint` },
    { id: `snooze`, icon: `clock` },
    { id: `hide`, icon: `eye-slash` },
    { id: `show`, icon: `eye` },
    { id: `dismiss`, icon: `times` },
] as const satisfies readonly { readonly id: Verb; readonly icon: ActionItem["icon"]; readonly note?: string }[];
const presses = computed<ActionItem[]>(() => [
    ...VERBS.filter(({ id }) => maintains && finding.actions.includes(id)).map(
        (verb): ActionItem => ({
            id: verb.id,
            label: t(`row.${verb.id}`),
            icon: verb.icon,
            note: `note` in verb ? t(verb.note) : undefined,
            disabled: busy !== undefined,
            run: () => emit(`press`, finding, verb.id),
        }),
    ),
    ...(finding.link === undefined
        ? []
        : [{ id: `open`, label: isWatched(finding) ? t(`row.openAddress`) : t(`row.openInPostHog`), icon: `external-link` as const, run: () => window.open(finding.link, `_blank`, `noopener`) }]),
]);
</script>

<template>
    <DisclosureRow :title="titleOf(finding)" :description="boardLineOf(finding, now, many)" :tone="tone" :controls="onItsLine" :open="open" @update:open="(next: boolean) => emit(`update:open`, next)">
        <template #control>
            <!-- The one fact a section cannot carry: this was marked fixed and it is back. -->
            <StatusBadge v-if="finding.cameBack" variant="danger" :label="t(`describe.cameBack`)" size="sm" />
            <a v-if="agentChip" v-bind="agentChip.link" v-tooltip.bottom="agentChip.hint || undefined" class="ui-chip shrink-0 font-medium" :class="[agentChip.ink, agentChip.chip]">
                <Icon :name="agentChip.icon" :spin="agentChip.spin" class="text-2xs" />
                {{ agentChip.label }}
            </a>
            <Button
                v-if="maintains && finding.actions.includes(`wire`)"
                :label="t(`row.wire`)"
                size="small"
                tier="accent"
                :loading="busy === finding.connection"
                :disabled="busy !== undefined"
                @click="emit(`wire`, finding.connection)"
            />
            <AgentRunButton
                v-if="takesStep || fixFree(finding)"
                :label="fixLabel"
                :picker="picker"
                :tier="loud ? `accent` : `quiet`"
                :loading="busy === finding.id"
                :disabled="busy !== undefined"
                @run="startFix"
            />
            <OverflowActions v-if="presses.length > 0" :actions="presses" :header="titleOf(finding)" />
        </template>
        <template #below><FindingEvidence :finding="finding" /></template>
    </DisclosureRow>
</template>
