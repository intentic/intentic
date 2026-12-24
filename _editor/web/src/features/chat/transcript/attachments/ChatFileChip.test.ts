import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type ChatSurface, CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import type { FileQuickLook } from "../../drafts/fileQuickLook";
import ChatFileChip from "./ChatFileChip.vue";

// A sent file as its chip, and the card a look at it opens: what of the file was read, and what was not.

// A 2.4 MB log, read at both ends.
const LOG: FileQuickLook = {
    present: true,
    size: 2_400_000,
    head: `21:26:45 INFO  starting setup\n21:26:46 WARN  folder sync retry 1/5`,
    headBytes: 8_192,
    tail: `21:41:02 ERROR sync never settled`,
    tailBytes: 8_192,
    binary: false,
};
const openFile = jest.fn();
const mount = mounting();
const draw = (look?: FileQuickLook, surface: ChatSurface = { imageUrl: () => undefined, openFile }): HTMLElement =>
    mount(ChatFileChip, { name: `setup.log`, path: `sent/setup.log`, look }, { provides: [provided(CHAT_SURFACE, surface)] });
const card = (): Element | null => document.querySelector(`.ui-anchored`);

// jsdom measures every box as 0×0, which AnchoredOverlay reads as an anchor that has gone away and closes over.
const at = (left: number): void => void jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(left, 100, 200, 40));
beforeEach(() => at(600));
afterEach(() => jest.restoreAllMocks());

it(`opens the file on a press, and is no control where there is nothing to open it with`, () => {
    draw(LOG).querySelector(`button`)!.click();
    expect(openFile).toHaveBeenCalledWith(`sent/setup.log`);
    const published = draw(LOG, { imageUrl: () => undefined });
    expect(published.querySelector(`button`)).toBeNull();
    expect(published.textContent).toContain(`setup.log`);
});

it(`counts the lines only of a file it has all of`, () => {
    expect(draw(LOG).textContent).not.toContain(`lines`);
    expect(draw({ ...LOG, size: 64, headBytes: 64, tail: undefined, tailBytes: 0 }).textContent).toContain(`2 lines`);
});

it.each<[string, FileQuickLook, string[]]>([
    [`both ends, saying the middle is missing`, LOG, [`21:26:45 INFO  starting setup`, `not shown`, `21:41:02 ERROR sync never settled`]],
    [`what a file is, where it has no text to show`, { ...LOG, head: ``, tail: undefined, tailBytes: 0, binary: true }, [`Not text`]],
])(`shows %s`, async (_name, look, said) => {
    draw(look).querySelector(`button`)!.dispatchEvent(new FocusEvent(`focus`));
    await waitFor(() => expect(card()).not.toBeNull());
    for (const words of said) {
        expect(card()!.textContent).toContain(words);
    }
});

// placeAnchored trades a side only for its opposite, so a card with no room either side was placed off the window's edge.
it(`drops the card under the chip when neither side of it has room`, async () => {
    at(300);
    draw(LOG).querySelector(`button`)!.dispatchEvent(new FocusEvent(`focus`));
    await waitFor(() => expect(card()?.className).toContain(`ui-anchored-bottom`));
});
