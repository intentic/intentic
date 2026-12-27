<script setup lang="ts">
import { Button, ContextMenu, isOverlayTarget, SearchBar, type Tip } from "@intentic/ui";
import { useVocabulary } from "../../../workbench/views/vocabulary";
import { useSettled } from "@intentic/ui/async";
import { formatDate, formatDayMonth } from "@intentic/ui/format";
import { createInlineRename } from "@intentic/ui/inline-rename";
import type { Disposable } from "@intentic/extension-api";
import type { MenuItem } from "primevue/menuitem";
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { startAgent } from "../../../models/fleet/agentActions";
import { useDriveRefusal } from "../session/driveRefusal";
import { useAgents } from "../../../models/fleet/useAgents";
import RailLane from "../../../components/RailLane.vue";
import { toggleChatFloating, toggleChatTucked } from "../../../models/conversations/panel/chatPanelLayout";
import { allTabs, tabLabel, tabsInLane } from "./tabs";
import { useChat } from "../../../models/conversations/run/useChat";
import { SEARCH_SETTLE_MS } from "../../../models/conversations/run/useChat-sessions";
import { useChatFloating } from "../../../models/conversations/panel/chatFloating";
import { registerBuiltin } from "../../../workbench/commands/builtinCommands";
import { commandShortcut, withShortcut } from "../../../workbench/commands/useCommands";
import { viewersOfSession } from "../../../workbench/presence/usePresence";
import PresenceAvatars from "../../../workbench/presence/PresenceAvatars.vue";
import ChatTabList from "./ChatTabList.vue";
import PastChatList from "../panel/PastChatList.vue";
import { computerAgents, supportsRoute } from "../../../client/sandbox/useDaemonRoutes";
import { useT } from "@intentic/ui/i18n";
import { askConversationShare, shareableChat } from "../../../models/share-links/shareLinkAsk";
import { openedBeforeToday } from "../../../models/conversations/transcript/transcript";
import { useBarLine } from "../panel/line/barLine";

// The chat panel's own bar: names the active conversation and drops the full list (ChatTabList) on click, a header over a
// sheet wherever the chat stands (the Agents board is the standing list of chats). Over one chat it lies on the transcript's
// own first line (panel/line/barLine.ts); over a split it is a row. Reads the conversation list from
// useChat and emits select/close/open rather than writing it.

const t = useT();
const vocabulary = useVocabulary();
// A reader who cannot drive a chat (a viewer, a writer with agents off) is offered no new one: it would only be refused.
const readOnly = useDriveRefusal();

const emit = defineEmits<{
    select: [id: string];
    // A SET, not an id: a card's × closes one, the menus close many.
    close: [ids: ReadonlySet<string>];
    open: [id: string];
}>();

const {
    conversations,
    active,
    activeId,
    sessions,
    sessionsFailure,
    loadSessions,
    reopenClosed,
    hasClosed,
} = useChat();
const { agentById, rename } = useAgents();
const { floats } = useChatFloating();
// The hover card and the accessible name, each with the shortcut. In its own window the same press brings it back.
const shortcutTip = (title: string, command: string): Tip => ({ title, keys: commandShortcut(command) });
const floatHint = computed(() => shortcutTip(floats.value ? t(`chat.words.dockChatBack`) : t(`chat.chatTabs.newWindow`), `chat.toggleFloating`));
const floatLabel = computed(() =>
    withShortcut(floats.value ? t(`chat.words.dockChatBack`) : t(`chat.words.moveChatIntoNewWindow`), `chat.toggleFloating`),
);

// The line this bar lies on, when it does: how far the name may reach, and whether a message stands on it.
const line = useBarLine();
const corner = ref<HTMLElement | null>(null);
watch(
    corner,
    (element, _previous, onCleanup) => {
        if (element !== null && bar.value !== null) {
            onCleanup(line?.bar(bar.value, element) ?? (() => undefined));
        }
    },
    { flush: `post` },
);
// With no room beside it, a held message takes the name's place and leaves its glyph, which still opens the chats.
const nameHeld = computed(() => line?.place.value?.room === `under` && line.held.value);
// The day the chat began, at its top and unless that is today: the turns draw no day over their first message here
// (ChatPaneTurns), and scrolled away from it the date would be read as the day of the words on screen.
const began = computed(() => {
    if (line?.place.value === undefined || line.held.value || active.value.transcript.historyMore.value) {
        return undefined;
    }
    const at = openedBeforeToday(active.value.transcript.messages.value);
    if (at === undefined) {
        return undefined;
    }
    return new Date(at).getFullYear() === new Date().getFullYear() ? formatDayMonth(at) : formatDate(at);
});

// Not an AnchoredOverlay: that dismisses on any outside pointerdown, including the row menu's teleported
// target, before Rename shows its input. Closed by Escape, a second header press, a pick, or an outside click
// (context menus and the list's own popovers excepted: the main-line strip's teleports out of the sheet, and closing the
// sheet under a press on it would unmount the popover before the press landed).
const listOpen = ref(false);
// One ref answers both "is this click ours" and "which document".
const bar = ref<HTMLElement | null>(null);
const onDocumentPointerDown = (event: Event): void => {
    const target = event.target;
    if (!(target instanceof Node)) {
        return;
    }
    if (bar.value?.contains(target) === true || isOverlayTarget(target)) {
        return;
    }
    listOpen.value = false;
};
const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (event.key === `Escape`) {
        listOpen.value = false;
    }
};
// Armed on the bar's own document, so a docked and a floating panel never listen in the wrong window.
let armedDocument: Document | undefined;
const disarmSheet = (): void => {
    armedDocument?.removeEventListener(`pointerdown`, onDocumentPointerDown, true);
    armedDocument?.removeEventListener(`keydown`, onDocumentKeydown);
    armedDocument = undefined;
};
watch(listOpen, (open) => {
    disarmSheet();
    if (!open) {
        return;
    }
    armedDocument = bar.value?.ownerDocument;
    // Capture, so a panel that stops its own bubbling can't also stop this from closing.
    armedDocument?.addEventListener(`pointerdown`, onDocumentPointerDown, true);
    armedDocument?.addEventListener(`keydown`, onDocumentKeydown);
});
onBeforeUnmount(disarmSheet);

// Picking from the sheet ends the errand: switch, then hand the column back to the transcript.
const pick = (id: string): void => {
    listOpen.value = false;
    emit(`select`, id);
};
const pickNotOpen = (id: string): void => {
    listOpen.value = false;
    emit(`open`, id);
};

// The header title renames the chat you're in (F2, double-click); a list card renames itself in place. Both
// use createInlineRename, so either renames the agent registry entry too.
const renaming = ref(false);
const edit = createInlineRename(
    () => active.value.title.value ?? undefined,
    (name) => rename(active.value.conversationId, name),
    () => t(`chat.chatTabs.couldntRenameAgent`),
);
const beginRename = (): void => {
    renaming.value = true;
    edit.begin();
};
// The input is torn down by the edit's own end (commit/cancel/blur), not a second flag kept in sync.
watch(
    () => edit.editing,
    (editing) => {
        if (!editing) {
            renaming.value = false;
        }
    },
);
// The field names the chat it opened on: another window's summons switches chats without blurring it, and the
// commit would then land on whichever chat is active by then.
watch(activeId, () => {
    if (edit.editing) {
        edit.cancel();
    }
});

// PAST CHATS RIDE UNDER THE OPEN ONES in the switcher's sheet, as the phone's sheet has them (ChatSwitcherSheet.vue), rather
// than behind a header button of their own: both answer "take me to another chat". Re-read each time the sheet opens, so
// the list is current as of the press. The band at the sheet's top searches both: the open chats by title, here, and the
// past ones by title or content (server-side), settled so a keystroke burst becomes one request.
const query = ref(``);
const search = ref<{ focus: () => void } | null>(null);
// Escape with words in the band takes the words back first, and only a second one closes the sheet (the document's own
// Escape, below), so a reader who mistyped is not thrown out of the list for correcting it.
const clearQuery = (event: KeyboardEvent): void => {
    if (query.value !== ``) {
        event.stopPropagation();
        query.value = ``;
    }
};
// Past chats are the daemon's session history; a surface that keeps none (a folder window's agents, whose every
// conversation is on its page's own list) draws no such lane and asks for nothing.
const keepsPast = computed(() => supportsRoute(`sessions.list`));
watch(useSettled(query, SEARCH_SETTLE_MS, { trim: true }), (settled) => {
    if (keepsPast.value) {
        void loadSessions(settled || undefined);
    }
});
watch(listOpen, (open) => {
    if (open) {
        query.value = ``;
        if (keepsPast.value) {
            void loadSessions();
        }
    }
});
// Past is what the sheet doesn't already list above it: a session open in this window is its card there, not a second row.
const pastSessions = computed(() => {
    const open = new Set(conversations.value.flatMap((conversation) => conversation.session.value?.id ?? []));
    return sessions.value.filter((session) => !open.has(session.id));
});

// Right-click on the bar's chrome opens window-wide sweeps (Close Finished/All, pop-out), not a pop-out on the
// spot. A card's own menu acts on that card; this one and the keyboard commands act on the active chat, which Share
// leads with, since the bar is where a reader looks for it while reading that chat.
const barMenu = ref<{ show: (event: Event) => void } | undefined>();
// A chat this reader may drive, of this sandbox (the Share panel speaks to the sandbox it is opened in), that the sandbox
// has on record: a draft nobody sent has nothing to share.
const shareable = computed(
    () => !readOnly.value && !computerAgents.value && active.value.box.value === undefined && shareableChat(agentById(active.value.conversationId)),
);
const shareActive = (): void => {
    if (shareable.value) {
        void askConversationShare(active.value.conversationId, tabLabel(active.value));
    }
};
const barVerbs = (): MenuItem[] => [
    ...(shareable.value
        ? [{ label: t(`chat.chatTabs.shareChat`), icon: `share`, shortcut: commandShortcut(`chat.share`), command: shareActive }, { separator: true }]
        : []),
    {
        label: t(`chat.words.closeFinished`),
        disabled: tabsInLane(`finished`).size === 0,
        shortcut: commandShortcut(`chat.closeFinishedTabs`),
        command: () => emit(`close`, tabsInLane(`finished`)),
    },
    { label: t(`chat.words.closeAll`), shortcut: commandShortcut(`chat.closeAllTabs`), command: () => emit(`close`, allTabs()) },
    {
        label: t(`chat.words.reopenClosedChat`),
        disabled: !hasClosed.value,
        shortcut: commandShortcut(`chat.reopenClosed`),
        command: () => reopenClosed(),
    },
    { separator: true },
    ...waysOut(),
];
// The two ways out of the way, in the header buttons' own order: fold it within this window, then leave it. A folder
// window has the fold alone (local/agents/LocalChat.vue): the chat stands in its column as in a sandbox's, and the window
// has no second one to move it to.
const waysOut = (): MenuItem[] => [
    ...(floats.value ? [] : [{ label: t(`chat.words.tuckChatAway`), shortcut: commandShortcut(`chat.toggleTucked`), command: toggleChatTucked }]),
    ...(computerAgents.value
        ? []
        : [
              {
                  label: floats.value ? t(`chat.words.dockChatBack`) : t(`chat.words.moveChatIntoNewWindow`),
                  shortcut: commandShortcut(`chat.toggleFloating`),
                  command: (): void => toggleChatFloating(),
              },
          ]),
];

// One array for every closed menu, and the verbs above are read only while it is up: built unconditionally they
// rebuild on every conversation change — a keystroke's worth — and a rebuilt model redraws the menu and its portal.
const NO_ITEMS: MenuItem[] = [];
const barMenuUp = ref(false);
const barMenuItems = computed<MenuItem[]>(() => (barMenuUp.value ? barVerbs() : NO_ITEMS));
const onBarContextMenu = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.closest(`input, textarea`) !== null) {
        return; // A text field keeps the browser's own editing menu (the rename box, the list's filter).
    }
    event.preventDefault();
    barMenuUp.value = true;
    barMenu.value?.show(event);
};

// Registered while this bar is mounted (desktop/mobile are exclusive): the three about the bar itself, its title, its
// sheet and its menu's Share. The chat's other commands need no bar on screen and are a runner's (chatTabCommands.ts).
let commandDisposables: readonly Disposable[] = [];
onMounted(() => {
    commandDisposables = [
        registerBuiltin(`chat.rename`, (): void => {
            if (edit.editing) {
                return; // Already renaming; a second F2 would wipe the draft.
            }
            beginRename();
        }),
        registerBuiltin(`chat.share`, shareActive),
        registerBuiltin(`chat.switchTab`, (): void => {
            listOpen.value = !listOpen.value;
        }),
    ];
});
onBeforeUnmount(() => {
    for (const disposable of commandDisposables) {
        disposable.dispose();
    }
    commandDisposables = [];
});

</script>

<template>
    <!-- The chat's segment of the window's top bar (`.view-header`), blended, with the list on a sheet below it: the name at the
         left, the presses in the corner, as every bar in the window has them, and bare background between. Over one chat it lies
         on the transcript, and what stands between the two is the message being answered (`.chat-bar` in
         panel/line/barLine.css). Bare background drags the window on desktop (windowGesture.ts) and opens the bar's own menu on
         right-click. What other chats are doing is the board's to say and the tucked chat's bookmark (ChatTucked.vue), not a
         count beside this one's name. -->
    <!-- The right padding is the transcript's scrollbar and a hair; under the desktop window's buttons the bar is handed theirs
         instead (WindowControls.vue). -->
    <header
        ref="bar"
        class="chat-bar view-header view-header-blend relative flex items-center justify-between gap-2 pr-[calc(var(--chat-scrollbar,0px)+0.25rem)] pl-1.5"
        :class="nameHeld && `chat-bar-held`"
        @contextmenu="onBarContextMenu"
    >
        <div class="chat-bar-name flex h-full min-w-0 flex-1 items-center gap-2" :class="edit.editing && renaming && `chat-bar-renaming`">
            <input
                v-if="edit.editing && renaming"
                v-model="edit.draft"
                type="text"
                maxlength="80"
                :aria-label="t(`chat.words.chatTitle`)"
                :placeholder="active.isolated.value ? vocabulary.newAgent : t(`chat.words.newChat`)"
                class="ui-field-box ui-field-inline h-7 w-[min(24rem,100%)] min-w-0 select-text px-2 text-xs"
                @keydown.enter.stop.prevent="edit.commit()"
                @keydown.esc.stop.prevent="edit.cancel()"
                @blur="edit.blurCommit()"
                @vue:mounted="edit.focusInput"
            />
            <!-- Soft at rest (the bar's quiet ink, regular weight, the words' own size), full ink under the pointer or open: the
                 transcript is what the column is for, and its name only has to be findable. The chevron says it opens a list.
                 Which sandbox the chat talks to is said in the composer (ComposerSandboxMark.vue), where it is written to. -->
            <button
                v-else
                type="button"
                data-chat-switcher
                class="chat-tab group flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-xs"
                :class="{ 'chat-tab-on': listOpen }"
                :aria-expanded="listOpen"
                aria-haspopup="dialog"
                :aria-label="t(`chat.chatTabs.switchChatOpen`, { count: conversations.length })"
                @click="listOpen = !listOpen"
                @dblclick.prevent.stop="beginRename()"
            >
                <Icon v-if="nameHeld" name="comments" class="shrink-0 text-sm" v-tooltip.bottom="tabLabel(active)" />
                <template v-else>
                    <span class="min-w-0 truncate" v-tooltip.bottom.overflow="tabLabel(active)">{{ tabLabel(active) }}</span>
                    <Icon name="chevron-down" class="chat-tab-chevron shrink-0 text-2xs text-subtle" :class="{ 'rotate-180': listOpen }" />
                </template>
            </button>
            <span v-if="began" class="chat-bar-day shrink-0 text-2xs whitespace-nowrap text-subtle">{{ began }}</span>
        </div>
        <!-- The corner: who else is in this chat (only when someone is), a new chat, then its own window. Folding the chat away has
             no press here since 2026-12-27 (the owner): dragging its edge does it, and so do the bar's menu and the command.
             Past chats live in the switcher's sheet. -->
        <!-- NEW CHAT IS THE KIT'S ADD BUTTON (boring, filled, the plus in #icon): the corner's one plate, painted by each look.
             Not an orange wash: that is the kit's mark for a picked or running thing, and Send is the column's accent. -->
        <div ref="corner" class="flex shrink-0 items-center gap-1">
            <PresenceAvatars
                v-if="active.session.value !== undefined"
                :members="viewersOfSession(active.session.value.id)"
                :label="t(`chat.words.inChat`)"
            />
            <Button
                v-if="!readOnly"
                size="small"
                tier="boring"
                class="shrink-0"
                @click="startAgent()"
                v-tooltip.bottom="vocabulary.newAgent"
                :aria-label="vocabulary.newAgent"
            >
                <template #icon><Icon name="plus" /></template>
            </Button>
            <!-- Not in a folder window, which has no window of its own to move the chat to (local/agents/LocalChat.vue). -->
            <button
                v-if="!computerAgents"
                type="button"
                class="composer-ghost h-7 w-7 shrink-0"
                @click="toggleChatFloating()"
                v-tooltip.bottom="floatHint"
                :aria-label="floatLabel"
            >
                <Icon :name="floats ? `sign-in` : `external-link`" class="text-sm" />
            </button>
        </div>

        <!-- A MENU, AND IT LOOKS LIKE ONE: the skin's own overlay surface (opaque, lifted a step above the transcript, with
             the drop every menu wears), and its open chats are rows on it (`ground-menu`, styles.css), not cards boxed
             inside a box. Hung under the name at a menu's width rather than stretched across a wide column, where
             a title and its status ended up a screen apart; capped in height so the transcript is never fully covered. -->
        <!-- THE SEARCH IS ITS FIRST ROW, edge to edge, with the caret already in it: the sheet answers "take me to another
             chat", and typing a few letters of its name is the quickest way there, whether it is open (filtered here, by
             title) or past (the server's search, by title or content). It used to sit inside Past chats, under every open
             chat, and found only those. -->
        <div
            v-if="listOpen"
            class="ui-anchored-surface ground-menu absolute top-full left-1.5 z-30 mt-1 max-h-[60vh] w-[min(30rem,calc(100%-0.75rem))] rounded-xl"
        >
            <SearchBar
                ref="search"
                v-model="query"
                class="h-10 shrink-0"
                :aria-label="t(`chat.words.searchChats`)"
                :placeholder="t(`chat.words.searchChatsEllipsis`)"
                @keydown.esc="clearQuery"
                @vue:mounted="search?.focus()"
            />
            <ChatTabList class="min-h-0 flex-1 p-1.5" :needle="query.trim()" @select="pick" @close="emit('close', $event)" @open="pickNotOpen">
                <template v-if="keepsPast" #after>
                    <RailLane :label="t(`chat.chatTabs.pastChats`)" data-fold-unit>
                        <div class="flex min-w-0 flex-col gap-0.5">
                            <PastChatList :sessions="pastSessions" :query="query" :failure="sessionsFailure" @open="pickNotOpen" />
                        </div>
                    </RailLane>
                </template>
            </ChatTabList>
        </div>

        <!-- Right-click menu for the bar's own chrome; cards have their own, inside the list. -->
        <ContextMenu ref="barMenu" :model="barMenuItems" :min-width="13" @hide="barMenuUp = false" />
    </header>
</template>
