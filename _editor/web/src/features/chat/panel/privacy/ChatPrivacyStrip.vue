<script setup lang="ts">
import { withConversationTrust } from "@intentic/sandbox-contract/schemas/privacy";
import { isPrivacyRefusal } from "@intentic/sandbox-contract/schemas/privacy-egress";
import { Button } from "@intentic/ui";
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
import ChatDockLine from "../../dock/ChatDockLine.vue";

// The privacy shield's word on this conversation, a line of the dock, only when a turn is known to be turned away: a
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
// What it did not do, and why under it; what it found in what the turn reads is the daemon's own sentence, whole.
const refusal = computed((): { title: string; why?: string } | undefined => {
    const now = standing.value;
    if (now?.kind === `found`) {
        return { title: now.reason ?? t(`chat.chatPaneNotices.privacyFound`, { provider: now.label }) };
    }
    if (now?.kind !== `refused`) {
        return undefined;
    }
    const { runner, label } = now;
    return runner === undefined
        ? { title: t(`chat.chatPaneNotices.privacyRefused`, { provider: label }), why: t(`chat.chatPaneNotices.privacyRefusedWhy`) }
        : { title: t(`chat.chatPaneNotices.privacyRefusedRunner`, { runner }), why: t(`chat.chatPaneNotices.privacyRefusedRunnerWhy`, { provider: label, runner }) };
});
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
        // the strip says it failed beside the press; the policy query puts back what is held.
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
    <ChatDockLine
        v-if="standing?.kind === `refused` || standing?.kind === `found`"
        seat="shield"
        :about="`${standing.kind}:${standing.provider}`"
        icon="shield"
        tone="warning"
        :title="refusal?.title ?? ``"
        prose
    >
        <template v-if="refusal?.why !== undefined || !runsShield || failed" #detail>
            <p v-if="refusal?.why !== undefined">{{ refusal.why }}</p>
            <p v-if="!runsShield">{{ t(`chat.chatPaneNotices.privacyOthersLetThrough`) }}</p>
            <p v-if="failed" role="alert" class="text-danger">{{ t(`chat.chatPaneNotices.privacyGrantFailed`) }}</p>
        </template>
        <template #actions>
            <Button :as="RouterLink" :to="here(page.sandboxSettings(`privacy-shield`))" size="small" thumb tier="quiet">{{ t(`chat.chatPaneNotices.privacySafety`) }}</Button>
            <Button
                v-if="runsShield"
                size="small"
                thumb
                tier="boring"
                :disabled="!reachable || isSaving || streaming"
                v-tooltip.top="{
                    title: t(`chat.chatPaneNotices.privacyLetReadTitle`),
                    note: t(`chat.chatPaneNotices.privacyLetReadNote`),
                }"
                @click="grant(true)"
            >
                {{ t(`chat.chatPaneNotices.privacyLetRead`, { provider: standing.label }) }}
            </Button>
        </template>
    </ChatDockLine>
    <!-- Granted: said for as long as it holds, since this conversation's reads leave unmasked while it does. -->
    <ChatDockLine
        v-else-if="standing?.kind === `granted`"
        seat="shield"
        :about="`granted:${standing.provider}`"
        icon="shield"
        tone="quiet"
        :title="t(`chat.chatPaneNotices.privacyGranted`, { provider: standing.label })"
        prose
    >
        <template v-if="failed" #detail>
            <p role="alert" class="text-danger">{{ t(`chat.chatPaneNotices.privacyGrantFailed`) }}</p>
        </template>
        <template v-if="runsShield" #actions>
            <Button
                size="small"
                thumb
                tier="quiet"
                :disabled="!reachable || isSaving"
                v-tooltip.top="{ title: t(`chat.chatPaneNotices.privacyTakeBackTitle`) }"
                @click="grant(false)"
            >
                {{ t(`chat.chatPaneNotices.privacyTakeBack`) }}
            </Button>
        </template>
    </ChatDockLine>
</template>
