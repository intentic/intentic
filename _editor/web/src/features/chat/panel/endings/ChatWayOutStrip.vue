<script setup lang="ts">
import { Button, Icon, type Tip } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, watch } from "vue";
import { type WayOut, type WayOutKind, wayOutCut } from "../../../../models/conversations/endings/wayOut";
import { useAccessWall } from "../../../../models/conversations/endings/accessWall";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { turnFailureTelemetry } from "../../../../models/agent-status/turnFailureTelemetry";
import { useAgents } from "../../../../models/fleet/useAgents";
import { useSandbox } from "../../../../client/sandbox/useSandbox";
import { useMoveHere } from "../../session/chatPresses";
import ChatChooseModelButton from "../../models/ChatChooseModelButton.vue";
import ChatDockLine from "../../dock/ChatDockLine.vue";

/* THE WAYS OUT OF A WALL THE SAME TURN KEEPS HITTING (wayOut.ts): drawn where Continue would be, on the same card, once
   the daemon has withdrawn Continue because pressing it again would only fail the same way. Every way is a press, and
   nothing here goes by itself. The bright one carries the conversation into a new one, which gets a copy of the
   workspace of its own; another model and one more try here stand beside it. One its runner can't take is moved here
   instead, and goes on by that press. The failure's own row above holds what happened in full, and its details hold (and
   copy) what the sandbox said, so this card says only how it repeats, or which runner it is. */

const props = defineProps<{ wayOut: WayOut }>();

const t = useT();
const { conversation, messages, waiting, forkAt, continueTurn } = usePaneView();
// A press on its way, or held until the sandbox answers.
const continuing = computed(() => conversation.value.turn.continuing.value || conversation.value.held.standing.value);
const { activeSandboxId } = useSandbox();
const { agentById } = useAgents();
const card = computed(() => agentById(conversation.value.conversationId));
// No account of the provider can serve this conversation (accessWall.ts): the card over the composer then asks a person
// for that fix, which gets past the wall where these could not.
const accessWall = useAccessWall();
const shown = computed(() => accessWall.value === undefined);

const { busy: moving, failure: moveRefused, press: moveHere } = useMoveHere(() => conversation.value);
const moveFailure = computed(() => moveRefused.value?.detail ?? moveRefused.value?.title);

const status = computed(() => {
    const { layer, repeats } = props.wayOut;
    if (layer === `runner`) {
        return moveFailure.value ?? t(`chat.wayOut.runner`, { runner: card.value?.runner ?? conversation.value.runner.value ?? `` });
    }
    if (layer === `workspace`) {
        return repeats >= 2 ? t(`chat.wayOut.workspaceRepeated`, { count: repeats }) : t(`chat.wayOut.workspace`);
    }
    return t(`chat.wayOut.repeated`, { count: repeats });
});

const offers = (way: WayOutKind): boolean => props.wayOut.ways.includes(way);
const tierOf = (way: WayOutKind): `accent` | `boring` | `quiet` => (way === props.wayOut.recommended ? `accent` : way === `retry` ? `quiet` : `boring`);
// Words the refusal handed back wait under their own press (ChatHeldMessages), which sends exactly them: this one would be
// a second press for the same attempt.
const retryOffered = computed(() => offers(`retry`) && waiting.value.length === 0);
// The ways on offer, quiet to bright: the recommended one stands last, where every line of the dock keeps its lit press.
const RANK = { quiet: 0, boring: 1, accent: 2 } as const;
const ways = computed(() =>
    ([`retry`, `otherModel`, `newConversation`, `moveHere`] as const)
        .filter((way) => (way === `retry` ? retryOffered.value : offers(way)))
        .toSorted((a, b) => RANK[tierOf(a)] - RANK[tierOf(b)]),
);

const sandboxOf = (): string | undefined => card.value?.sandboxId ?? activeSandboxId.value;
watch(
    () => (shown.value && card.value !== undefined ? props.wayOut : undefined),
    (way) => {
        if (way !== undefined && card.value !== undefined) {
            turnFailureTelemetry.shown(card.value, sandboxOf(), way);
        }
    },
    { immediate: true },
);
const taken = (way: WayOutKind, id: string, since: number | undefined): void => {
    turnFailureTelemetry.taken(way, props.wayOut, { sandbox: sandboxOf(), id, since });
};

// A new conversation, carrying this one: cut above the person's last words when nothing answered them, so they reopen in
// its composer for a press of Send, else the whole of it. A conversation with a copy of its own takes its files as they
// were there; one in the shared tree has the workspace as it is. Words a refusal handed back to the queue go with it.
const newSessionHint = computed((): Tip => ({ title: t(`chat.wayOut.newTitle`), note: t(`chat.wayOut.newNote`) }));
const startNew = (): void => {
    const fork = forkAt(wayOutCut(messages.value), conversation.value.isolated.value ? `then` : `now`);
    if (fork === undefined) {
        return;
    }
    const held = waiting.value.filter((message) => message.voice === `person` && message.continues !== true).map((message) => message.text);
    if (fork.draft.value === `` && held.length > 0) {
        fork.draft.value = held.join(`\n\n`);
    }
    taken(`newConversation`, fork.conversationId, undefined);
};

const move = (): void => {
    taken(`moveHere`, conversation.value.conversationId, card.value?.updatedAt);
    void moveHere();
};

const retryHint = computed((): Tip => ({ title: t(`chat.wayOut.tryTitle`), note: t(props.wayOut.layer === `runner` ? `chat.wayOut.tryRunnerNote` : `chat.wayOut.tryNote`) }));
const retry = (): void => {
    if (continuing.value) {
        return;
    }
    taken(`retry`, conversation.value.conversationId, card.value?.updatedAt);
    void continueTurn();
};
</script>

<template>
    <!-- The wall a press here would only hit again, and the ways past it, the one this layer recommends lit and last. -->
    <ChatDockLine v-if="shown" seat="stopped" :about="`${conversation.conversationId}:${wayOut.layer}`" icon="repeat" tone="warning" :title="status" prose role="status" data-way-out :data-layer="wayOut.layer">
        <template #actions>
            <template v-for="way in ways" :key="way">
                <Button
                    v-if="way === `retry`"
                    size="small"
                    thumb
                    :tier="tierOf(`retry`)"
                    :disabled="continuing || moving"
                    :loading="continuing"
                    v-tooltip.top="retryHint"
                    @click="retry"
                >
                    {{ t(`chat.wayOut.tryAgain`) }}
                </Button>
                <ChatChooseModelButton
                    v-else-if="way === `otherModel`"
                    :tier="tierOf(`otherModel`) === `accent` ? `accent` : `boring`"
                    :label="t(`chat.wayOut.otherModel`)"
                    @click="taken(`otherModel`, conversation.conversationId, card?.updatedAt)"
                />
                <Button v-else-if="way === `moveHere`" size="small" thumb :tier="tierOf(`moveHere`)" :disabled="moving" :loading="moving" @click="move">
                    <Icon name="box" />{{ t(`chat.chatPlacementMenu.moveHere`) }}
                </Button>
                <Button v-else size="small" thumb :tier="tierOf(`newConversation`)" v-tooltip.top="newSessionHint" @click="startNew">
                    <Icon name="fork" />{{ t(`chat.wayOut.newConversation`) }}
                </Button>
            </template>
        </template>
    </ChatDockLine>
</template>
