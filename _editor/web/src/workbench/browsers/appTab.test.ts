// An app opened as a tab of Intentic Browser's own strip: only under it, at an address the tab's page reads back.
import "@intentic/testing/dom";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { openAppOnStrip, openOnStrip, readAppWindow } from "./appTab";

const standing = (inBrowser: boolean): void => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `i1`, update: null, inBrowser };
};
let went: string[] = [];
beforeEach(() => {
    went = [];
    activeSandboxId.value = `box1`;
    jest.spyOn(window, `open`).mockImplementation((url) => {
        went.push(String(url));
        return null;
    });
});
afterEach(() => {
    delete window.__INTENTIC_DESKTOP__;
    activeSandboxId.value = undefined;
    jest.restoreAllMocks();
});
const readBack = (at: string | undefined) => readAppWindow(Object.fromEntries(new URL(at ?? ``, `https://app.example`).searchParams));

it(`says which app the tab is to open, so it opens it again when the browser comes back`, () => {
    standing(true);
    const blender = { app: `debian:blender`, name: `Blender`, where: `desktop` } as const;
    expect(openAppOnStrip(blender)).toBe(true);
    expect(new URL(went[0] ?? ``, `https://app.example`).pathname).toBe(`/s/box1/floating/app`);
    expect(readBack(went[0])).toEqual(blender);
});

it(`takes an app's window and a desktop there, a runner's as its own, and nothing else of the Browsers view`, () => {
    standing(true);
    expect([
        openOnStrip({ kind: `app`, id: `0x1a00007`, runner: `lab` }),
        openOnStrip({ kind: `desktop` }),
        openOnStrip({ kind: `preview`, id: `app:shop` }),
        openOnStrip({ kind: `web`, session: undefined }),
    ]).toEqual([true, true, false, false]);
    expect(went.map(readBack)).toEqual([{ window: `0x1a00007`, runner: `lab` }, {}]);
});

it(`leaves them in the sandbox where no such strip is over it`, () => {
    standing(false);
    expect(openOnStrip({ kind: `desktop` })).toBe(false);
    delete window.__INTENTIC_DESKTOP__;
    expect(openAppOnStrip({ app: `debian:blender` })).toBe(false);
    expect(went).toEqual([]);
});

it(`shows the desktop where an address says nothing it knows`, () => {
    expect(readAppWindow({ app: `../../etc`, where: `moon` })).toEqual({});
});
