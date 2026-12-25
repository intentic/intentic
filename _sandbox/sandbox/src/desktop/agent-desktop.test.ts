import { activeWindow, assertAgentMayDrive, clientIds, DesktopHeldError, ownerHoldOpen, ownerHolds, windowPlace } from "./agent-desktop.js";

/* What is on the sandbox desktop, read off `xprop -root -spy _NET_CLIENT_LIST _NET_ACTIVE_WINDOW` as it prints: the
   lines below are the ones it printed on a live display as windows opened, took the focus and closed. */

// The spy spells an id without wmctrl's zero padding; as numbers the two spellings are one window.
test.each<[string, readonly number[] | undefined, number | undefined]>([
    [`_NET_CLIENT_LIST(WINDOW): window id # 0x600020, 0x800020`, [0x600020, 0x800020], undefined],
    [`_NET_CLIENT_LIST(WINDOW): window id # `, [], undefined],
    [`_NET_ACTIVE_WINDOW(WINDOW): window id # 0x800020`, undefined, 0x800020],
    [`_NET_ACTIVE_WINDOW(WINDOW): window id # 0x0`, undefined, 0],
    // No window manager has set them yet: not an empty desktop, an unknown one.
    [`_NET_CLIENT_LIST:  not found.`, undefined, undefined],
    [`_NET_ACTIVE_WINDOW:  not found.`, undefined, undefined],
    [`Warning: Missing charsets in String to FontSet conversion`, undefined, undefined],
])(`%j names the windows and the one with the keyboard`, (line, windows, active) => {
    expect(clientIds(line)).toEqual(windows);
    expect(activeWindow(line)).toBe(active);
});

// `xwininfo -id 0x400020` on a live display, an xmessage that openbox framed: the inside sits 1 px right of and 18 px
// below the frame it was asked for at 50,60.
const XWININFO = `
xwininfo: Window id: 0x400020 "xmessage"

  Absolute upper-left X:  51
  Absolute upper-left Y:  78
  Relative upper-left X:  1
  Relative upper-left Y:  18
  Width: 300
  Height: 100
  Depth: 24
  Visual: 0x21
  Border width: 0
  Map State: IsViewable
  Corners:  +51+78  -929+78  -929-622  +51-622
  -geometry 300x100+50+60
`;

test(`a window's place is its inside on the screen, off it too, and nothing for output that does not say`, () => {
    expect(windowPlace(XWININFO)).toEqual({ x: 51, y: 78, width: 300, height: 100 });
    expect(windowPlace(XWININFO.replace(`Absolute upper-left X:  51`, `Absolute upper-left X:  -12`))?.x).toBe(-12);
    expect(windowPlace(XWININFO.replace(/\s*Height: 100/, ``))).toBeUndefined();
});

test(`a view that took the desktop holds the agent out until it lets go`, () => {
    const release = ownerHoldOpen();
    try {
        expect(() => assertAgentMayDrive()).toThrow(DesktopHeldError);
    } finally {
        release();
    }
    expect(ownerHolds()).toBe(false);
    // Released twice is released once: another view's hold is never let go by it.
    const other = ownerHoldOpen();
    release();
    expect(ownerHolds()).toBe(true);
    other();
    expect(ownerHolds()).toBe(false);
});
