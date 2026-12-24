import { nextTick, shallowRef } from "vue";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { inSetup } from "../../../../testing/inSetup";
import { useModelOpen } from "./composerModelOpen";

// A turn stopped before anything of it was sent was about to go to the wrong place, so the model picker opens by itself:
// where the stop was pressed, not in another window following the chat, nor for a chat already standing called back.
it(`opens the model picker as this window's stop hands the words back, until the next turn opens`, async () => {
    const chat = shallowRef(new Conversation(`c1`));
    const { result: open, stop } = inSetup(() => useModelOpen(() => chat.value));
    const back = async (here: boolean): Promise<boolean> => {
        chat.value.turn.back.calledBack.value = { provider: `claude`, here };
        await nextTick();
        return open.value;
    };
    expect(await back(true)).toBe(true);
    chat.value.turn.back.opened(undefined);
    await nextTick();
    expect(open.value).toBe(false);
    expect(await back(false)).toBe(false);

    const other = new Conversation(`c2`);
    other.turn.back.calledBack.value = { provider: `claude`, here: true };
    chat.value = other;
    await nextTick();
    expect(open.value).toBe(false);
    stop();
});
