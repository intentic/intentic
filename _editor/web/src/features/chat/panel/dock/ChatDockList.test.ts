import "@intentic/testing/dom";
import { defineComponent, h, nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";
import ChatDock from "./ChatDock.vue";
import ChatDockList from "./ChatDockList.vue";

// A line's list opens over the line itself, and is put away by every press that is not about it.

const mount = mounting();
const footer = async () => {
    const Host = defineComponent(
        () => () =>
            h(`div`, [
                h(`p`, { "data-transcript": `` }, `the reply`),
                h(`div`, { class: `chat-footer` }, [
                    h(ChatDock, () =>
                        h(`div`, { class: `chat-dock-row` }, [
                            h(ChatDockList, { count: `1/2`, header: `Needs you` }, () => h(`button`, { "data-row": `` }, `one`)),
                        ]),
                    ),
                    h(`textarea`),
                ]),
            ]),
    );
    const element = mount(Host);
    const at = <T extends HTMLElement>(selector: string): T => element.querySelector<T>(selector)!;
    const open = async (): Promise<void> => {
        at(`[data-dock-list]`).click();
        await nextTick();
        await nextTick();
    };
    await open();
    return {
        at,
        open,
        sheet: () => element.querySelector(`[data-dock-sheet]`),
        press: async (selector: string): Promise<void> => {
            at(selector).dispatchEvent(new Event(`pointerdown`, { bubbles: true }));
            await nextTick();
        },
        escape: async (selector: string): Promise<boolean> => {
            const went = at(selector).dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true }));
            await nextTick();
            return went;
        },
    };
};

it(`opens in the dock's own box, beside the line it covers, with the keyboard in it`, async () => {
    const { at, sheet } = await footer();
    expect(sheet()?.parentElement).toBe(at(`[data-chat-dock]`));
    expect(document.activeElement).toBe(sheet());
});

it.each([
    [`stays for a press in it`, `[data-row]`, true],
    [`stays for a press in the message box under it, whose words are about it`, `textarea`, true],
    [`goes for a press in the transcript`, `[data-transcript]`, false],
])(`%s`, async (_what, target, stays) => {
    const { sheet, press } = await footer();
    await press(target);
    expect(sheet() !== null).toBe(stays);
});

it(`goes on Escape, and hands the keyboard back to the count it was opened from`, async () => {
    const { at, sheet, escape } = await footer();
    await escape(`[data-row]`);
    await nextTick();
    expect([sheet(), document.activeElement === at(`[data-dock-list]`)]).toEqual([null, true]);
});

// There it says what those words are: an answer, or a message instead (dockAnswer.ts).
it(`leaves Escape to a message box with words in it`, async () => {
    const { at, sheet, escape } = await footer();
    at<HTMLTextAreaElement>(`textarea`).value = `a note`;
    expect([await escape(`textarea`), sheet() !== null]).toEqual([true, true]);
    at<HTMLTextAreaElement>(`textarea`).value = ``;
    expect([await escape(`textarea`), sheet()]).toEqual([false, null]);
});
