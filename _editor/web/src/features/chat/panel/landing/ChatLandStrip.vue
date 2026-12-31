<!-- THIS CHAT'S UNLANDED WORK AND ITS PRESS, just above the composer where the eye goes after the last reply: the board
     card's Land now (or a collaborator's Request land), so a reader who opened the chat instead of landing it from the
     board lands it here, without going back. What it shows and when is landStrip.ts's. -->
<script setup lang="ts">
import { Button, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { useRouter } from "vue-router";
import { here, page } from "../../../../lib/routes/links";
import { useTier } from "../../../../client/sandbox/useTier";
import { attentionReason } from "../../../../models/agent-status/agentStatus-attention";
import { agentDisplayTitle, keptSeparate } from "../../../../models/agent-status/agentStatus-meta";
import { landFromMenu } from "../../../../models/fleet/presses/landPress";
import { pendingOn } from "../../../../models/fleet/useAgents-provisional";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { useVocabulary } from "../../../../workbench/views/vocabulary";
import { navigateInApp } from "../../../../workbench/window/mainWindow";
import AgentLandPress from "../../../../parts/fleet/AgentLandPress.vue";
import { useCardRequests } from "../../../../models/fleet/presses/cardRequests";
import type { LandStrip } from "./landStrip";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import { useLandingLine } from "../../../../parts/fleet/landingLine";

const props = defineProps<{ agent: FleetAgent; strip: LandStrip }>();

const t = useT();
const words = useVocabulary();
const router = useRouter();
const { canShip } = useTier();
// "Landing…", with how long the land has run once it outlasts a blip.
const landingLine = useLandingLine(() => props.agent);

// The collaborator's ask goes to the daemon the way the board card's does, held in the same ledger entry, so a press
// here and one on the card or the review page hold each other.
const { requesting, requestLand } = useCardRequests(
    () => props.agent,
    () => agentDisplayTitle(props.agent),
);

// The review page, where the whole diff is read and a refused land is sorted out; from a popped-out chat it opens in the
// main window (navigateInApp).
const openReview = (): void => navigateInApp(router, here(page.agent(props.agent.id)));

// The card's own land: a refusal is said as a toast, since no board strip is here to carry it (landFromMenu).
const land = (): void => void landFromMenu(props.agent, `land`);

const landDisabled = computed(() => pendingOn(props.agent.id, props.agent.sandboxId) !== undefined);
const landHint = computed((): Tip => ({ title: t(`agents.agentDetail.toWorkspace`) }));
const requestHint = computed((): Tip => ({ title: t(`agents.agentDetail.needsMaintainer`), note: t(`agents.agentDetail.asksOnTheirBoard`) }));

// Work the reader told this chat to keep out of the files: the line says so and its land stays within reach, unlit.
const separate = computed(() => keptSeparate(props.agent));
const diff = computed(() => (props.strip.kind === `ready` ? props.strip.diff : undefined));
// A refused land, in the board card's own words: its corner's chip ("Land conflict", or "Your edits" when the reader's
// own uncommitted files refused it) and its press's verb.
const conflict = computed(() => ({
    chip: attentionReason(props.agent) ?? t(`agents.agentStatus.landConflict`),
    verb: t(`agents.agentStatus.seeWhatBlocked`),
}));
</script>

<template>
    <!-- The work waiting to land, its land under way, or its land refused: one line of the dock, as the board card says it. -->
    <ChatDockLine
        v-if="strip.kind === `ready`"
        seat="land"
        :about="`${agent.id}:ready`"
        icon="git-branch"
        :tone="separate ? `quiet` : `done`"
        :title="separate ? t(`agents.agentStatus.keptSeparate`) : words.readyToLand"
        role="status"
        data-land-strip
    >
        <template v-if="diff !== undefined" #meta>
            <span>{{ t(`chat.chatLandStrip.files`, { count: diff.files }, diff.files) }}</span>
            <span class="text-success">+{{ diff.insertions }}</span>
            <span class="text-danger">−{{ diff.deletions }}</span>
        </template>
        <template #actions>
            <Button size="small" thumb tier="boring" class="whitespace-nowrap" @click="openReview">{{ words.review }}</Button>
            <AgentLandPress
                thumb
                :can-ship="canShip"
                :agent="agent"
                :land-disabled="landDisabled"
                :requesting="requesting"
                :land-hint="landHint"
                :request-hint="requestHint"
                :lit="!separate"
                @land="land"
                @request="requestLand"
            />
        </template>
    </ChatDockLine>
    <ChatDockLine
        v-else-if="strip.kind === `landing`"
        seat="land"
        :about="`${agent.id}:landing`"
        icon="spinner"
        spin
        tone="busy"
        :title="landingLine"
        role="status"
        data-land-strip
    />
    <ChatDockLine
        v-else
        seat="land"
        :about="`${agent.id}:refused`"
        icon="exclamation-triangle"
        tone="warning"
        :title="conflict.chip"
        role="status"
        data-land-strip
    >
        <!-- The one way on from a refused land: its review, where the conflict is read and fixed. -->
        <template #actions>
            <Button size="small" thumb tier="accent" class="whitespace-nowrap" @click="openReview">{{ conflict.verb }}</Button>
        </template>
    </ChatDockLine>
</template>
