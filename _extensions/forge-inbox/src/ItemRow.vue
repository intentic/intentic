<script setup lang="ts">
import {
    type ActionItem,
    AgentRunButton,
    type AgentRunBooking,
    type AgentRunChoice,
    appLink,
    Button,
    DisclosureRow,
    fixStanceLook,
    fixStanceWords,
    Icon,
    useAgentRunPick,
    useDevice,
} from "@intentic/extension-ui";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { computed } from "vue";
import AlertList from "./AlertList.vue";
import { host } from "./host";
import { t } from "./i18n.js";
import ItemEvidence from "./ItemEvidence.vue";
import { agentAsked, agentFree, loudPress, owedOf } from "./owed";
import PullFacts from "./PullFacts.vue";
import { descriptionOf, handleOf, type SectionId, titleOf } from "./sections";
import type { Item, ItemAction } from "./wire";

// One issue, pull request or batch of security alerts: its kind by glyph, its title as its author wrote it (text, never markup), the one line of
// who, when and what stands in its way, the agent on it and the one press its state asks for. Everything else (comment,
// close, the other agent, the forge's own page) opens under the row with what was written on it, in words: drawn as
// glyphs on every row, four of them cut a wide pane's titles to "Checkout total shows NaN …".

const {
    item,
    section,
    now,
    labels,
    canWrite,
    busy,
    open = false,
} = defineProps<{
    item: Item;
    section: SectionId;
    now: number;
    // Its labels worth drawing (sections.ts `telling`).
    labels: readonly string[];
    // A maintainer or the owner: may write on the forge from here.
    canWrite: boolean;
    // The item a press is under way on, if any: one at a time.
    busy: string | undefined;
    open?: boolean;
}>();
const emit = defineEmits<{
    fix: [item: Item, pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined];
    write: [item: Item, verb: Exclude<ItemAction, `fix`>];
    "update:open": [open: boolean];
}>();

const api = host();
const forge = computed(() => (item.host === `gitlab` ? `GitLab` : `GitHub`));

// The attempt already on this item rides into the picker, so its bar ends in Continue / Start over.
const picker = useAgentRunPick(
    () => api.models,
    `forge-fix`,
    () => (item.agent === undefined ? undefined : { summary: fixStanceWords(item.agent).label, continuable: item.agent.stance === `ended` }),
);

const agentLink = (id: string) => appLink(api.href(api.links.agent(id)), () => api.chat.openAgent(id));

// The agent's chip: its own, or, on a failing run the Pipelines board owns, that board's fix agent.
const agentChip = computed(() => {
    const own = item.agent;
    const theirs = item.pipelines?.agent;
    const agent = own ?? theirs;
    if (agent === undefined) {
        return undefined;
    }
    const { label, hint } = fixStanceWords(agent);
    return { ...fixStanceLook(agent.stance), link: agentLink(agent.conversationId), label: own === undefined ? t(`row.pipelinesAgent`, { stance: label }) : label, hint };
});

// The checks of a pull request, as a glyph: a failing run the Pipelines board shows links there, where its fix is.
const pipelinesLink = computed(() => {
    const page = api.links.extension(`pipelines`, `pipelines`);
    return appLink(api.href(page), () => api.navigate(page));
});
const checks = computed(() => {
    const state = item.pull?.checks;
    if (state === undefined || state === `none` || item.lane === `closed`) {
        return undefined;
    }
    if (item.lane === `pipelines`) {
        return { icon: `exclamation-circle` as const, ink: `text-danger`, tip: t(`checks.onPipelines`) };
    }
    return {
        success: { icon: `check-circle` as const, ink: `text-success`, tip: t(`checks.success`) },
        failure: { icon: `exclamation-circle` as const, ink: `text-danger`, tip: t(`checks.failure`) },
        pending: { icon: `clock` as const, ink: `text-warning`, tip: t(`checks.pending`) },
    }[state];
});

const agentLabel = computed(() => (item.kind === `pull` ? t(`row.review`) : t(`row.fix`)));

// The one press the row's state asks for: an agent on an issue to fix or a pull request to read, a merge, closing an
// issue its pushed fix names, reopening one closed from here. Anything else is in the opened row.
type Press = `agent` | `merge` | `close` | `reopen` | undefined;
const press = computed<Press>(() => {
    const owes = owedOf(item);
    if (item.lane === `closed`) {
        return canWrite ? `reopen` : undefined;
    }
    if (owes === `close`) {
        return canWrite ? `close` : undefined;
    }
    if (owes === `merge`) {
        return canWrite ? `merge` : undefined;
    }
    return agentAsked(item) ? `agent` : undefined;
});

const icon = computed(() => (item.kind === `issue` ? `issue` : item.kind === `pull` ? `pull-request` : `shield`));
const tone = computed(() => (item.lane === `checks` || item.lane === `pipelines` || item.kind === `malware` ? `danger` : item.lane === `closed` ? `default` : undefined));

const startAgent = (): void => {
    emit(`fix`, item, picker.overridden.value ? picker.model.value : undefined, picker.resume.value, picker.booking.value);
    picker.clear();
};

const presses = computed<ActionItem[]>(() => {
    const items: ActionItem[] = [];
    if (press.value !== `agent` && item.actions.includes(`fix`) && agentFree(item) && item.lane !== `closed`) {
        items.push({ id: `agent`, label: agentLabel.value, icon: `robot`, disabled: busy !== undefined, run: () => emit(`fix`, item, undefined, undefined, undefined) });
    }
    if (canWrite && press.value !== `merge` && item.actions.includes(`merge`)) {
        items.push({ id: `merge`, label: t(`row.merge`), icon: `pull-request`, disabled: busy !== undefined, run: () => emit(`write`, item, `merge`) });
    }
    if (canWrite && item.actions.includes(`comment`)) {
        items.push({ id: `comment`, label: t(`row.comment`), icon: `comments`, disabled: busy !== undefined, run: () => emit(`write`, item, `comment`) });
    }
    if (canWrite && press.value !== `close` && item.actions.includes(`close`)) {
        items.push({ id: `close`, label: t(`row.close`), icon: `times`, disabled: busy !== undefined, run: () => emit(`write`, item, `close`) });
    }
    items.push({ id: `open`, label: t(`row.open`, { host: forge.value }), icon: `external-link`, run: () => window.open(item.url, `_blank`, `noopener`) });
    return items;
});

const description = computed(() => descriptionOf(item, now, labels, open));
const { mobile } = useDevice();
</script>

<template>
    <DisclosureRow
        :icon="icon"
        :tone="tone"
        :title="titleOf(item)"
        :description="description"
        :toggle-label="item.kind === `issue` ? `${t(`kind.issue`)} ${handleOf(item)}` : item.kind === `pull` ? `${t(`kind.pull`)} ${handleOf(item)}` : handleOf(item)"
        :open="open"
        controls="under"
        @update:open="(next: boolean) => emit(`update:open`, next)"
    >
        <!-- A phone spends a line on it only for a press or an agent at work: where the checks stand is in the row's facts. -->
        <template v-if="!mobile || press !== undefined || agentChip" #control>
            <a v-if="checks && item.lane === `pipelines`" v-bind="pipelinesLink" v-tooltip.bottom="checks.tip" class="shrink-0" :aria-label="checks.tip">
                <Icon :name="checks.icon" :class="checks.ink" />
            </a>
            <Icon v-else-if="checks" v-tooltip.bottom="checks.tip" :name="checks.icon" :class="['shrink-0', checks.ink]" :aria-label="checks.tip" />
            <a v-if="agentChip" v-bind="agentChip.link" v-tooltip.bottom="agentChip.hint || undefined" class="ui-chip shrink-0 font-medium" :class="[agentChip.ink, agentChip.chip]">
                <Icon :name="agentChip.icon" :spin="agentChip.spin" class="text-2xs" />
                {{ agentChip.label }}
            </a>
            <AgentRunButton
                v-if="press === `agent`"
                :label="agentLabel"
                :picker="picker"
                :tier="loudPress(item) ? `accent` : `quiet`"
                :loading="busy === item.id"
                :disabled="busy !== undefined"
                @run="startAgent"
            />
            <Button v-else-if="press === `merge`" :label="t(`row.merge`)" size="small" tier="quiet" :loading="busy === item.id" :disabled="busy !== undefined" @click="emit(`write`, item, `merge`)" />
            <Button v-else-if="press === `close`" :label="t(`row.closeFixed`)" size="small" tier="quiet" :loading="busy === item.id" :disabled="busy !== undefined" @click="emit(`write`, item, `close`)" />
            <Button v-else-if="press === `reopen`" :label="t(`row.reopen`)" size="small" tier="quiet" :loading="busy === item.id" :disabled="busy !== undefined" @click="emit(`write`, item, `reopen`)" />
        </template>
        <template #below>
            <!-- What was written and what it changes on one side; where it stands and what else can be done on the other,
                 which a narrow pane stacks first: what was written can be long. A batch says what is wrong first; there is
                 little else to press on one. -->
            <div class="@container pt-1 pb-2">
                <div :class="item.alerts ? `flex flex-col gap-2` : `flex flex-col gap-4 @3xl:flex-row @3xl:gap-8`">
                    <AlertList v-if="item.alerts" :item="item" />
                    <div class="flex flex-col gap-4" :class="item.alerts ? `` : `@3xl:order-last @3xl:w-1/3`">
                        <PullFacts v-if="item.pull" :pull="item.pull" />
                        <div class="flex flex-wrap gap-2">
                            <Button v-for="action in presses" :key="action.id" :label="action.label" size="small" tier="boring" :disabled="action.disabled" @click="action.run($event.currentTarget as HTMLElement)">
                                <template #icon><Icon :name="action.icon" /></template>
                            </Button>
                        </div>
                    </div>
                    <ItemEvidence v-if="item.alerts === undefined" class="@3xl:flex-1" :item="item" :open="open" :now="now" />
                </div>
            </div>
        </template>
    </DisclosureRow>
</template>
