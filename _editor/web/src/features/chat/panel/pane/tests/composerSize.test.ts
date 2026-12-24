import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { beginResizeGesture, growTextarea } from "@intentic/ui";
import { defineComponent, ref } from "vue";
import { mounting } from "../../../../../testing/mounting";
import { useComposerSize } from "../composerSize";

// Pins the composer box's cap (the pane's free height less the composer's chrome and a strip of transcript, floored,
// kept while nothing is laid out) and its growth: a keystroke that only adds text never collapses the box first.

// jsdom lays nothing out, so each element's layout is given.
const laidOut = <E extends HTMLElement>(element: E, name: `offsetHeight` | `clientHeight`, value: number): E => Object.defineProperty(element, name, { configurable: true, value });
const mount = mounting();
const sizeOf = (pane: number) => {
    const scroller = ref<HTMLElement | null>(laidOut(document.createElement(`div`), `clientHeight`, pane));
    const footer = ref<HTMLElement | null>(laidOut(document.createElement(`div`), `offsetHeight`, 160));
    const input = ref<HTMLTextAreaElement | null>(laidOut(document.createElement(`textarea`), `offsetHeight`, 40));
    let size!: ReturnType<typeof useComposerSize>;
    mount(
        defineComponent(() => {
            size = useComposerSize({ scroller, footer, input });
            return () => undefined;
        }),
    );
    size.grow();
    return { footer: footer.value!, input, size };
};

it(`caps the box at the pane's height less the composer's chrome and the transcript strip, never under the floor`, () => {
    // 900 - (160 - 40) - 72
    expect([sizeOf(900), sizeOf(300)].map(({ size }) => size.composerCap.value)).toEqual([708, 192]);
});

it(`keeps the last good cap while nothing is laid out, or the composer has gone`, () => {
    const { size, footer, input } = sizeOf(900);
    laidOut(footer, `offsetHeight`, 0);
    size.grow();
    input.value = null;
    size.grow();
    expect(size.composerCap.value).toBe(708);
});

// A drag of the chat's edge resizes the pane on every frame; the box is measured once, when it lets go.
it(`measures again once a drag of a resize handle lets go, not on every frame of it`, async () => {
    const observed: (() => void)[] = [];
    stubGlobal(
        `ResizeObserver`,
        class {
            constructor(callback: () => void) {
                observed.push(callback);
            }
            observe(): void {}
            disconnect(): void {}
        },
    );
    const { size, footer } = sizeOf(900);
    unstubAllGlobals();
    const end = beginResizeGesture();
    laidOut(footer, `offsetHeight`, 260);
    observed[0]!();
    expect(size.composerCap.value).toBe(708);
    end();
    await Promise.resolve();
    expect(size.composerCap.value).toBe(608);
});

it(`collapses the box to measure it when text was removed or replaced, and not for text only gained`, () => {
    const input = Object.defineProperty(document.createElement(`textarea`), `scrollHeight`, { value: 40 });
    const collapsed = jest.fn();
    let height = ``;
    Object.defineProperty(input.style, `height`, {
        get: () => height,
        set: (next: string) => {
            height = next;
            void (next === `auto` && collapsed());
        },
    });
    const collapses = [`hel`, `help`, `xhelp`, `xhel`, `jhel`].map((text) => {
        collapsed.mockClear();
        input.value = text;
        growTextarea(input, 708);
        return collapsed.mock.calls.length;
    });
    expect(collapses).toEqual([1, 0, 0, 1, 1]);
});
