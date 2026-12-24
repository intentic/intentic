// Editing a sent message through the real composer: arming commits nothing (what a send would replace stays struck
// through), and Send is the only thing that spends. The conversation-level rewind is pinned in conversation.test.ts.
import { button, composer, mountPanel, pressKey, settle, useMountedPanel } from "../../../testing/mountedChatPanel";
import type { Conversation } from "../../../models/conversations/session/conversation";
import { useChat } from "../../../models/conversations/run/useChat";

useMountedPanel();

const struck = (): number => document.querySelectorAll(`.chat-doomed`).length;

// A settled two-turn chat with an edit of its second prompt armed over a half-written draft.
const armedEdit = async (): Promise<Conversation> => {
    const conversation = useChat().active.value;
    conversation.transcript.restoreMessages([
        { role: `user`, text: `fix the bug`, checkpointId: `cp-0`, rewindIndex: 0 },
        { role: `assistant`, text: `fixed it` },
        { role: `user`, text: `now ship it`, checkpointId: `cp-2`, rewindIndex: 2 },
        { role: `assistant`, text: `shipped` },
    ]);
    conversation.draft.value = `something half-written`;
    await mountPanel();
    conversation.transcript.beginEdit(conversation.transcript.messages.value[2]!);
    await settle();
    return conversation;
};

it.each([
    [
        `Cancel`,
        async () => {
            button(`Cancel`)!.click();
            await settle();
        },
    ],
    [`Escape`, () => pressKey(`Escape`)],
])(`arms at no cost: %s lifts the strikes and returns the displaced draft`, async (_name, cancel) => {
    const conversation = await armedEdit();
    expect(composer().value).toBe(`now ship it`);
    expect(struck()).toBe(2);

    await cancel();
    expect(struck()).toBe(0);
    expect(composer().value).toBe(`something half-written`);
    expect(conversation.transcript.messages.value).toHaveLength(4);
});

// Appended at the end instead, it would land after the turns it is meant to replace; an empty box would drop those turns
// and ask nothing.
it(`sends the replacement through the edit path, never as a new message nor from an empty box`, async () => {
    const conversation = await armedEdit();
    const submitEdit = jest.spyOn(conversation.transcript, `submitEdit`).mockResolvedValue(true);
    const say = jest.spyOn(conversation.turn, `say`).mockResolvedValue(undefined);

    conversation.draft.value = ``;
    await settle();
    await pressKey(`Enter`);
    expect(submitEdit).not.toHaveBeenCalled();
    expect(conversation.transcript.editing.value).not.toBeUndefined();

    conversation.draft.value = `ship it to staging`;
    await settle();
    await pressKey(`Enter`);
    expect(submitEdit).toHaveBeenCalledWith(`ship it to staging`, [], undefined, undefined);
    expect(say).not.toHaveBeenCalled();
    expect(composer().value).toBe(``);
});
