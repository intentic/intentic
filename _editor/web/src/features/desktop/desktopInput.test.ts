// What the owner's hands become on the desktop's wire. Each case is one decision the daemon cannot undo: a click aimed
// at the letterbox instead of the picture, a double click replayed as a triple, a keystroke left with the host or
// stolen from it.
import "@intentic/testing/dom";
import type { InputMessage } from "../../models/browsers/inputWire";
import { desktopPort, keyMessage, pointerMessage, wheelGauge } from "./desktopInput";

const picture = (left: number, top: number, width: number, height: number): HTMLElement => {
    const canvas = document.createElement(`canvas`);
    canvas.getBoundingClientRect = () => new DOMRect(left, top, width, height);
    return canvas;
};

// The desktop is 1280x800 and the canvas object-contain'd: this pane letterboxes it to 640x400, 320px into the box.
it.each([
    [`the picture's corner`, { clientX: 420, clientY: 50 }, { x: 0, y: 0, button: 0 }],
    [`its middle, by another button`, { clientX: 740, clientY: 250, button: 2 }, { x: 640, y: 400, button: 2 }],
    [`the letterbox, held to the nearest edge`, { clientX: 1379, clientY: 449 }, { x: 1280, y: 798, button: 0 }],
    // The daemon replays clickCount n as n presses, so a double click's running count must not travel.
    [`the second press of a double click`, { clientX: 420, clientY: 50, detail: 2 }, { x: 0, y: 0, button: 0 }],
])(`aims a press at %s`, (_name, event, at) => {
    expect(pointerMessage(`down`, new MouseEvent(`pointerdown`, event), picture(100, 50, 1280, 400), 1280, 800)).toEqual({
        type: `mouse`,
        action: `down`,
        ...at,
    });
});

// A canvas still hidden measures 0x0; answering the origin would click the desktop's top-left corner.
it(`sends nothing for a picture with no box`, () => {
    expect(pointerMessage(`down`, new MouseEvent(`pointerdown`), picture(0, 0, 0, 0), 1280, 800)).toBeUndefined();
});

// The daemon drops what is left of a notch (53px), so a trackpad's small deltas each scrolled nothing at all.
it(`adds a wheel's small deltas up to whole notches, keeping the rest`, () => {
    const gauge = wheelGauge();
    const turn = (init: WheelEventInit) => gauge(new WheelEvent(`wheel`, init));
    expect([20, 20, 20, 45, 1].map((deltaY) => turn({ deltaY })?.deltaY)).toEqual([undefined, undefined, 53, undefined, 53]);
    expect(turn({ deltaX: -106 })).toEqual({ deltaX: -106, deltaY: 0 });
    // Firefox counts in lines, three to a notch.
    expect(turn({ deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE })).toEqual({ deltaX: 0, deltaY: 53 });
});

const ctrl = { ctrlKey: true };
const cmd = { metaKey: true };
const alt = { altKey: true };
const shift = { shiftKey: true };
it.each<[string, KeyboardEventInit, boolean, ReturnType<typeof keyMessage>]>([
    // A character is typed, whatever made it: Windows reports AltGr as Ctrl+Alt, a Mac's Option types letters.
    [`K`, shift, false, { type: `text`, text: `K` }],
    [`@`, { ...ctrl, ...alt, modifierAltGraph: true }, false, { type: `text`, text: `@` }],
    [`ą`, alt, true, { type: `text`, text: `ą` }],
    // Everything else is pressed; Cmd is the Linux desktop's Ctrl.
    [` `, {}, false, { type: `key`, key: ` ` }],
    [`ArrowLeft`, shift, false, { type: `key`, key: `ArrowLeft`, shift: true }],
    [`c`, ctrl, false, { type: `key`, key: `c`, ctrl: true }],
    [`t`, cmd, false, { type: `key`, key: `t`, ctrl: true }],
    [`Z`, { ...ctrl, ...shift }, false, { type: `key`, key: `z`, ctrl: true, shift: true }],
    [`f`, alt, false, { type: `key`, key: `f`, alt: true }],
    // Paste is the host's, whose event carries the owner's own clipboard; so is half a character.
    [`v`, ctrl, false, undefined],
    [`V`, { ...cmd, ...shift }, false, undefined],
    [`Shift`, shift, false, undefined],
    [`Dead`, {}, false, undefined],
    [`a`, { isComposing: true }, false, undefined],
    // A Mac's caret keys, which Linux spells with Ctrl and Home/End.
    [`ArrowRight`, { ...cmd, ...shift }, true, { type: `key`, key: `End`, shift: true }],
    [`ArrowUp`, cmd, true, { type: `key`, key: `Home`, ctrl: true }],
    [`Backspace`, alt, true, { type: `key`, key: `Backspace`, ctrl: true }],
    [`ArrowLeft`, alt, false, { type: `key`, key: `ArrowLeft`, alt: true }],
])(`sends %p with %p (Mac: %p) as %p`, (key, held, isMac, message) => {
    expect(keyMessage(new KeyboardEvent(`keydown`, { key, ...held }), isMac)).toEqual(message);
});

// What a finger and a phone's keyboard make is the live picture's vocabulary; this daemon's socket has a smaller one.
it.each<[string, readonly InputMessage[], object[]]>([
    [
        `a tap, without its click count`,
        [
            { type: `mouse`, action: `down`, x: 5, y: 6, button: 0, clickCount: 2 },
            { type: `mouse`, action: `up`, x: 5, y: 6, button: 0, clickCount: 2 },
        ],
        [
            { type: `mouse`, action: `down`, x: 5, y: 6, button: 0 },
            { type: `mouse`, action: `up`, x: 5, y: 6, button: 0 },
        ],
    ],
    [
        `a swipe, once it is a whole notch`,
        [
            { type: `scroll`, x: 5, y: 6, dx: 0, dy: 40 },
            { type: `scroll`, x: 5, y: 6, dx: 0, dy: 40 },
        ],
        [{ type: `mouse`, action: `wheel`, x: 5, y: 6, deltaX: 0, deltaY: 53 }],
    ],
    [`a word the keyboard finished`, [{ type: `text`, text: `zażółć` }], [{ type: `text`, text: `zażółć` }]],
    [
        `an armed Ctrl on a letter as the chord`,
        [{ type: `key`, key: `c`, code: `KeyC`, action: `press`, ctrl: true }],
        [{ type: `key`, key: `c`, ctrl: true }],
    ],
    [`an arrow from the key row`, [{ type: `key`, key: `ArrowUp`, code: `ArrowUp`, action: `press` }], [{ type: `key`, key: `ArrowUp` }]],
    // It has no such message; every held button is released by its own.
    [`nothing for "let go of everything"`, [{ type: `releaseAll` }], []],
])(`sends the desktop %s`, (_name, made, wire) => {
    const sent: object[] = [];
    const port = desktopPort((message) => sent.push(message));
    for (const message of made) {
        port.send(message);
    }
    expect(sent).toEqual(wire);
});
