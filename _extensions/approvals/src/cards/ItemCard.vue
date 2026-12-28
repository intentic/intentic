<!-- A post or an action owing a yes, or one that was tried and broke: the same card, a broken one leading with its reason. -->
<script setup lang="ts">
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, Button, Icon, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import ActionBody from "../ActionBody.vue";
import ApproveControl from "../ApproveControl.vue";
import ItemFacts from "../ItemFacts.vue";
import { host } from "../host";
import type { PostSize } from "../postText";
import RunLink from "../RunLink.vue";
import ScheduleControl from "../ScheduleControl.vue";
import ApprovalMark from "../rows/ApprovalMark.vue";
import RejectButton from "../rows/RejectButton.vue";
import { headlineOf as headline } from "../writes/bulkRun";
import { t } from "../i18n.js";
import AskCard from "./AskCard.vue";
import ReasonStrip from "./ReasonStrip.vue";

const { item, title, canShip, length } = defineProps<{
    item: ApprovalSummary;
    /** What a yes does. */
    title: string;
    logo?: string | undefined;
    platform: string;
    canShip: boolean;
    disabled: boolean;
    /** A post's length against its platform's limit, once there is something to say about it. */
    length?: PostSize | undefined;
    /** The agent's own remark about a post, where the platform publishes no title (postText.ts). */
    note?: string | undefined;
}>();
const emit = defineEmits<{ approve: []; passkey: []; reject: []; reschedule: [at: number | undefined] }>();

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
const footed = computed(() => length !== undefined || (item.status === `failed` ? item.conversationId !== undefined : timed.value));
</script>

<template>
    <AskCard :title="title">
        <template #lead="{ mark }"><ApprovalMark :item="item" :name="platform" :logo="logo" :size="mark" /></template>
        <template #facts><ItemFacts :item="item" /></template>

        <ReasonStrip v-if="item.status === `failed`" tone="danger">{{ item.error ?? t(`approvalsView.failedNoReason`) }}</ReasonStrip>
        <!-- A post is changed where it is read, a broken one too: retrying sends it as it now reads. -->
        <slot v-if="item.kind === `post`" name="words" />
        <ActionBody v-else :action="item" :folded="item.status === `failed`" />
        <p v-if="note" class="max-w-read text-xs text-muted">
            <span class="font-medium">{{ t(`approvalsView.agentsNote`) }}</span> {{ note }}
        </p>

        <template v-if="footed" #when>
            <RunLink v-if="item.status === `failed`" :item="item" />
            <ScheduleControl v-else-if="timed" :at="item.scheduledAt" :label="headline(item)" :fixed="!canShip" @change="(at) => emit(`reschedule`, at)" />
            <span v-if="length" class="tabular-nums" :class="length.over ? `text-danger` : ``">{{ length.words }}</span>
            <a v-if="canShip && longer" v-bind="longer" :class="ui.textButton()">{{ t(`approvalsView.allowLonger`) }}</a>
        </template>
        <template v-if="canShip" #actions>
            <RejectButton class="flex-auto" :item="item" @reject="emit(`reject`)" />
            <Button
                v-if="item.status === `failed`"
                class="flex-auto"
                :label="t(`approvalsView.retry`)"
                :aria-label="t(`approvalsView.retryItem`, { item: headline(item) })"
                size="small"
                thumb
                tier="accent"
                :disabled="disabled || length?.refused"
                @click="emit(`approve`)"
            >
                <template #icon><Icon name="refresh" /></template>
            </Button>
            <ApproveControl v-else :item="item" :label="headline(item)" :disabled="disabled || length?.refused === true" @approve="emit(`approve`)" @passkey="emit(`passkey`)" />
        </template>
    </AskCard>
</template>
