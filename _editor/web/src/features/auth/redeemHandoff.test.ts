// How a hand-off reached the app is counted with whether it signed the webview in, so a link the browser never launched
// shows (`via: platform`) instead of a reader left on "waiting" with nothing on either side to say why.
import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";

const track = jest.fn();
jest.doMock(`../../app/analytics`, () => ({ track }));
const refresh = jest.fn(async () => ({ email: `ana@corp.example` }));
jest.doMock(`../../client/auth/useAuth`, () => ({ useAuth: () => ({ refresh }) }));
jest.doMock(`../../client/auth/useGoogleIdentity`, () => ({ useGoogleIdentity: () => ({ adoptIdToken: () => true }) }));
const redeem = jest.fn<() => Promise<{ ott: string; idToken?: string }>>();
jest.doMock(`../../lib/useApi`, () => ({ apiClient: { desktop: { redeem: () => redeem() } } }));

const { desktopAuthLinkParts, readDesktopHandoff, redeemDesktopHandoff } = await import("./redeemHandoff");

beforeEach(() => {
    track.mockClear();
    redeem.mockReset();
    stubGlobal(`fetch`, jest.fn(async () => new Response(`{}`, { status: 200 })));
});
afterEach(() => unstubAllGlobals());

test(`reads the nonce and the challenge that tie /desktop-auth to its app, and nothing from a link missing either`, () => {
    expect(desktopAuthLinkParts({ state: `nonce`, challenge: `chal`, phone: `1` })).toEqual({ state: `nonce`, challenge: `chal` });
    expect(desktopAuthLinkParts({ state: `nonce` })).toBeUndefined();
    expect(desktopAuthLinkParts({ state: ``, challenge: `chal` })).toBeUndefined();
    expect(desktopAuthLinkParts({ state: [`a`, `b`], challenge: `chal` })).toBeUndefined();
});

test(`reads how the hand-off came: the link unless the app found it on the platform or the reader's phone finished it`, () => {
    expect(readDesktopHandoff({ handoff: `h`, verifier: `v` })?.via).toBe(`link`);
    expect(readDesktopHandoff({ handoff: `h`, verifier: `v`, via: `platform` })?.via).toBe(`platform`);
    expect(readDesktopHandoff({ handoff: `h`, verifier: `v`, via: `phone` })?.via).toBe(`phone`);
    expect(readDesktopHandoff({ handoff: `h`, verifier: `v`, via: `elsewhere` })?.via).toBe(`link`);
});

test(`counts a hand-off the app found on the platform, signed in`, async () => {
    redeem.mockResolvedValue({ ott: `ott-1` });
    const taken = readDesktopHandoff({ handoff: `h`, verifier: `v`, via: `platform` });

    await expect(redeemDesktopHandoff(taken)).resolves.toBeUndefined();

    expect(track).toHaveBeenCalledWith(`desktop_signin_arrived`, { via: `platform`, ok: true });
});

test(`counts a refused one as not signed in`, async () => {
    redeem.mockRejectedValue(new Error(`spent`));

    expect(await redeemDesktopHandoff(readDesktopHandoff({ handoff: `h`, verifier: `v` }))).toEqual(expect.any(Object));

    expect(track).toHaveBeenCalledWith(`desktop_signin_arrived`, { via: `link`, ok: false });
});
