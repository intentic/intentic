<script setup lang="ts">
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { Icon } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { usePollWhile } from "@intentic/ui/async";
import { computed, nextTick, onBeforeUnmount, provide, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { agentDisplayTitle } from "../../../../models/agent-status/agentStatus-meta";
import { subagentLive, useSubagentRoster } from "../../../../models/fleet/subagentRoster";
import { useAgents } from "../../../../models/fleet/useAgents";
import type { Conversation } from "../../../../models/conversations/session/conversation";
import { tabLabel } from "../../tabs/tabs";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import { subagentTranscript } from "../../../../models/conversations/transcript/agentTranscript";
import ChatPaneTurns from "../pane/ChatPaneTurns.vue";
import { paneSurface } from "../pane/paneSurface";
import { usePaneScroll } from "../pane/paneScroll";
import ChatSubagentBar from "./ChatSubagentBar.vue";
import { showRecord, subagentRecord } from "./subagentRecord";
import { closeSubagent } from "../../../../models/conversations/panel/subagentView";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import { onScreen } from "../../../../workbench/window/onScreen";
import { onSubagentActivity } from "./subagentActivity";
import { agentSeed } from "../../../../models/fleet/useAgents-actions";
import { agentTabOf } from "../../../../models/conversations/panel/useChat-reveal";
import { summonChat } from "../../../../models/conversations/run/summon";

// A SUBAGENT ITS PARENT'S RUNTIME RAN IN-PROCESS, SHOWN IN THE PARENT'S COLUMN (subagentView.ts): its own transcript,
// read from the daemon and drawn by the chat's own turns, with the subagent bar where the composer stands. Nothing here
// sends: the subagent took its ask from the parent's turn and answers to it. Read again every few seconds while it
// works, and once more when it settles, since the daemon has no stream of its own for it.
// A spawned child still waiting for its first turn (ChildStartingRow) is shown here too, having no chat yet: the daemon
// answers its parent's ask as its transcript, and the bar says why it waits. Once the fleet holds it, its own chat takes
// the column, opening on that same ask.

const props = defineProps<{
    // The conversation whose turn ran it, and whose column this is.
    parent: Conversation;
    subagentId: string;
    focused: boolean;
    closable: boolean;
}>();
const emit = defineEmits<{ focus: []; close: [] }>();

const t = useT();

// Keyed by the subagent in the panel, so one record serves this pane for its whole life.
const record = subagentRecord(props.parent, props.subagentId);
const paneView = conversationView(computed(() => record));
provide(PANE_VIEW, paneView);
const { sessions } = useSubagentRoster();
// The parent's surface: the subagent worked in the parent's checkout, and its calls' own calls sit in the parent's record.
provide(
    CHAT_SURFACE,
    paneSurface(
        () => props.parent,
        useRouter(),
        () => sessions.value,
    ),
);

const { agentById } = useAgents();
const parentCard = computed(() => agentById(props.parent.conversationId));
const parentTitle = computed(() => (parentCard.value === undefined ? tabLabel(props.parent) : agentDisplayTitle(parentCard.value)));

// The delegation's card in the parent's transcript, for a subagent the roster has already let go of.
const recorded = computed<TranscriptTool | undefined>(() => {
    const within = (tools: readonly TranscriptTool[]): TranscriptTool | undefined => {
        for (const tool of tools) {
            const found = tool.id === props.subagentId ? tool : within(tool.children ?? []);
            if (found !== undefined) {
                return found;
            }
        }
        return undefined;
    };
    for (const message of props.parent.transcript.messages.value.toReversed()) {
        const found = within(message.tools ?? []);
        if (found !== undefined) {
            return found;
        }
    }
    return undefined;
});
// The roster's record, else what the card recorded of it: a row in the tray and this bar read the same one.
const session = computed<SubagentSession>(() => {
    const rostered = sessions.value.find((entry) => entry.id === props.subagentId);
    if (rostered !== undefined) {
        return rostered;
    }
    const card = recorded.value?.subagent;
    return {
        id: props.subagentId,
        kind: `subagent`,
        conversationId: props.parent.conversationId,
        status: card?.status ?? `completed`,
        startedAt: 0,
        activityAt: 0,
        ...(card?.agentType !== undefined ? { agentType: card.agentType } : {}),
        ...(card?.description !== undefined ? { description: card.description } : {}),
    };
});
const live = computed(() => subagentLive(session.value));
// A spawned child shown while it waited, now a card of the fleet's: a conversation of its own, whose chat replaces this.
const arrived = computed(() => (session.value.kind === `spawned` ? agentById(props.subagentId) : undefined));
watch(
    arrived,
    (card) => {
        if (card === undefined) {
            return;
        }
        closeSubagent(props.parent.conversationId);
        summonChat({ kind: `reveal`, verb: `focus`, entries: [agentTabOf(agentSeed(card))], focus: card.id, caret: false, peek: true });
    },
    { immediate: true },
);

const scroller = ref<HTMLElement | null>(null);
const content = ref<HTMLElement | null>(null);
const { pin } = usePaneScroll({
    scroller,
    content,
    conversationId: () => record.conversationId,
    bare: () => false,
    messageCount: () => paneView.messages.value.length,
    streaming: live,
    grow: () => {},
});

// The first read failed, which is not the same as nothing recorded; a later failed poll keeps what is drawn.
const failed = ref(false);
const drawn: { last: string | undefined } = { last: undefined };
// The fallback for growth no roster move announced (an SDK that reports progress rarely): the read itself rides the
// roster's own push below (2026-10-20, was every 3 s as the only feed).
const POLL_MS = 15_000;
let mounted = true;
const read = async (): Promise<void> => {
    const first = drawn.last === undefined;
    try {
        const rows = await subagentTranscript(props.parent.conversationId, props.subagentId, props.parent.box.value);
        if (!mounted) {
            return;
        }
        showRecord(record, rows, drawn);
        failed.value = false;
        if (first) {
            await nextTick();
            pin();
        }
    } catch {
        failed.value = mounted && drawn.last === undefined;
    } finally {
        record.transcript.loading.value = false;
    }
};
record.transcript.loading.value = true;
void read();
// Read again whenever its roster record moves (the `subagents` push).
onSubagentActivity(
    () => session.value.activityAt,
    () => live.value,
    () => onScreen.value,
    () => void read(),
);
// Read again while it works, as a slow fallback. Out of sight the reads wait, and the window coming back reads at once.
// allow(product-polling): the transcript is the provider's own file, which the `subagents` push (rate-limited) only approximates; a 15 s floor while it works, paused out of sight
usePollWhile(live, { everyMs: POLL_MS, check: read, immediate: false, visible: onScreen });
// Settling reads the last of it once.
watch(live, (now, before) => {
    if (before && !now) {
        void read();
    }
});
onBeforeUnmount(() => {
    mounted = false;
});

// Focusing a pane is the panel's (it focuses the parent's tab), asked for only when the pane is not already the focus.
const takeFocus = (): void => {
    if (!props.focused) {
        emit(`focus`);
    }
};
</script>

<template>
    <div
        class="chat-pane @container relative flex min-h-0 min-w-0 flex-1 flex-col"
        :class="{ 'chat-pane-on': focused }"
        @pointerdown="takeFocus"
        @focusin="takeFocus"
    >
        <!-- The same corner × a split's ChatPane wears. -->
        <button
            v-if="closable"
            type="button"
            class="touch-target absolute top-2 right-2 z-20 flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg bg-card/70 text-subtle backdrop-blur-sm transition-colors hover:bg-overlay hover:text-content"
            :aria-label="t(`chat.chatPane.closePane`)"
            @pointerdown.stop
            @focusin.stop
            @click.stop="emit(`close`)"
        >
            <Icon name="times" class="text-2xs" />
        </button>
        <!-- A block around a column as tall as it at least, for the reason ChatPane's scroller is one. -->
        <div ref="scroller" data-opens-at-end class="chat-scroller flex-1 overflow-x-hidden overflow-y-auto">
            <div ref="content" class="flex min-h-full min-w-0 flex-col">
                <ChatPaneTurns subagent>
                    <template #empty>
                        <p
                            class="m-auto max-w-sm px-4 text-center text-xs"
                            :class="failed ? 'text-danger' : 'text-subtle'"
                            :role="failed ? `alert` : undefined"
                        >
                            {{
                                failed
                                    ? t(`chat.chatSubagentPane.readFailed`)
                                    : live
                                      ? t(`chat.chatSubagentPane.nothingYet`)
                                      : t(`chat.chatSubagentPane.nothingRecorded`)
                            }}
                        </p>
                    </template>
                </ChatPaneTurns>
                <div data-lane-floor class="chat-footer sticky bottom-0 z-10 mx-auto flex w-full max-w-[calc(var(--chat-measure,48rem)+3rem)] flex-col gap-2 px-2 py-3">
                    <ChatSubagentBar
                        :child="session"
                        :parent-title="parentTitle"
                        :provider="parentCard?.provider ?? parent.selection.provider.value"
                        :account="parentCard?.account"
                        @back="closeSubagent(parent.conversationId)"
                    />
                </div>
            </div>
        </div>
    </div>
</template>
