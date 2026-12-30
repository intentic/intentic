<!-- A post or an action owing a yes, or one that was tried and broke: the same card, a broken one leading with its reason in a
sentence and lighting what would get it done: an agent on the cause, or another go once one has been. -->
<script setup lang="ts">
import { type ApprovalFix, type ApprovalMaker, type ApprovalSummary, fixable } from "@intentic/sandbox-contract/schemas/approvals";
import { type AgentRunBooking, AgentRunButton, type AgentRunChoice, appLink, Button, fixStanceWords, Icon, ui, useAgentRunPick } from "@intentic/extension-ui";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { FIX_JOB } from "@intentic/sandbox-contract/state/fixes/job-on-ladder";
import { computed } from "vue";
import ActionBody from "../ActionBody.vue";
import ApproveControl from "../ApproveControl.vue";
import { type NextStep, nextStepOf, toldOf } from "../failure/failure";
import FailureDetails from "../failure/FailureDetails.vue";
import FixChip from "../failure/FixChip.vue";
import ItemFacts from "../ItemFacts.vue";
import { host } from "../host";
import type { PostSize } from "../postText";
import ScheduleControl from "../ScheduleControl.vue";
import ApprovalMark from "../rows/ApprovalMark.vue";
import RejectButton from "../rows/RejectButton.vue";
import RunLink from "../RunLink.vue";
import { headlineOf as headline } from "../writes/bulkRun";
import { t } from "../i18n.js";
import AskCard from "./AskCard.vue";
import ReasonStrip from "./ReasonStrip.vue";

const { item, title, canShip, length, fix, mendable = false } = defineProps<{
    item: ApprovalSummary;
    /** What a yes does. */
    title: string;
    logo?: string | undefined;
    platform: string;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
    canShip: boolean;
    disabled: boolean;
    /** A post's length against its platform's limit, once there is something to say about it. */
    length?: PostSize | undefined;
    /** The agent's own remark about a post, where the platform publishes no title (postText.ts). */
    note?: string | undefined;
    /** The agent that was on what stopped it and is through with it. */
    fix?: ApprovalFix | undefined;
    /** Whether this sandbox can put an agent on a failure at all. */
    mendable?: boolean;
    /** Such a press is under way on this item. */
    mending?: boolean;
}>();
const emit = defineEmits<{
    approve: [];
    passkey: [];
    reject: [];
    reschedule: [at: number | undefined];
    fix: [pick: AgentRunChoice | undefined, resume: FixResume | undefined, booking: AgentRunBooking | undefined];
}>();

const told = computed(() => toldOf(item));
const mended = computed(() => fix?.stance === `landed`);
// Nothing left to put an agent on once its fix is in: another go says whether that was all of it.
const offered = computed(() => canShip && mendable && fixable(item) && !mended.value);
const next = computed(() => nextStepOf(fix, offered.value));
// The ways on from a failure, the one to take last, where every card's answer stands.
const steps = computed((): readonly NextStep[] => {
    if (item.status !== `failed`) {
        return [];
    }
    return offered.value ? [next.value === `fix` ? `retry` : `fix`, next.value] : [`retry`];
});
const picker = useAgentRunPick(
    () => host().models,
    FIX_JOB,
    () => (fix === undefined ? undefined : { summary: fixStanceWords(fix).label, continuable: fix.stance === `ended` }),
);
const startFix = (): void => {
    emit(`fix`, picker.overridden.value ? picker.model.value : undefined, picker.resume.value, picker.booking.value);
    picker.clear();
};

// Where the account says it may post longer: its own row, open on its settings.
const longer = computed(() => {
    const account = length?.refused === true ? length.account : undefined;
    if (account === undefined || item.kind !== `post`) {
        return undefined;
    }
    const settings = host().links.capabilities(item.platform.toLowerCase(), { query: { edit: account } });
    return appLink(host().href(settings), () => host().navigate(settings));
});
const timed = computed(() => canShip || item.scheduledAt !== undefined);
// No foot at all where it would hold nothing, or the card ends on an empty line.
const footed = computed(() => length !== undefined || (item.status === `failed` ? fix !== undefined && !mended.value : timed.value));
</script>

<template>
    <AskCard :title="title">
        <template #lead="{ mark }"><ApprovalMark :item="item" :name="platform" :logo="logo" :size="mark" /></template>
        <template #facts><ItemFacts :item="item" :maker="maker" /></template>

        <template v-if="item.status === `failed`">
            <ReasonStrip v-if="mended && fix" tone="success">{{ t(`failure.mended`) }} <RunLink :item="fix">{{ t(`failure.seeFix`) }}</RunLink></ReasonStrip>
            <ReasonStrip v-else tone="danger">{{ told.words }}</ReasonStrip>
            <p v-if="mended" class="max-w-read text-sm text-muted wrap-anywhere">{{ told.words }}</p>
        </template>
        <!-- A post is changed where it is read, a broken one too: retrying sends it as it now reads. -->
        <slot v-if="item.kind === `post`" name="words" />
        <ActionBody v-else-if="item.status !== `failed`" :action="item" />
        <FailureDetails v-if="item.status === `failed`" :item="item" />
        <p v-if="note" class="max-w-read text-xs text-muted">
            <span class="font-medium">{{ t(`approvalsView.agentsNote`) }}</span> {{ note }}
        </p>

        <template v-if="footed" #when>
            <FixChip v-if="fix && !mended" :fix="fix" />
            <ScheduleControl v-if="item.status !== `failed` && timed" :at="item.scheduledAt" :label="headline(item)" :fixed="!canShip" @change="(at) => emit(`reschedule`, at)" />
            <span v-if="length" class="tabular-nums" :class="length.over ? `text-danger` : ``">{{ length.words }}</span>
            <a v-if="canShip && longer" v-bind="longer" :class="ui.textButton()">{{ t(`approvalsView.allowLonger`) }}</a>
        </template>
        <template v-if="canShip" #actions>
            <RejectButton class="flex-auto" :item="item" @reject="emit(`reject`)" />
            <template v-for="step in steps" :key="step">
                <AgentRunButton
                    v-if="step === `fix`"
                    class="flex-auto"
                    :label="t(`failure.fix`)"
                    :picker="picker"
                    icon="sparkles"
                    thumb
                    :tier="next === step ? `accent` : `boring`"
                    :loading="mending"
                    :disabled="disabled || mending"
                    @run="startFix"
                />
                <Button
                    v-else
                    class="flex-auto"
                    :label="t(`approvalsView.retry`)"
                    :aria-label="t(`approvalsView.retryItem`, { item: headline(item) })"
                    size="small"
                    thumb
                    :tier="next === step ? `accent` : `boring`"
                    :disabled="disabled || mending || length?.refused"
                    @click="emit(`approve`)"
                >
                    <template #icon><Icon name="refresh" /></template>
                </Button>
            </template>
            <ApproveControl v-if="item.status !== `failed`" :item="item" :label="headline(item)" :disabled="disabled || length?.refused === true" @approve="emit(`approve`)" @passkey="emit(`passkey`)" />
        </template>
    </AskCard>
</template>
