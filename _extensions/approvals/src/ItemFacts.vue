<!-- The one quiet line under an item's title: how it stands and since when, who it acts as, and the ways to what it answers and to
the chat it came from. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, Icon, timeAgo, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import { triesOf } from "./failure/failure";
import { host } from "./host";
import { destinationOf } from "./postText";
import { t } from "./i18n.js";

const { item, maker } = defineProps<{ item: ApprovalSummary; /** The chat that prepared it. */ maker?: ApprovalMaker | undefined }>();

// How it stands, in the state's own ink when something is wrong: read before the title is, on a page of cards alike.
const standing = computed<{ readonly words: string; readonly ink: string } | undefined>(() => {
    const stopped = item.finishedAt ?? item.startedAt;
    if (item.status === `failed`) {
        return { words: stopped === undefined ? t(`approvalsView.failed`) : t(`approvalsView.failedWhen`, { when: timeAgo(stopped) }), ink: `text-danger` };
    }
    if (item.status === `blocked`) {
        return { words: stopped === undefined ? t(`approvalsView.needsYou`) : t(`approvalsView.stoppedWhen`, { when: timeAgo(stopped) }), ink: `text-warning` };
    }
    return item.createdAt === undefined ? undefined : { words: t(`approvalsView.proposed`, { createdAt: timeAgo(item.createdAt) }), ink: `` };
});
// Said on the line that says it failed: the third failure of one thing is another matter than its first.
const tries = computed(() => (item.status === `failed` ? triesOf(item) : undefined));
const role = computed(() => (item.actsAs === undefined ? undefined : `${t(`approvalMeta.as`)} ${item.actsAs}`));
const answers = computed(() => (item.kind === `post` && item.target !== undefined ? destinationOf(item.target).href : undefined));
const chat = computed(() => {
    const id = maker?.conversationId;
    return id === undefined ? undefined : appLink(host().href(host().links.agent(id)), () => host().chat.openAgent(id));
});
</script>

<template>
    <span class="block">
        <span v-if="standing" :class="standing.ink">{{ standing.words }}</span>
        <template v-if="tries"><span class="text-subtle"> · </span>{{ t(`failure.tried`, { count: tries }, tries) }}</template>
        <template v-if="role"><span v-if="standing" class="text-subtle"> · </span>{{ role }}</template>
        <template v-if="answers">
            <span v-if="standing || role" class="text-subtle"> · </span>
            <a :href="answers" target="_blank" rel="noopener" :class="ui.textButton({ inline: true })" v-tooltip.top="answers"
                >{{ t(`approvalsView.seeThread`) }}<Icon name="external-link" class="ml-1 text-2xs"
            /></a>
        </template>
        <template v-if="chat">
            <span v-if="standing || role || answers" class="text-subtle"> · </span>{{ t(`approvalMeta.from`) }}
            <a v-bind="chat" :class="ui.textButton({ inline: true })">{{ maker?.title ?? t(`approvalMeta.unnamedChat`) }}</a>
        </template>
    </span>
</template>
