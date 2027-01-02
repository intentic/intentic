<script setup lang="ts">
import { Button, type IconName, isOverlayTarget, MenuQuickStrip, menuGroups, quickOf, quickRow, SearchBar, type Tip, ui } from "@intentic/ui";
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
import SealPill from "../panel/seal/SealPill.vue";
import { useSealPill } from "../panel/seal/useSealPill";

// The chat panel's own bar: a glyph that drops the full list of chats (ChatTabList) on click, and the presses in the corner,
// wherever the chat stands (the Agents board is the standing list of chats). Over one chat it lies on the transcript's own
// first line (panel/line/barLine.ts); over a split it is a row. Reads the conversation list from useChat and emits
// select/close/open rather than writing it.
//
// NO NAME STANDS HERE (2026-12-28, the owner): the first message says the same words under it, the message being answered is
// held on this very line, and the list and the board both name every chat. The glyph's own card says which one this is.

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

// The line this bar lies on, when it does, and what of the bar a message has to keep clear of.
const line = useBarLine();
const head = ref<HTMLElement | null>(null);
const switcher = ref<HTMLElement | null>(null);
const corner = ref<HTMLElement | null>(null);
watch(
    corner,
    (element, _previous, onCleanup) => {
        if (element !== null && bar.value !== null && head.value !== null && switcher.value !== null) {
            onCleanup(line?.bar({ bar: bar.value, head: head.value, glyph: switcher.value, corner: element }) ?? (() => undefined));
        }
    },
    { flush: `post` },
);
// What stands beside the glyph is the top of the chat's, and only there: a message holding the line takes its place
// (`chat-bar-held`). Who reads this conversation, and the day it began unless that is today. Off the line, the transcript
// draws both itself (ChatSealHead, ChatPaneTurns).
const { pill: seal, change: changeSeal } = useSealPill(() => active.value);
const began = computed(() => {
    if (line?.place.value === undefined || active.value.transcript.historyMore.value) {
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

// The bar renames the chat you're in (F2, its menu); a list card renames itself in place. Both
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

// The bar's own verbs live inside the switcher menu it drops on left click, laid out as an agent card's menu is (a
// labelled-glyph strip on top, the rows under it; models/fleet/presses/agentMenu.ts). They act on the chat being read or
// on the whole bar's tabs, and close the sheet behind them — Rename's field stands on the bar underneath it.
const shareable = computed(
    // A chat this reader may drive, of this sandbox (the Share panel speaks to the sandbox it is opened in), that the sandbox
    // has on record: a draft nobody sent has nothing to share.
    () => !readOnly.value && !computerAgents.value && active.value.box.value === undefined && shareableChat(agentById(active.value.conversationId)),
);
const shareActive = (): void => {
    if (shareable.value) {
        void askConversationShare(active.value.conversationId, tabLabel(active.value));
    }
};
const panelMenuItems = computed<MenuItem[]>(() => {
    const finished = tabsInLane(`finished`);
    return menuGroups(
        quickRow([
            { label: t(`ui.action.rename`), icon: `pencil`, shortcut: commandShortcut(`chat.rename`), command: beginRename },
            ...(shareable.value ? [{ label: t(`shared.share`), icon: `share`, shortcut: commandShortcut(`chat.share`), command: shareActive }] : []),
        ]),
        [
            ...(finished.size === 0
                ? []
                : [
                      {
                          label: t(`chat.words.closeFinished`),
                          icon: `check-circle`,
                          shortcut: commandShortcut(`chat.closeFinishedTabs`),
                          command: () => emit(`close`, finished),
                      },
                  ]),
            { label: t(`chat.words.closeAll`), icon: `times`, shortcut: commandShortcut(`chat.closeAllTabs`), command: () => emit(`close`, allTabs()) },
            ...(hasClosed.value
                ? [{ label: t(`chat.words.reopenClosedChat`), icon: `undo`, shortcut: commandShortcut(`chat.reopenClosed`), command: () => reopenClosed() }]
                : []),
        ],
        // Folding it away has no press on the bar, so it is here; its own window has one, right beside (the corner).
        floats.value ? [] : [{ label: t(`chat.words.tuckChatAway`), icon: `chevron-right`, shortcut: commandShortcut(`chat.toggleTucked`), command: toggleChatTucked }],
    );
});
const runPanelVerb = (press: MenuItem, event: MouseEvent): void => {
    if (press.disabled === true) {
        return;
    }
    listOpen.value = false;
    press.command?.({ originalEvent: event, item: press });
};

// Right-click on the bar's chrome (or the glyph) opens that same menu rather than a second one; a text field keeps the
// browser's editing menu (the rename box, the list's filter), and a card's own right-click stops before it reaches here.
const onBarContextMenu = (event: MouseEvent): void => {
    if (event.target instanceof Element && event.target.closest(`input, textarea`) !== null) {
        return;
    }
    event.preventDefault();
    listOpen.value = true;
};

// Registered while this bar is mounted (desktop/mobile are exclusive): the three about the bar itself, its rename field, its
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
    <!-- The chat's segment of the window's top bar (`.view-header`), blended, with the list and the bar's verbs on a sheet
         below it: its chats' glyph at the left, the presses in the corner, and bare background between. Over one chat it lies
         on the transcript, and what stands between the two is the chat's first message, then the one being answered
         (panel/line/barLine.css). Bare background drags the window on desktop (windowGesture.ts); a right-click on what the
         bar draws opens the switcher's menu. What other chats are doing is the board's to say and the tucked chat's bookmark
         (ChatTucked.vue), not a count beside this glyph. -->
    <!-- The right padding is the transcript's scrollbar and a hair; under the desktop window's buttons the bar is handed theirs
         instead (WindowControls.vue). The left one stands the glyph over the composer's edge, as the corner's stands. -->
    <header
        ref="bar"
        class="chat-bar view-header view-header-blend relative flex items-center justify-between gap-2 pr-[calc(var(--chat-scrollbar,0px)+0.25rem)] pl-3"
        :class="line?.held.value && `chat-bar-held`"
        @contextmenu="onBarContextMenu"
    >
        <div ref="head" class="flex h-full min-w-0 shrink-0 items-center gap-1">
            <!-- Which sandbox the chat talks to is said in the composer (ComposerSandboxMark.vue), where it is written to. -->
            <button
                ref="switcher"
                type="button"
                data-chat-switcher
                class="composer-ghost h-7 w-7 shrink-0"
                :class="listOpen && `chat-bar-open`"
                :aria-expanded="listOpen"
                aria-haspopup="dialog"
                :aria-label="t(`chat.chatTabs.switchChatOpen`, { count: conversations.length })"
                :aria-description="tabLabel(active)"
                v-tooltip.bottom="{ title: tabLabel(active), note: t(`chat.chatTabs.switchChatOpen`, { count: conversations.length }) }"
                @click="listOpen = !listOpen"
            >
                <Icon name="comments" class="text-sm" />
            </button>
            <div v-if="line?.place.value && (seal || began)" class="chat-bar-words flex items-center gap-1">
                <SealPill v-if="seal" bar v-bind="seal" @change="changeSeal" />
                <span v-if="began" class="px-0.5 text-2xs whitespace-nowrap text-subtle">{{ began }}</span>
            </div>
        </div>
        <!-- Over whatever stands beside the glyph, for as long as it is typed, so nothing on the line moves for it. -->
        <input
            v-if="edit.editing && renaming"
            v-model="edit.draft"
            type="text"
            maxlength="80"
            :aria-label="t(`chat.words.chatTitle`)"
            :placeholder="active.isolated.value ? vocabulary.newAgent : t(`chat.words.newChat`)"
            class="ui-field-box ui-field-inline absolute top-1/2 left-11 h-7 w-[min(24rem,calc(100%-8.5rem))] min-w-0 -translate-y-1/2 px-2 text-xs select-text"
            @keydown.enter.stop.prevent="edit.commit()"
            @keydown.esc.stop.prevent="edit.cancel()"
            @blur="edit.blurCommit()"
            @vue:mounted="edit.focusInput"
        />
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
             inside a box. Hung under the glyph at a menu's width rather than stretched across a wide column, where
             a title and its status ended up a screen apart; capped in height so the transcript is never fully covered. -->
        <!-- THE SEARCH IS ITS FIRST ROW, edge to edge, with the caret already in it: the sheet answers "take me to another
             chat", and typing a few letters of its name is the quickest way there, whether it is open (filtered here, by
             title) or past (the server's search, by title or content). It used to sit inside Past chats, under every open
             chat, and found only those. -->
        <div
            v-if="listOpen"
            class="ui-anchored-surface ground-menu absolute top-full left-3 z-30 mt-1 max-h-[60vh] w-[min(30rem,calc(100%-1.5rem))] rounded-xl"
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

            <!-- The bar's verbs close the sheet under them, at its foot so a long list or a search never pushes them away and
                 they never push the chats down; between them is the menu's own grammar (MenuQuickStrip, then its rows). -->
            <div class="flex shrink-0 flex-col border-t border-line-subtle p-1.5" data-chat-bar-menu>
                <template v-for="(item, at) in panelMenuItems" :key="item.separator === true ? `sep-${at}` : String(item.label)">
                    <div v-if="item.separator === true" role="separator" class="mx-1 my-1 border-t border-line-subtle" />
                    <MenuQuickStrip v-else-if="quickOf(item)" :presses="quickOf(item)!" @run="runPanelVerb" />
                    <button
                        v-else
                        type="button"
                        :class="ui.menuRow({ size: `md` })"
                        :disabled="item.disabled === true"
                        @click="runPanelVerb(item, $event)"
                    >
                        <Icon v-if="item.icon" :name="item.icon as IconName" class="shrink-0 text-sm text-muted" />
                        <span class="min-w-0 flex-1 truncate">{{ item.label }}</span>
                        <kbd v-if="item[`shortcut`]" class="ui-keycap shrink-0">{{ item["shortcut"] }}</kbd>
                    </button>
                </template>
            </div>
        </div>
    </header>
</template>
