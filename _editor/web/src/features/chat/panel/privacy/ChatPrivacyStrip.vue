<script setup lang="ts">
import { withConversationTrust } from "@intentic/sandbox-contract/schemas/privacy";
import { isPrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { Button, Icon, Notice } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";
import { usePrivacyShield } from "../../../../models/sandbox/usePrivacyShield";
import { useAccess } from "../../../../client/sandbox/access/useAccess";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { here, page } from "../../../../lib/routes/links";
import { privacyStanding } from "./privacyStanding";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { placedRunner } from "../../../../models/placement/runnerPlacement";

// The privacy shield's word on this conversation, above the composer, only when a turn is known to be turned away: a
// runtime it cannot read at all or a runner it cannot reach (said before the send rather than after it), or what it found when the last turn was
// sent (privacyStanding.ts). With it the narrow way through (this conversation only), and once that is granted a quiet
// line that it is, which takes it back. Granting is for whoever runs the shield (the owner, Full access, or someone given
// the Privacy shield), as every change to the policy is; anybody else is told who can, with no press.

const t = useT();
const { conversation, provider, capabilities, queuePaused, lastFailure, resumeQueue, streaming } = usePaneView();
const { reachable } = useSandbox();
const { holds } = useAccess();
const { status, updatePolicy, isSaving } = usePrivacyShield();

const standing = computed(() =>
    privacyStanding(status.value, provider.value, capabilities.value, conversation.value.conversationId, lastFailure.value, placedRunner(conversation.value)),
);
const runsShield = computed(() => holds(`privacy`));
const failed = ref(false);

const grant = async (on: boolean): Promise<void> => {
    const now = standing.value;
    if (now === undefined) {
        return;
    }
    failed.value = false;
    try {
        await updatePolicy((policy) => withConversationTrust(policy, conversation.value.conversationId, now.provider, on));
    } catch {
        // allow(silent-catch): the strip says it failed beside the press; the policy query puts back what is held.
        failed.value = true;
        return;
    }
    // A message the refusal held goes now: letting the provider through is what the press was for, whether the shield
    // refused the turn's route or what it found where it could not mask.
    if (on && queuePaused.value === `refused` && isPrivacyRefusal(lastFailure.value?.code)) {
        await resumeQueue();
    }
};
</script>

<template>
    <Notice v-if="standing?.kind === `refused` || standing?.kind === `found`" tone="warning" icon="shield" size="sm">
        <template v-if="standing.kind === `refused` && standing.runner !== undefined">{{
            t(`chat.chatPaneNotices.privacyRefusedRunner`, { provider: standing.label, runner: standing.runner })
        }}</template>
        <template v-else-if="standing.kind === `refused`">{{ t(`chat.chatPaneNotices.privacyRefused`, { provider: standing.label }) }}</template>
        <template v-else>{{ standing.reason ?? t(`chat.chatPaneNotices.privacyFound`, { provider: standing.label }) }}</template>
        <template v-if="!runsShield">{{ " " }}{{ t(`chat.chatPaneNotices.privacyOthersLetThrough`) }}</template>
        <template v-if="failed">{{ " " }}{{ t(`chat.chatPaneNotices.privacyGrantFailed`) }}</template>
        <template #actions>
            <Button
                v-if="runsShield"
                size="small"
                thumb
                tier="quiet"
                :disabled="!reachable || isSaving || streaming"
                v-tooltip.top="{
                    title: t(`chat.chatPaneNotices.privacyLetReadTitle`),
                    note: t(`chat.chatPaneNotices.privacyLetReadNote`),
                }"
                @click="grant(true)"
            >
                {{ t(`chat.chatPaneNotices.privacyLetRead`, { provider: standing.label }) }}
            </Button>
            <Button :as="RouterLink" :to="here(page.sandboxSettings(`privacy-shield`))" size="small" thumb tier="quiet">{{ t(`chat.chatPaneNotices.privacySafety`) }}</Button>
        </template>
    </Notice>
    <!-- Granted: said for as long as it holds, since this conversation's reads leave unmasked while it does. -->
    <div v-else-if="standing?.kind === `granted`" class="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-card px-3 py-2 text-left text-2xs text-muted shadow-sm">
        <Icon name="shield" class="shrink-0" />
        <span class="min-w-[14rem] flex-1">
            {{ t(`chat.chatPaneNotices.privacyGranted`, { provider: standing.label }) }}
            <template v-if="failed">{{ " " }}{{ t(`chat.chatPaneNotices.privacyGrantFailed`) }}</template>
        </span>
        <Button
            v-if="runsShield"
            size="small"
            thumb
            tier="quiet"
            class="shrink-0"
            :disabled="!reachable || isSaving"
            v-tooltip.top="{ title: t(`chat.chatPaneNotices.privacyTakeBackTitle`) }"
            @click="grant(false)"
        >
            {{ t(`chat.chatPaneNotices.privacyTakeBack`) }}
        </Button>
    </div>
</template>
