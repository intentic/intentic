<script setup lang="ts">
import { FRESH_KINDS, type FreshKind } from "@intentic/sandbox-contract/schemas/agent";
import { SegmentedControl, ui } from "@intentic/ui";
import ChatDockLine from "../../dock/ChatDockLine.vue";
import { FRESH_ICONS } from "../../../../models/fleet/freshKinds";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { providerCommands } from "../../../../models/providers/providerCatalog";
import { refreshFreshDraft, switchFreshKind, unlinkFresh,freshKindsOf } from "../../../../models/fleet/freshSession";
import { useAgents } from "../../../../models/fleet/useAgents";

/* A fresh session not sent yet (freshSession.ts), a line of the dock: whose work it opens on, that it carries none of
   that conversation, what it is for (switching swaps the ask while the reader has not written over it), and the way
   back to an ordinary chat. Gone once the first message is taken, when the transcript's own line says it (ChatFreshLine). */

const t = useT();
const { conversation } = usePaneView();
const { agentById } = useAgents();

const pending = computed(() => conversation.value.pendingFreshOf.value);
const origin = computed(() => (pending.value === undefined ? undefined : agentById(pending.value.conversationId)));
const originTitle = computed(() => (origin.value === undefined ? t(`agents.freshSession.anotherChat`) : agentDisplayTitle(origin.value)));

// Booked for the end of the origin's turn still at work (freshSession.ts canScheduleFresh): the Send books it, and the
// strip says when it starts, since the send's own label names only the agent it waits for.
const afterTurn = computed(() => {
    const later = conversation.value.sendLater.value;
    return later?.kind === `after` && later.turn === true && later.conversationId === pending.value?.conversationId;
});

// Only the kinds this work can take: a check needs changes to look at (or, on work still being made, books itself for
// the end of its turn), the reader's own ask takes any copy.
const kinds = computed(() => (origin.value === undefined ? FRESH_KINDS : freshKindsOf(origin.value)));
const options = computed(() => kinds.value.map((kind) => ({ value: kind, label: t(`agents.freshSession.kind.${kind}`), icon: FRESH_ICONS[kind] })));
const kind = computed({
    get: (): FreshKind => pending.value?.kind ?? `ask`,
    set: (next: FreshKind) => void switchFreshKind(conversation.value, origin.value, next),
});

// A provider picked after the strip wrote its ask may name its reviewer otherwise: the untouched ask follows it.
const provider = computed(() => conversation.value.selection.provider.value);
watch(provider, (_now, before) => {
    if (pending.value !== undefined && before !== undefined) {
        void refreshFreshDraft(conversation.value, providerCommands.value[before] ?? []);
    }
});
</script>

<template>
    <ChatDockLine
        v-if="pending !== undefined"
        seat="fresh"
        :about="`fresh:${pending.conversationId}`"
        icon="link"
        tone="on"
        :title="t(`agents.freshSession.onWork`, { title: originTitle })"
        prose
        :hint="{ title: t(`agents.freshSession.howItWorks`), note: t(`agents.freshSession.howItWorksNote`) }"
        data-fresh-draft
    >
        <template v-if="afterTurn" #detail>
            <span data-fresh-after-turn v-tooltip.top="{ title: t(`agents.freshSession.afterTurnTitle`), note: t(`agents.freshSession.afterTurnSkips`) }">{{ t(`agents.freshSession.startsAfterTurn`) }}</span>
        </template>
        <template #tail>
            <button
                type="button"
                :class="ui.iconButton({ size: `sm`, tone: `subtle` })"
                :aria-label="t(`agents.freshSession.unlink`)"
                v-tooltip.top="{ title: t(`agents.freshSession.unlink`), note: t(`agents.freshSession.unlinkNote`) }"
                @click="unlinkFresh(conversation)"
            >
                <Icon name="link-broken" class="text-2xs" />
            </button>
        </template>
        <template v-if="options.length > 1" #actions><SegmentedControl v-model="kind" :options="options" size="xs" class="shrink-0" /></template>
    </ChatDockLine>
</template>
