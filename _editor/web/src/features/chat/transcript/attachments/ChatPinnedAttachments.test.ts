// A pinned prompt's attachments as tiles: how many a docked and a wide pane draw before the count takes over, and that
// what the count opens is all of them.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { CHAT_SURFACE } from "../../../../models/conversations/tools/chatToolSurface";
import ChatPinnedAttachments from "./ChatPinnedAttachments.vue";

const openFile = jest.fn();
let app: App | undefined;

const mount = (names: readonly string[]): HTMLElement => {
    const element = document.createElement(`div`);
    document.body.append(element);
    const attachments = names.map((name) => ({ name, path: `sent/${name}`, ...(name.endsWith(`.png`) && { previewUrl: `blob:${name}` }) }));
    app = createApp({ render: () => h(ChatPinnedAttachments, { attachments }) });
    app.provide(CHAT_SURFACE, { imageUrl: () => undefined, openFile });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    return element;
};

beforeEach(() => {
    openFile.mockClear();
    // jsdom measures every box as 0×0, which AnchoredOverlay reads as an anchor that has gone away and closes over.
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockReturnValue(new DOMRect(600, 40, 44, 44));
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    jest.restoreAllMocks();
});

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

it.each([
    [[`a.png`], [`a.png`], [`a.png`]],
    [
        [`a.png`, `b.png`],
        [`a.png`, `b.png`],
        [`a.png`, `b.png`],
    ],
    [
        [`a.png`, `b.png`, `c.png`],
        [`a.png`, `+2`],
        [`a.png`, `b.png`, `c.png`],
    ],
    [
        [`a.png`, `b.png`, `c.png`, `d.png`],
        [`a.png`, `+3`],
        [`a.png`, `b.png`, `c.png`, `d.png`],
    ],
    [
        [`a.png`, `b.png`, `c.png`, `d.png`, `e.png`],
        [`a.png`, `+4`],
        [`a.png`, `b.png`, `c.png`, `+2`],
    ],
])(`draws %j as %j docked and %j wide`, (names, docked, wide) => {
    const element = mount(names);
    expect(drawnAt(element, `docked`)).toEqual(docked);
    expect(drawnAt(element, `wide`)).toEqual(wide);
});

it(`draws a file as its ending, named to a screen reader, and opens it on a press`, () => {
    const element = mount([`sizes.csv`]);
    expect(element.textContent?.trim()).toBe(`csv`);
    element.querySelector<HTMLButtonElement>(`button[aria-label="Open sizes.csv"]`)!.click();
    expect(openFile).toHaveBeenCalledWith(`sent/sizes.csv`, undefined);
});

it(`opens every attachment from the count, and goes once a file is opened from it`, async () => {
    const element = mount([`a.png`, `b.png`, `c.png`, `sizes.csv`, `notes.md`]);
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
