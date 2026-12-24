import { effectScope, nextTick } from "vue";
import { useChat } from "../../../../models/conversations/run/useChat";
import { executeCommand } from "../../../../workbench/commands/useCommands";
import { startChatTabCommands } from "../chatTabCommands";
import { freshChat, openDrafts } from "../../../../testing/mountedChatList";

freshChat();

// On a phone, or with the chat folded away, the chat's commands used to be gone: the strip registered them on mount.
it(`cycles, closes and reopens through the chat's store, with no strip mounted`, async () => {
    const scope = effectScope(true);
    scope.run(startChatTabCommands);
    const chat = useChat();
    const [a, b, c] = openDrafts(3) as [string, string, string];
    chat.setActive(a);
    const run = async (command: string): Promise<{ active: string; open: string[] }> => {
        await executeCommand(command);
        await nextTick();
        return { active: chat.activeId.value, open: chat.conversations.value.map((held) => held.conversationId).toSorted() };
    };
    const all = [a, b, c].toSorted();
    expect(await run(`chat.nextTab`)).toEqual({ active: b, open: all });
    expect(await run(`chat.previousTab`)).toEqual({ active: a, open: all });
    expect((await run(`chat.closeTab`)).open).toEqual([b, c].toSorted());
    expect((await run(`chat.reopenClosed`)).open).toEqual(all);
    scope.stop();
});
