<!-- What an opened item says of itself under its title: where it goes and as whom, where the board's own line does not say so; when
it broke and how often it was tried; and the ways to what it answers and to the chat it came from. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, Icon, timeAgo, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { triesOf } from "./failure/failure";
import { host } from "./host";
import { destinationOf } from "./postText";
import { t } from "./i18n.js";

const { item, maker } = defineProps<{
    item: ApprovalSummary;
    /** Where it goes and as whom. */
    place?: string | undefined;
    /** The chat that prepared it. */
    maker?: ApprovalMaker | undefined;
}>();

// How it stands, in the state's own ink: only for what is wrong, since the board's line says since when of the rest.
const standing = computed<{ readonly words: string; readonly ink: string } | undefined>(() => {
    const stopped = item.finishedAt ?? item.startedAt;
    if (item.status === `failed`) {
        return { words: stopped === undefined ? t(`approvalsView.failed`) : t(`approvalsView.failedWhen`, { when: timeAgo(stopped) }), ink: `text-danger` };
    }
    if (item.status === `blocked`) {
        return { words: stopped === undefined ? t(`approvalsView.needsYou`) : t(`approvalsView.stoppedWhen`, { when: timeAgo(stopped) }), ink: `text-warning` };
    }
    return undefined;
});
// Said on the line that says it failed: the third failure of one thing is another matter than its first.
const tries = computed(() => (item.status === `failed` ? triesOf(item) : undefined));
const answers = computed(() => (item.kind === `post` && item.target !== undefined ? destinationOf(item.target).href : undefined));
const chat = computed(() => {
    const id = maker?.conversationId;
    return id === undefined ? undefined : appLink(host().href(host().links.agent(id)), () => host().chat.openAgent(id));
});
</script>

<template>
    <p v-if="standing || place || answers || chat" class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted">
        <span v-if="standing"
            ><span :class="standing.ink">{{ standing.words }}</span><template v-if="tries"> · {{ t(`failure.tried`, { count: tries }, tries) }}</template></span
        >
        <span v-if="place">{{ place }}</span>
        <a v-if="answers" :href="answers" target="_blank" rel="noopener" :class="ui.textButton({ size: `xs` })" v-tooltip.top="answers"
            >{{ t(`approvalsView.seeThread`) }}<Icon name="external-link" class="text-2xs"
        /></a>
        <a v-if="chat" v-bind="chat" :class="ui.textButton({ size: `xs` })" v-tooltip.top="maker?.title">{{ t(`approvalsView.seeMaker`) }}</a>
    </p>
</template>
