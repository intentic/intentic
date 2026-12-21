// The corner this pins: a bar arrives at the window's right edge with its own controls at its right end, and the
// reserve for the window's buttons only reached it on the NEXT frame, so one frame painted that bar's last control
// under the buttons. Every view mounts through a dynamic import, so no click, keypress or route change is still
// pending when its bars land; the measurement has to follow the document instead. Frames are pumped by hand here,
// and the assertions that matter are the ones made without pumping one.
import "@intentic/testing/dom";
import { IconStub } from "@intentic/ui/testing";
import { stubGlobal, unstubAllGlobals, mocked } from "@intentic/testing/bun";
import { type App, createApp } from "vue";
import { workDesktopWindow } from "../../app/environments/desktop";
import WindowControls from "./WindowControls.vue";
import * as desktopOriginal from "../../app/environments/desktop";

// Partial, over the real module: the component reaches for whatever the desktop lane grows next, and a mock listing
// its exports by hand fails the mount the day one is added.
jest.doMock("../../app/environments/desktop", () => ({
    ...desktopOriginal,
    desktopFrameless: () => true,
    // Both fire on mount; the real ones navigate to an `intentic://` link jsdom cannot follow.
    workDesktopWindow: jest.fn(),
    announceDesktopMode: jest.fn(),
}));

jest.doMock("vue-router", () => ({ useRoute: () => ({ fullPath: `/workspace` }) }));

const RESERVE = `padding-inline-end`;

let app: App | undefined;
let pending: FrameRequestCallback | undefined;

const frame = (): void => {
    const run = pending;
    pending = undefined;
    run?.(0);
};

const mountControls = (): void => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp(WindowControls);
    app.component(`Icon`, IconStub);
    app.mount(host);
};

// jsdom lays nothing out, so the geometry is supplied the way the browser would have measured it: the buttons in the
// top-right corner of a 1280-wide window, and every bar running the window's full width along the top edge — into
// the corner, which is exactly the case under test.
const layOut = (): void => {
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (this: HTMLElement) {
        return this.classList.contains(`window-controls`) ? new DOMRect(1160, 0, 120, 36) : new DOMRect(0, 0, 1280, 36);
    });
};

// The document as a view leaves it: one bar inside a subtree, the way a route's component mounts it.
const mountView = (): HTMLElement => {
    const view = document.createElement(`div`);
    view.innerHTML = `<div class="ws"><div class="view-header">file tabs</div><div class="pane"></div></div>`;
    document.body.append(view);
    return view;
};

const barOf = (view: HTMLElement): HTMLElement => view.querySelector(`.view-header`) as HTMLElement;

// One turn of the microtask queue, which is where the arrival observer runs; never a frame.
const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
};

beforeEach(() => {
    document.body.replaceChildren();
    pending = undefined;
    layOut();
    stubGlobal(`requestAnimationFrame`, (callback: FrameRequestCallback) => {
        pending = callback;
        return 1;
    });
    stubGlobal(`cancelAnimationFrame`, () => {
        pending = undefined;
    });
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    unstubAllGlobals();
    jest.restoreAllMocks();
});

it(`reserves the corner on a bar that arrived after mount, before the frame it would have painted under the buttons in`, async () => {
    mountControls();
    frame();

    const view = mountView();
    await settle();

    expect(barOf(view).style.getPropertyValue(RESERVE)).toBe(`var(--window-controls-width)`);
    expect(pending, `a frame is still pending, so the reserve was not what this one landed`).toBeUndefined();
});

/* ONE BAR HOLDS THE CORNER AT A TIME, and it hands the corner over the moment the layout changes under it. */
it(`hands the corner from one bar to the next as views come and go`, async () => {
    mountControls();
    frame();

    const first = mountView();
    await settle();
    first.remove();
    await settle();

    expect(barOf(first).style.getPropertyValue(RESERVE), `a bar that left keeps no reserve`).toBe(``);
    expect(barOf(first).hasAttribute(`data-window-corner`), `nor the mark that said it held the corner`).toBe(false);

    const second = mountView();
    await settle();

    expect(barOf(second).style.getPropertyValue(RESERVE)).toBe(`var(--window-controls-width)`);
    // What a bar reads to lay itself out for the room it gave up (ChatTabs.vue).
    expect(barOf(second).getAttribute(`data-window-corner`)).toBe(`width`);
});

/* A SURFACE WITH NO BAR ALONG ITS TOP is handed the band to keep clear, and gives it back once a bar takes the corner. */
it(`hands the band to a surface at the corner, and takes it back when a bar arrives there`, async () => {
    mountControls();
    frame();

    const view = document.createElement(`div`);
    view.innerHTML = `<div class="chat-panel" data-window-band><div class="pane"></div></div>`;
    document.body.append(view);
    await settle();
    const surface = view.querySelector(`[data-window-band]`) as HTMLElement;

    expect(surface.style.getPropertyValue(`--window-band`)).toBe(`var(--bar-height)`);
    expect(surface.style.getPropertyValue(RESERVE)).toBe(``);

    surface.insertAdjacentHTML(`afterbegin`, `<div class="view-header">chat tabs</div>`);
    await settle();

    expect(surface.style.getPropertyValue(`--window-band`), `a surface whose top row is a bar keeps no band`).toBe(``);
    expect(barOf(view).style.getPropertyValue(RESERVE)).toBe(`var(--window-controls-width)`);
});

/* A STRIP AT THE WINDOW'S EDGE (the opened tabs tucked there stood so until 2026-12-03): the pane's bar stops 32px short
   of it. The strip keeps the band clear so its icons start under the ✕, and the bar gives up only what the buttons still
   cover of it. */
it(`clears the band on a strip beside the corner's bar, and narrows that bar's reserve to what the buttons cover`, async () => {
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains(`window-controls`)) {
            return new DOMRect(1160, 0, 120, 36);
        }
        return this.hasAttribute(`data-window-band`) ? new DOMRect(1248, 0, 32, 760) : new DOMRect(0, 0, 1248, 36);
    });
    mountControls();
    frame();

    const view = mountView();
    view.insertAdjacentHTML(`beforeend`, `<div class="side-tucked" data-window-band></div>`);
    await settle();
    expect(view.querySelector<HTMLElement>(`[data-window-band]`)?.style.getPropertyValue(`--window-band`)).toBe(`var(--bar-height)`);
    expect(barOf(view).style.getPropertyValue(RESERVE)).toBe(`max(0px, calc(var(--window-controls-width) - 32px))`);
});

/* A box parked past the window's edge (the chat folded behind it, inert) is out of sight and holds nothing. */
it(`hands nothing to a surface parked past the window's edge`, async () => {
    jest.spyOn(HTMLElement.prototype, `getBoundingClientRect`).mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains(`window-controls`)) {
            return new DOMRect(1160, 0, 120, 36);
        }
        return this.hasAttribute(`data-window-band`) ? new DOMRect(1280, 0, 480, 760) : new DOMRect(0, 0, 1280, 36);
    });
    mountControls();
    frame();

    const view = mountView();
    view.insertAdjacentHTML(`beforeend`, `<section class="chat-panel" data-window-band></section>`);
    await settle();

    expect(view.querySelector<HTMLElement>(`[data-window-band]`)?.style.getPropertyValue(`--window-band`)).toBe(``);
    expect(barOf(view).style.getPropertyValue(RESERVE)).toBe(`var(--window-controls-width)`);
});

/* The opened tabs tucked away stay laid out, hidden, as wide as they stood: their bar reaches as far as the
   pane's beside it, and must not take the corner from the one on screen. */
it(`leaves the corner to the bar on screen when a hidden one reaches as far`, async () => {
    mountControls();
    frame();

    // jsdom computes no visibility, so the browser's answer for the hidden column is supplied, as the geometry is.
    const hidden = mountView();
    barOf(hidden).checkVisibility = (): boolean => false;
    const shown = mountView();
    await settle();

    expect(barOf(shown).style.getPropertyValue(RESERVE)).toBe(`var(--window-controls-width)`);
    expect(barOf(hidden).style.getPropertyValue(RESERVE)).toBe(``);
});

/* Nothing but the three buttons is drawn: no bar, no strip, no fill — the page under them is the handle. */
it(`draws the window's three buttons and marks the document frameless for as long as it is up`, () => {
    mountControls();

    expect(document.querySelectorAll(`.window-control`)).toHaveLength(3);
    expect(document.documentElement.hasAttribute(`data-frameless`)).toBe(true);
    expect(document.querySelector(`.window-controls`)?.parentElement?.children).toHaveLength(1);

    app?.unmount();
    app = undefined;

    expect(document.documentElement.hasAttribute(`data-frameless`)).toBe(false);
});

/* THE PRESS THAT MOVES THE WINDOW. The move loop the platform starts is asynchronous and cannot be told the button
   is already up, so the page asks for it only once the press has travelled with the button held, and never once the
   page itself has started a drag. A click on the background, or a drag a surface took over, used to leave the window
   glued to the pointer. */
describe(`a press on the background`, () => {
    const verb = mocked(workDesktopWindow);
    let ground: HTMLElement;

    // Below the title band (the buttons are 36 high), on a plain element: nothing claims it, so it is the window's.
    const press = (x: number, y: number, detail = 1): void => {
        ground.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true, button: 0, clientX: x, clientY: y, detail }));
    };
    const travel = (x: number, y: number, buttons = 1): void => {
        window.dispatchEvent(new MouseEvent(`pointermove`, { bubbles: true, buttons, clientX: x, clientY: y }));
    };

    // jsdom lays nothing out: an element wide enough that no press lands on its scrollbar edge. Defined rather than
    // spied on, since a spy cannot stand in for an accessor.
    const measured: [string, PropertyDescriptor | undefined][] = [];
    const sized = (name: "clientWidth" | "clientHeight", value: number): void => {
        measured.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
        Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
    };

    afterEach(() => {
        for (const [name, descriptor] of measured.splice(0)) {
            if (descriptor === undefined) {
                delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
            } else {
                Object.defineProperty(HTMLElement.prototype, name, descriptor);
            }
        }
    });

    beforeEach(() => {
        sized(`clientWidth`, 1280);
        sized(`clientHeight`, 800);
        ground = document.createElement(`div`);
        document.body.append(ground);
        mountControls();
        verb.mockClear();
    });

    it(`asks for the window only once the press has travelled with the button down`, () => {
        press(600, 300);
        expect(verb).not.toHaveBeenCalled();
        travel(602, 301);
        expect(verb, `a shaky click is not a drag`).not.toHaveBeenCalled();
        travel(612, 300);
        expect(verb).toHaveBeenCalledWith(`drag`);
        expect(verb).toHaveBeenCalledTimes(1);
        travel(640, 300);
        expect(verb, `asked once per press`).toHaveBeenCalledTimes(1);
    });

    it(`never asks after the button came up`, () => {
        press(600, 300);
        window.dispatchEvent(new MouseEvent(`pointerup`, { bubbles: true, button: 0, clientX: 600, clientY: 300 }));
        travel(640, 300);
        expect(verb).not.toHaveBeenCalled();
    });

    it(`never asks while the button is no longer held, even if its release was never seen`, () => {
        press(600, 300);
        travel(640, 300, 0);
        expect(verb).not.toHaveBeenCalled();
        travel(680, 300);
        expect(verb, `the press was let go when the button read up`).not.toHaveBeenCalled();
    });

    it(`never asks once the page started a drag of its own`, () => {
        press(600, 300);
        window.dispatchEvent(new Event(`dragstart`, { bubbles: true }));
        travel(640, 300);
        expect(verb).not.toHaveBeenCalled();
    });

    it(`still maximises on the second click in the band, on the press itself`, () => {
        press(600, 10, 2);
        expect(verb).toHaveBeenCalledWith(`maximize`);
    });

    /* THE HIGHLIGHT A DRAG USED TO LEAVE BEHIND. The webview anchors a selection at the caret position nearest the
       press — for a press on the empty band, a line of text elsewhere on the screen — and extends it over the very
       travel that asks for the drag; the platform's move loop then takes the button's release, so it went on
       extending with the button already up. Refusing `selectstart` for the press settles both. */
    describe(`the selection under it`, () => {
        // What the webview would start; true when the page refused it.
        const selects = (): boolean => {
            const event = new Event(`selectstart`, { bubbles: true, cancelable: true });
            ground.dispatchEvent(event);
            return !event.defaultPrevented;
        };

        it(`selects nothing for as long as a press the window took is down`, () => {
            press(600, 300);
            expect(selects(), `the press is the window's from the moment it lands`).toBe(false);
            travel(612, 300);
            expect(verb).toHaveBeenCalledWith(`drag`);
            expect(selects(), `and stays the window's for the whole of the move loop`).toBe(false);
        });

        it(`selects again once the button is up`, () => {
            press(600, 300);
            window.dispatchEvent(new MouseEvent(`pointerup`, { bubbles: true, button: 0, clientX: 600, clientY: 300 }));
            expect(selects()).toBe(true);
        });

        /* The press the move loop left behind: no release ever arrives, so the first move with the button already up ends it. */
        it(`selects again once a move finds the release the move loop swallowed`, () => {
            press(600, 300);
            travel(612, 300);
            expect(verb).toHaveBeenCalledWith(`drag`);
            travel(640, 300, 0);
            expect(selects()).toBe(true);
        });

        it(`selects nothing under the double-click that maximises`, () => {
            press(600, 10, 2);
            expect(selects(), `a word picked out of the band is not what a maximise meant`).toBe(false);
        });

        it(`leaves a press the page kept to select as it likes`, () => {
            const button = document.createElement(`button`);
            ground.append(button);
            button.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true, button: 0, clientX: 600, clientY: 300 }));
            expect(verb).not.toHaveBeenCalled();
            expect(selects()).toBe(true);
        });
    });
});
