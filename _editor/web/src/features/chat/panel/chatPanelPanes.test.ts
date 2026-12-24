// Which chat the panel draws, against the real DOM rather than the store.
import { mountPanel, newChat, runs, settle, useMountedPanel } from "../../../testing/mountedChatPanel";
import type { WorkflowRun } from "@intentic/sandbox-contract/schemas/workflows";
import { chatRun, showRun } from "../../../models/conversations/run/chatRun";
import { useChat } from "../../../models/conversations/run/useChat";
import type { Conversation } from "../../../models/conversations/session/conversation";

useMountedPanel();
beforeEach(() => {
    chatRun.value = undefined;
});

// Chats the panel drew, in column order, read from each conversation's self-naming message.
const onScreen = (): string[] =>
    [...document.querySelectorAll(`.chat-pane`)].map((pane) => /shows-[a-z]+/.exec(pane.textContent ?? ``)?.[0] ?? `<empty>`);
const named = (conversation: Conversation, name: string): Conversation => {
    conversation.transcript.restoreMessages([{ role: `user`, text: `shows-${name}` }]);
    return conversation;
};

// SAFETY: a one-step run, with only what the panel follows it by.
const running = {
    runId: `run-1`,
    state: `running`,
    workflow: { name: `Six phases`, steps: [{ id: `s1`, needs: [] }] },
    steps: [{ stepId: `s1`, conversationId: `step-1`, state: `running` }],
} as unknown as WorkflowRun;

// openBeside reserves the column before the chat exists; between the claim and the open, the id names nothing yet.
it(`draws the chat that was picked, and no column for one that never arrived`, async () => {
    const chat = useChat();
    const mine = named(chat.active.value, `mine`);
    const other = named(newChat(), `other`);
    chat.setActive(mine.conversationId);
    await mountPanel();
    chat.openBeside(`claimed-by-nobody`);
    await settle();
    expect(onScreen()).toEqual([`shows-mine`]);

    chat.setActive(other.conversationId);
    await settle();
    expect(onScreen()).toEqual([`shows-other`]);
});

// The ledger goes empty for a moment on a push, and a pick made in it must still end the follow.
it.each([
    [`holds it`, [running]],
    [`has no reading for it`, []],
])(`lets go of a run picked away from while the ledger %s`, async (_name, atPick) => {
    const chat = useChat();
    const mine = named(chat.active.value, `mine`);
    await mountPanel();
    runs.value = [running];
    showRun(`run-1`, `live`);
    await settle();
    expect(chat.panes.value).toEqual([`step-1`]);

    runs.value = atPick;
    await settle();
    chat.setActive(mine.conversationId);
    await settle();
    runs.value = [{ ...running }];
    await settle();

    expect(chatRun.value).toBeUndefined();
    expect(onScreen()).toEqual([`shows-mine`]);
});
