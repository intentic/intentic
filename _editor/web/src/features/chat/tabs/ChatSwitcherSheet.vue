<script setup lang="ts">
import { BottomSheet, SearchBar, timeAgo, ui } from "@intentic/ui";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useSettled } from "@intentic/ui/async";
import { ref, watch } from "vue";
import { useAuth } from "../../../client/auth/useAuth";
import { useAgents } from "../../../models/fleet/useAgents";
import { answeredAt } from "../../../models/agent-status/answeredAt";
import { headerGlyph, statusLookOf } from "./statusLook";
import { useChat } from "../../../models/conversations/run/useChat";
import { SEARCH_SETTLE_MS } from "../../../models/conversations/run/useChat-sessions";
import { viewersOfSession } from "../../../workbench/presence/usePresence";
import PresenceAvatars from "../../../workbench/presence/PresenceAvatars.vue";
import PastChatList from "../panel/PastChatList.vue";
import { modelOrProvider } from "./cardView";
import { twinTitles } from "./tabs";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useT } from "@intentic/ui/i18n";
import { useDriveRefusal } from "../session/driveRefusal";
import SessionTitle from "../../../parts/fleet/SessionTitle.vue";
import { titleWords } from "../../../models/agent-status/titleWords";

// The phone's chat switcher: the open chats, a new one, and the stored sessions behind a search box. One sheet with
// two hosts (ChatTabsMobile's header, the agent screen's title), so where a past chat can be reached from cannot
// drift between them. Picking closes the sheet; what the pick does is the host's.

const t = useT();
const vocabulary = useVocabulary();
const { user } = useAuth();
// A reader who cannot drive a chat (a viewer, a writer with agents off) is offered no new one: it would only be refused.
const readOnly = useDriveRefusal();

const open = defineModel<boolean>({ required: true });
const emit = defineEmits<{ select: [id: string]; close: [ids: ReadonlySet<string>]; open: [id: string]; new: [] }>();

const { conversations, activeId, sessions, sessionsFailure, loadSessions } = useChat();

// Archiving closes an agent's chat (see the archive note in useAgents), but one opened from the archive is still
// off the board, so the sheet marks those: the host's own line only speaks for whichever chat is open.
const { agentById } = useAgents();
const isArchived = (conversationId: string): boolean => agentById(conversationId)?.archivedAt !== undefined;

// A row whose title another open chat shares (the same prompt sent again on another provider) says what tells it
// apart: the model it runs on, and when it last moved.
const twinFact = (c: Conversation): string | undefined => {
    if (c.title.value === null || !twinTitles().has(c.title.value)) {
        return undefined;
    }
    const agent = agentById(c.conversationId);
    const model = modelOrProvider({ conversation: c, agent });
    return agent === undefined || agent.updatedAt === 0 ? model : `${model} · ${timeAgo(answeredAt(agent), { days: true })}`;
};

// The history search box. Filters the list by chat title or content (content scanned server-side over recent
// sessions). Debounced so a keystroke burst becomes one request; the list binds directly to `sessions`.
const query = ref(``);
watch(useSettled(query, SEARCH_SETTLE_MS, { trim: true }), (settled) => void loadSessions(settled || undefined));

// Opening starts clean and re-reads the stored sessions, so the list is current as of the tap.
watch(open, (showing) => {
    if (showing) {
        query.value = ``;
        void loadSessions();
    }
});

const titleOf = (c: Conversation): string => c.title.value ?? (c.isolated.value ? vocabulary.value.newAgent : t(`chat.words.newChat`));

const pick = (id: string): void => {
    open.value = false;
    emit(`select`, id);
};

const openFromHistory = (id: string): void => {
    open.value = false;
    emit(`open`, id);
};

const startNew = (): void => {
    open.value = false;
    emit(`new`);
};
</script>

<template>
    <BottomSheet v-model="open" :header="t(`chat.chatSwitcherSheet.chats`)">
        <div class="flex flex-col gap-0.5">
            <!-- First, where a thumb lands: the one press that isn't a choice among what's already open. -->
            <button
                v-if="!readOnly"
                type="button"
                :class="ui.menuRow({ size: `lg` }, `text-link`)"
                @click="startNew"
            >
                <span class="flex h-6 w-6 shrink-0 items-center justify-center"><Icon name="plus" class="text-base" /></span>
                {{ vocabulary.newAgent }}
            </button>
            <button
                v-for="c in conversations"
                :key="c.conversationId"
                type="button"
                class="ui-row-select flex h-12 items-center gap-2.5 rounded-lg px-2 text-left"
                :class="{ 'ui-row-select-on': activeId === c.conversationId }"
                @click="pick(c.conversationId)"
            >
                <!-- What it is doing, as its card says it (statusLook.ts): the rail's reading, its window's only without a card. -->
                <Icon v-bind="headerGlyph(statusLookOf(c, agentById(c.conversationId)))" />
                <span data-select-title class="-mb-0.5 min-w-0 flex-1 truncate pb-0.5 text-sm font-medium text-content">
                    <SessionTitle :title="titleOf(c)" :words="titleWords(agentById(c.conversationId), titleOf(c), user?.email)">{{ titleOf(c) }}</SessionTitle>
                </span>
                <span v-if="twinFact(c) !== undefined" class="max-w-32 shrink-0 truncate text-2xs text-subtle">{{ twinFact(c) }}</span>
                <!-- Archived: off the agents board, but the conversation is still open right here. -->
                <Icon v-if="isArchived(c.conversationId)" name="archive" class="shrink-0 text-2xs text-subtle" />
                <PresenceAvatars v-if="c.session.value !== undefined" :members="viewersOfSession(c.session.value.id)" :label="t(`chat.words.inChat`)" />
                <!-- span, not button: a real button can't nest inside the row button. -->
                <span
                    v-if="conversations.length > 1"
                    role="button"
                    :class="ui.iconButton({ size: `lg`, tone: `subtle` })"
                    @click.stop="emit('close', new Set([c.conversationId]))"
                    :aria-label="t(`chat.words.closeChat`)"
                >
                    <Icon name="times" class="text-xs" />
                </span>
            </button>

            <SearchBar
                v-model="query"
                variant="field"
                clearable
                :aria-label="t(`chat.words.searchChats`)"
                :placeholder="t(`chat.words.searchChatsEllipsis`)"
                class="mx-1 mb-1 mt-2"
            />
            <PastChatList :sessions="sessions" :query="query" :failure="sessionsFailure" touch @open="openFromHistory" />
        </div>
    </BottomSheet>
</template>
