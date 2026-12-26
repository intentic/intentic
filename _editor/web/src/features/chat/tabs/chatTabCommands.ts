import type { Disposable } from "@intentic/extension-api";
import { onScopeDispose } from "vue";
import { useChat } from "../../../models/conversations/run/useChat";
import { boardReader } from "../../../models/fleet/boardReader";
import { canArchive } from "../../../models/fleet/useAgents-fleet";
import { useAgents } from "../../../models/fleet/useAgents";
import { registerBuiltin } from "../../../workbench/commands/builtinCommands";
import { allTabs, needsYouQueue, othersOf, tabsInLane, toRightOf } from "./tabs";

// THE CHAT'S COMMANDS, WHETHER OR NOT ITS TAB STRIP IS DRAWN. They were registered by the desktop strip (ChatTabs.vue)
// while it was mounted, so with the chat folded away, or on a phone, whose header is another component, Next needing you,
// Reopen closed chat and the rest were gone from the palette and their chords did nothing. Each acts on the chat's own
// store (useChat), as the strip's presses do, so none needs the strip: they are a runner of every window's
// (shell/editorRunners.ts). Those about the strip itself (Rename, which edits its title; Switch, which opens its sheet;
// Share, from its menu) stay with it. The store is read when a command runs, never at the start: a window that never
// shows a chat never builds one.

const closeAll = (ids: ReadonlySet<string>): void => {
    if (ids.size > 0) {
        useChat().closeTabs(ids);
    }
};

// Cycling selects as a card's click does.
const cycleTab = (delta: number): void => {
    const { conversations, activeId, setActive } = useChat();
    const list = conversations.value;
    if (list.length < 2) {
        return;
    }
    const index = list.findIndex((conversation) => conversation.conversationId === activeId.value);
    const next = list[(index + delta + list.length) % list.length];
    if (next !== undefined) {
        setActive(next.conversationId);
    }
};

// Chord half of Open Beside: the next chat after the focused one not already in a column, else the first free one, so
// repeats fill the window instead of reopening one chat.
const splitBeside = (): void => {
    const { conversations, activeId, panes, openBeside } = useChat();
    const list = conversations.value;
    const index = list.findIndex((conversation) => conversation.conversationId === activeId.value);
    const free = (conversation: (typeof list)[number]): boolean => !panes.value.includes(conversation.conversationId);
    const next = list.slice(index + 1).find(free) ?? list.find(free);
    if (next !== undefined) {
        openBeside(next.conversationId);
    }
};

// The next chat waiting on the reader after the focused one, open or not (needsYouQueue): opening one reads it, so it
// drops out and the next press goes on from the head of what is left.
const nextNeedsYou = (): void => {
    const { fleet, open } = useAgents();
    const activeId = useChat().activeId.value;
    const queue = needsYouQueue(fleet.value, boardReader.value);
    const at = queue.findIndex((agent) => agent.id === activeId);
    const next = queue[(at + 1) % Math.max(queue.length, 1)];
    if (next !== undefined && next.id !== activeId) {
        open(next);
    }
};

const archiveActive = (): void => {
    const { active, activeId } = useChat();
    const { agentById, archive } = useAgents();
    const agent = agentById(activeId.value);
    if (active.value.box.value === undefined && agent !== undefined && canArchive(agent)) {
        void archive([agent.id]);
    }
};

/** Registers the chat's commands that need no strip on screen, for as long as the caller's scope lives. */
export const startChatTabCommands = (): void => {
    const activeId = (): string => useChat().activeId.value;
    const registered: readonly Disposable[] = [
        registerBuiltin(`chat.closeTab`, () => closeAll(new Set([activeId()]))),
        registerBuiltin(`chat.closeOtherTabs`, () => closeAll(othersOf(activeId()))),
        registerBuiltin(`chat.closeTabsToRight`, () => closeAll(toRightOf(activeId()))),
        registerBuiltin(`chat.closeFinishedTabs`, () => closeAll(tabsInLane(`finished`))),
        registerBuiltin(`chat.closeAllTabs`, () => closeAll(allTabs())),
        registerBuiltin(`chat.archive`, archiveActive),
        registerBuiltin(`chat.reopenClosed`, () => void useChat().reopenClosed()),
        registerBuiltin(`chat.nextNeedsYou`, nextNeedsYou),
        registerBuiltin(`chat.nextTab`, () => cycleTab(1)),
        registerBuiltin(`chat.previousTab`, () => cycleTab(-1)),
        registerBuiltin(`chat.splitView`, splitBeside),
        // Takes back the column; the chat stays open.
        registerBuiltin(`chat.closePane`, () => useChat().closePane(activeId())),
    ];
    onScopeDispose(() => {
        for (const disposable of registered) {
            disposable.dispose();
        }
    });
};
