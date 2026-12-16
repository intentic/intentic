// The chat's commands with no tab strip on screen: on a phone, or with the chat folded away, they used to be gone, since
// the desktop strip registered them while it was mounted. Now a runner does (chatTabCommands.ts), and they act on the
// chat's own store as the strip's presses do.
import "@intentic/testing/dom";
import { resetSandboxScope } from "@intentic/extension-api";
import { effectScope, nextTick } from "vue";
import { useChat } from "../../../../models/conversations/run/useChat";
import { draftConversation, reveal } from "../../../../models/conversations/panel/useChat-reveal";
import { commands, executeCommand } from "../../../../workbench/commands/useCommands";
import { startChatTabCommands } from "../chatTabCommands";

// Each tab needs composer text: an untouched draft is the one tab useChat won't duplicate. The last one opened is active.
const openTabs = (count: number): string[] => {
    const chat = useChat();
    return Array.from({ length: count }, (_, at) => {
        const conversation = at === 0 ? chat.active.value : draftConversation();
        if (at > 0) {
            reveal({ verb: `show`, entries: [conversation], focus: conversation.conversationId, caret: false });
        }
        conversation.draft.value = `words ${at}`;
        return conversation.conversationId;
    });
};

const registered = (): string[] => commands.value.map((entry) => entry.command).filter((command) => command.startsWith(`chat.`));

beforeEach(async () => {
    localStorage.clear();
    resetSandboxScope();
    await nextTick();
});

it(`registers what needs no strip, and leaves the strip's own to it`, () => {
    const scope = effectScope(true);
    scope.run(startChatTabCommands);
    expect(registered()).toEqual(expect.arrayContaining([`chat.reopenClosed`, `chat.nextNeedsYou`, `chat.closeAllTabs`, `chat.archive`, `chat.nextTab`, `chat.splitView`]));
    expect(registered().filter((command) => [`chat.rename`, `chat.share`, `chat.switchTab`].includes(command))).toEqual([]);
    scope.stop();
    expect(registered()).toEqual([]);
});

it(`cycles, closes and reopens through the chat's store, with no strip mounted`, async () => {
    const scope = effectScope(true);
    scope.run(startChatTabCommands);
    const chat = useChat();
    const ids = openTabs(3);
    chat.setActive(ids[0]!);
    await nextTick();

    await executeCommand(`chat.nextTab`);
    expect(chat.activeId.value).toBe(ids[1]!);
    await executeCommand(`chat.previousTab`);
    expect(chat.activeId.value).toBe(ids[0]!);

    await executeCommand(`chat.closeTab`);
    await nextTick();
    expect(chat.conversations.value.map((conversation) => conversation.conversationId)).not.toContain(ids[0]!);
    await executeCommand(`chat.reopenClosed`);
    await nextTick();
    expect(chat.conversations.value.map((conversation) => conversation.conversationId)).toContain(ids[0]!);
    scope.stop();
});
