import "@intentic/testing/dom";
import * as actualUi from "@intentic/ui";
import type { Terminal } from "@xterm/xterm";
import { ref } from "vue";

// Pins what holding a terminal leaves of the keyboard: down where it was down, up where the reader was typing.

const realUi = { ...actualUi };
const keyboardOpen = ref(false);
jest.doMock("@intentic/ui", () => ({ ...realUi, useDevice: () => ({ ...realUi.useDevice(), keyboardOpen }) }));
const { bindTerminalTouch } = await import("./bindTouch");

const stage = () => {
    const host = document.createElement(`div`);
    const element = host.appendChild(document.createElement(`div`));
    const textarea = element.appendChild(document.createElement(`textarea`));
    document.body.append(host);
    // What xterm does with the press behind a menu, whoever made it.
    element.addEventListener(`mousedown`, () => textarea.focus());
    element.addEventListener(`contextmenu`, () => textarea.select());
    const term = {
        element,
        textarea,
        rows: 24,
        modes: { mouseTrackingMode: `none` },
        buffer: { active: { type: `normal`, viewportY: 0 } },
        blur: () => textarea.blur(),
    } as unknown as Terminal;
    bindTerminalTouch(term, host);
    const hold = (pointerType: string): void => {
        const press = { bubbles: true, pointerType, pointerId: 1 };
        element.dispatchEvent(new PointerEvent(`pointerdown`, press));
        element.dispatchEvent(new MouseEvent(`mousedown`, { bubbles: true, button: 2 }));
        element.dispatchEvent(new PointerEvent(`contextmenu`, press));
    };
    return { hold, textarea };
};

beforeEach(() => (keyboardOpen.value = false));
afterEach(() => document.body.replaceChildren());

test(`holding a terminal leaves the keyboard down, on one just opened too, which has the focus`, () => {
    const { hold, textarea } = stage();
    textarea.focus();
    hold(`touch`);
    expect(document.activeElement).not.toBe(textarea);
});

test(`holding a terminal being typed into keeps the keyboard`, () => {
    const { hold, textarea } = stage();
    textarea.focus();
    keyboardOpen.value = true;
    hold(`touch`);
    expect(document.activeElement).toBe(textarea);
});

test(`a right click takes the focus, as a click does`, () => {
    const { hold, textarea } = stage();
    hold(`mouse`);
    expect(document.activeElement).toBe(textarea);
});
