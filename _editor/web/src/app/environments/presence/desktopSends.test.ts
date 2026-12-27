import { parseWebextPairingCode } from "@intentic/sandbox-contract/protocol/doors/webext-links";
import { DESKTOP_APP, desktopPages } from "../../../testing/desktopPages";
import { answerDesktopSends } from "./desktopSends";

const page = desktopPages();
const UPLOAD = `0b1c2d3e-0000-4000-8000-000000000001`;
const PASS = { url: `https://box.example`, token: `iws_${`t`.repeat(43)}`, name: `Bright Harbor` };

// The app's window as far as this module needs one: what it says of itself, and where it dispatches its events.
const appWindow = (says: object) => Object.assign(new EventTarget(), { __INTENTIC_DESKTOP__: { ...DESKTOP_APP, ...says } });
const asks = (window: EventTarget, detail: unknown): boolean => window.dispatchEvent(new CustomEvent(`intentic-desktop-send`, { detail }));
const said = (link: string | undefined): Record<string, string> => Object.fromEntries(new URL(link ?? ``).searchParams);

test(`the app gets a pass for each it asks for, once however often it asks`, async () => {
    const window = appWindow({ sendPasses: true });
    const links = page(window);
    const asked: string[] = [];
    const stop = answerDesktopSends(async ({ sandbox }) => {
        asked.push(sandbox);
        return PASS;
    });
    expect(links()).toEqual([`intentic://send-pass?`]);
    asks(window, { sandbox: `a`, upload: UPLOAD });
    asks(window, { sandbox: `a`, upload: UPLOAD });
    asks(window, { sandbox: `a` });
    await Promise.resolve();
    expect(asked).toEqual([`a`]);
    const { for: upload, code } = said(links().at(-1));
    expect([upload, parseWebextPairingCode(code ?? ``)]).toEqual([UPLOAD, PASS]);
    stop();
    asks(window, { sandbox: `b`, upload: UPLOAD.replace(/1$/u, `2`) });
    expect(asked).toEqual([`a`]);
});

test(`and why there is none`, async () => {
    const window = appWindow({ sendPasses: true });
    const links = page(window);
    answerDesktopSends(async () => ({ status: 403, said: `Not yours.` }));
    asks(window, { sandbox: `a`, upload: UPLOAD });
    await Promise.resolve();
    expect(said(links().at(-1))).toEqual({ for: UPLOAD, status: `403`, said: `Not yours.` });
});

test(`an app from before it is told nothing, nor is one's face on this computer's own sandboxes`, () => {
    for (const window of [appWindow({}), Object.assign(appWindow({ sendPasses: true }), { __INTENTIC_SANDBOX_FACE__: true })]) {
        const links = page(window);
        answerDesktopSends(async () => PASS);
        expect(links()).toEqual([]);
    }
});
