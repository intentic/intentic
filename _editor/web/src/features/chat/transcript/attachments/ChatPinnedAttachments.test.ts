import "@intentic/testing/dom";
import { nextTick } from "vue";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import { provided } from "../../../../testing/inSetup";
import { mounting } from "../../../../testing/mounting";
import ChatPinnedAttachments from "./ChatPinnedAttachments.vue";

// A pinned prompt's attachments as tiles: how many a docked and a wide pane draw before the count takes over, and that
// what the count opens is all of them.

const openFile = jest.fn();
const mount = mounting();
const draw = (names: readonly string[]): HTMLElement => {
    const attachments = names.map((name) => ({ name, path: `sent/${name}`, ...(name.endsWith(`.png`) && { previewUrl: `blob:${name}` }) }));
    return mount(ChatPinnedAttachments, { attachments }, { provides: [provided(CHAT_SURFACE, { imageUrl: () => undefined, openFile })] });
};

// jsdom measures every box as 0×0, which AnchoredOverlay reads as an anchor that has gone away and closes over.
beforeEach(() => void jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(600, 40, 44, 44)));
afterEach(() => jest.restoreAllMocks());

// What each width draws, read off the container-query classes: jsdom has no width to answer them with.
const drawnAt = (element: HTMLElement, width: `docked` | `wide`): string[] => {
    const gone = (part: Element): boolean => part.classList.contains(width === `docked` ? `hidden` : `@lg:hidden`);
    return [...element.firstElementChild!.children]
        .filter((part) => !gone(part))
        .map((part) =>
            part.matches(`button`)
                ? [...part.children].filter((count) => !gone(count)).map((count) => count.textContent)[0]!
                : (part.querySelector(`img`)?.alt ?? part.querySelector(`button`)!.getAttribute(`aria-label`)!),
        );
};

const FIVE = [`a.png`, `b.png`, `c.png`, `d.png`, `e.png`];
it.each([
    [2, [`a.png`, `b.png`], [`a.png`, `b.png`]],
    [3, [`a.png`, `+2`], [`a.png`, `b.png`, `c.png`]],
    [4, [`a.png`, `+3`], [`a.png`, `b.png`, `c.png`, `d.png`]],
    [5, [`a.png`, `+4`], [`a.png`, `b.png`, `c.png`, `+2`]],
])(`draws %p of them as %j docked and %j wide`, (count, docked, wide) => {
    const element = draw(FIVE.slice(0, count));
    expect(drawnAt(element, `docked`)).toEqual(docked);
    expect(drawnAt(element, `wide`)).toEqual(wide);
});

it(`opens every attachment from the count, and goes once a file is opened from it`, async () => {
    const element = draw([`a.png`, `b.png`, `c.png`, `sizes.csv`, `notes.md`]);
    element.querySelector<HTMLButtonElement>(`button[aria-label="Show all 5 attachments"]`)!.click();
    await nextTick();

    const panel = document.querySelector<HTMLElement>(`[role="dialog"]`)!;
    expect(panel.textContent).toContain(`sizes.csv`);
    expect(panel.textContent).toContain(`notes.md`);

    panel.querySelector<HTMLButtonElement>(`button[aria-label="Open notes.md"]`)!.click();
    await nextTick();
    expect(openFile).toHaveBeenCalledWith(`sent/notes.md`, undefined);
    expect(document.querySelector(`[role="dialog"]`)).toBeNull();
});
