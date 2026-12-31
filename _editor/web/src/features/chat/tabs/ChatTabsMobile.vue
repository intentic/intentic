<script setup lang="ts">
import { ui } from "@intentic/ui";
import { computed, ref } from "vue";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { startAgent } from "../../../models/fleet/agentActions";
import { useDriveRefusal } from "../session/driveRefusal";
import { headerGlyph, statusLookOf } from "./statusLook";
import { useChat } from "../../../models/conversations/run/useChat";
import { useAuth } from "../../../client/auth/useAuth";
import { homeWords } from "../../../models/agent-status/titleWords";
import { useAgents } from "../../../models/fleet/useAgents";
import SessionTitle from "../../../parts/fleet/SessionTitle.vue";
import { viewersOfSession } from "../../../workbench/presence/usePresence";
import PresenceAvatars from "../../../workbench/presence/PresenceAvatars.vue";
import ChatSwitcherSheet from "./ChatSwitcherSheet.vue";
import { useT } from "@intentic/ui/i18n";

const t = useT();
const vocabulary = useVocabulary();
// A reader who cannot drive a chat (a viewer, a writer with agents off) is offered no new one: it would only be refused.
const readOnly = useDriveRefusal();

/* The mobile counterpart of ChatTabs: a compact header naming the active conversation, over the shared switcher sheet. */

const emit = defineEmits<{
    select: [id: string];
    close: [ids: ReadonlySet<string>];
    open: [id: string];
}>();

const { conversations, activeId } = useChat();
const active = computed(() => conversations.value.find((c) => c.conversationId === activeId.value));
// What it is doing, as its card says it (statusLook.ts): the rail's reading, its window's own only without a card.
const { agentById } = useAgents();
const activeLook = computed(() => (active.value === undefined ? undefined : statusLookOf(active.value, agentById(active.value.conversationId))));
const title = computed(() => active.value?.title.value ?? (active.value?.isolated.value ? vocabulary.value.newAgent : t(`chat.words.newChat`)));
// A home's title is a name and not a sentence about work, so it is drawn here as the lists draw it.
const { user } = useAuth();
const homeTitle = computed(() => (active.value === undefined ? undefined : homeWords(agentById(active.value.conversationId), title.value, user.value?.email)));

const sheetOpen = ref(false);
</script>

<template>
    <!-- No rule under it, as the desktop bar has none (ChatTabs.vue): the transcript dissolves under it instead. -->
    <header class="flex items-center gap-1 px-2 py-1.5">
        <!-- The whole title area opens the conversation sheet: the biggest possible touch target. -->
        <button
            type="button"
            :class="ui.menuRow({ size: `lg` }, `flex-1`)"
            @click="sheetOpen = true"
        >
            <Icon v-if="activeLook" v-bind="headerGlyph(activeLook)" />
            <span class="min-w-0 flex-1 truncate text-sm font-medium text-content">
                <SessionTitle :title="title" :words="homeTitle">{{ title }}</SessionTitle>
            </span>
            <PresenceAvatars
                v-if="active && active.session.value !== undefined"
                :members="viewersOfSession(active.session.value.id)"
                :label="t(`chat.words.inChat`)"
            />
            <Icon name="chevron-down" class="shrink-0 text-2xs text-subtle" />
        </button>
        <button v-if="!readOnly" type="button" class="composer-ghost h-10 w-10 shrink-0" @click="startAgent()" :aria-label="vocabulary.newAgent">
            <Icon name="plus" class="text-base" />
        </button>

        <ChatSwitcherSheet
            v-model="sheetOpen"
            @select="emit('select', $event)"
            @close="emit('close', $event)"
            @open="emit('open', $event)"
            @new="startAgent()"
        />
    </header>
</template>
