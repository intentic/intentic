<!-- Approved work standing still until the reader clears what stopped it (a login page, a passcode): one card for all that one
thing stopped, answered once. The foot reads in the order it is done: open the browser, clear it, continue. -->
<script setup lang="ts">
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { appLink, Button, Icon, ui } from "@intentic/extension-ui";
import { computed } from "vue";
import ActionBody from "../ActionBody.vue";
import { host } from "../host";
import ItemFacts from "../ItemFacts.vue";
import PostBody from "../PostBody.vue";
import RejectButton from "../RejectButton.vue";
import RunLink from "../RunLink.vue";
import { headlineOf as headline } from "../writes/continueAll";
import { t } from "../i18n.js";
import CardLayout from "./CardLayout.vue";
import ReasonStrip from "./ReasonStrip.vue";

const { group } = defineProps<{
    group: readonly [ApprovalSummary, ...ApprovalSummary[]];
    /** The chat that prepared the one it leads with. */
    maker?: ApprovalMaker | undefined;
    canShip: boolean;
    busy: boolean;
}>();
const emit = defineEmits<{ continue: []; reject: [item: ApprovalSummary] }>();

const first = computed(() => group[0]);
const alone = computed(() => group.length === 1);
const browsers = host().links.browsers();
const browsersLink = appLink(host().href(browsers), () => host().navigate(browsers));
</script>

<template>
    <CardLayout>
        <template #facts><ItemFacts :item="first" :maker="alone ? maker : undefined" /></template>

        <ReasonStrip tone="warning">{{ first.error ?? t(`approvalsView.blockedNoReason`) }}</ReasonStrip>
        <template v-if="alone">
            <PostBody v-if="first.kind === `post`" :post="first" brief />
            <ActionBody v-else :action="first" folded />
        </template>
        <!-- Each still its own to drop; clearing the one thing frees them all. -->
        <ul v-else class="flex flex-col gap-1 text-xs">
            <li v-for="item in group" :key="item.id" class="flex min-h-8 items-center gap-2">
                <span class="min-w-0 flex-1 wrap-break-word text-content">{{ headline(item) }}</span>
                <button
                    v-if="canShip"
                    type="button"
                    :class="ui.iconButton({ tone: `danger` })"
                    :aria-label="t(`approvalsView.discardItem`, { item: headline(item) })"
                    v-tooltip.top="t(`approvalsView.discard`)"
                    @click="emit(`reject`, item)"
                >
                    <Icon name="trash" />
                </button>
            </li>
        </ul>

        <template v-if="first.conversationId" #when><RunLink :item="first" /></template>
        <template v-if="canShip" #actions>
            <RejectButton v-if="alone" :item="first" @reject="emit(`reject`, first)" />
            <Button as="a" v-bind="browsersLink" :label="t(`approvalsView.openBrowsers`)" size="small" thumb tier="boring">
                <template #icon><Icon name="globe" /></template>
            </Button>
            <Button
                :label="alone ? t(`approvalsView.continue`) : t(`approvalsView.continueAll`, { count: group.length })"
                :aria-label="t(`approvalsView.continueItem`, { item: headline(first) })"
                size="small"
                thumb
                tier="accent"
                :disabled="busy"
                @click="emit(`continue`)"
            >
                <template #icon><Icon name="play" /></template>
            </Button>
        </template>
    </CardLayout>
</template>
