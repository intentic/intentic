import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { usePaneFocus } from "../paneFocus";

// Pins which pane takes the keyboard and where the caret lands: only a pane not already focused raises itself, and the
// caret goes into the focused pane's composer when the shell asks for it or the chat connects, never on a phone, into a
// pane the reader is not in, or out of a search they are typing.

const paneOf = ({ focused = true, mobile = false } = {}) => {
    const input = document.createElement(`textarea`);
    document.body.append(input);
    const state = {
        composerFocus: ref(0),
        connected: ref(false),
        mobile: ref(mobile),
        input: ref<HTMLTextAreaElement | null>(input),
        raise: jest.fn(),
        grow: jest.fn(),
    };
    const focus = effectScope().run(() => usePaneFocus({ ...state, focused: () => focused }))!;
    const settled = async (): Promise<boolean> => {
        await nextTick();
        await nextTick();
        return document.activeElement === input;
    };
    return {
        state,
        focus,
        input,
        asked: (): Promise<boolean> => {
            state.composerFocus.value += 1;
            return settled();
        },
        connects: (): Promise<boolean> => {
            state.connected.value = true;
            return settled();
        },
    };
};
afterEach(() => document.body.replaceChildren());

it(`raises only a pane that does not hold the focus already`, () => {
    const [here, aside] = [paneOf(), paneOf({ focused: false })];
    here.focus.takeFocus();
    aside.focus.takeFocus();
    expect([here.state.raise.mock.calls.length, aside.state.raise.mock.calls.length]).toEqual([0, 1]);
});

it(`puts the caret at the end of the focused pane's words when the shell asks, and in no other pane`, async () => {
    const { input, asked } = paneOf();
    input.value = `carry on with the docs`;
    expect(await asked()).toBe(true);
    expect([input.selectionStart, input.selectionEnd]).toEqual([input.value.length, input.value.length]);
    expect(await paneOf({ focused: false }).asked()).toBe(false);
    expect(document.activeElement).toBe(input);
});

it(`puts it there once the chat connects, but not on a phone or in a pane the reader is not in`, async () => {
    const phone = paneOf({ mobile: true });
    expect([await phone.connects(), await paneOf({ focused: false }).connects(), await paneOf().connects()]).toEqual([false, false, true]);
    // Sized either way: a restored draft needs its height whether or not the caret goes in.
    expect(phone.state.grow.mock.calls.length).toBeGreaterThan(0);
});

it(`leaves it in a search the reader is typing when a chat connects, and takes it when the shell asks`, async () => {
    const search = document.createElement(`input`);
    search.setAttribute(`role`, `searchbox`);
    document.body.append(search);
    search.focus();
    const { connects, asked } = paneOf();
    expect([await connects(), await asked()]).toEqual([false, true]);
});
