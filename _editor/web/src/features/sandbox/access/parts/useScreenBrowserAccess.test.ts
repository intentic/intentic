import "@intentic/testing/dom";
import type { ScreenBrowserAccess } from "@intentic/sandbox-contract/schemas/screen-browser";
import { ref } from "vue";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

const github = { site: `github.com`, addedAt: `2026-12-01T10:00:00.000Z` };
const current: ScreenBrowserAccess = { paused: true, sites: [github] };

const setScreenBrowserAccess = jest.fn(async (_access: { paused: boolean; sites: string[] }) => current);
jest.doMock(`../../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ system: { setScreenBrowserAccess } }) }));
jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({ useSandboxQuery: () => ({ query: { data: ref(current) }, error: ref(), loaded: ref(true) }) }));

const { hasScreenBrowser, siteToAdd, useScreenBrowserAccess } = await import("./useScreenBrowserAccess");

it(`is about a browser this sandbox opened, or one a choice stands about, or one an older daemon cannot speak for`, () => {
    expect(hasScreenBrowser(undefined)).toBe(false);
    expect(hasScreenBrowser({ opened: false, paused: false, sites: [] })).toBe(false);
    expect(hasScreenBrowser({ opened: true, paused: false, sites: [] })).toBe(true);
    // A choice outlives the browser's profile, and is still taken back here.
    expect(hasScreenBrowser({ opened: false, paused: false, sites: [github] })).toBe(true);
    expect(hasScreenBrowser({ opened: false, paused: true, sites: [] })).toBe(true);
    expect(hasScreenBrowser({ paused: false, sites: [] })).toBe(true);
});

it(`sends the whole list a press leaves, so no other site or the pause is lost with it`, async () => {
    const { change } = useScreenBrowserAccess(true);
    await change({ kind: `add`, site: `docs.rs` }, `failed`);
    await change({ kind: `remove`, site: `github.com` }, `failed`);
    await change({ kind: `pause`, paused: false }, `failed`);
    expect(setScreenBrowserAccess.mock.calls.map(([sent]) => sent)).toEqual([
        { paused: true, sites: [`docs.rs`, `github.com`] },
        { paused: true, sites: [] },
        { paused: false, sites: [`github.com`] },
    ]);
});

it(`reads a typed address as its host, and refuses one already there or no site at all`, () => {
    expect(siteToAdd(current, `https://DOCS.rs/serde`)).toEqual({ site: `docs.rs` });
    expect(siteToAdd(current, `www.github.com`)).toEqual({ kind: `already`, site: `github.com` });
    expect(siteToAdd(current, `com`)).toEqual({ kind: `notASite`, value: `com` });
    expect(siteToAdd(current, `chrome://settings`)).toEqual({ kind: `notASite`, value: `chrome://settings` });
});
