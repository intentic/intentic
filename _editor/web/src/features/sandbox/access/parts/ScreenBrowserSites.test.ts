// Access ▸ Allowed's "Sandbox browser on your screen": the owner's list of sites agents may use in the browser this sandbox shows
// on their screen. Nothing until a site is added; a typed site read as a host, and refused here when it names none; each
// site taken off with one press; one switch that pauses all of them and keeps the list; a refused write said under it;
// and nothing at all while this sandbox never opened such a browser.
import "@intentic/testing/dom";
import type { ScreenBrowserAccess, ScreenBrowserAccessWrite } from "@intentic/sandbox-contract/schemas/screen-browser";
import { IconStub } from "@intentic/ui/testing";
import { VueQueryPlugin } from "@tanstack/vue-query";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import * as actualSandboxRpc from "../../../../client/sandbox/sandboxRpc";
import { rpcKey } from "../../../../lib/queryKeys";
import { queryClient } from "../../../../lib/queryPersistence";
import { fakeSandboxRpc } from "../../../../testing/sandboxRpcFake";

const written: ScreenBrowserAccessWrite[] = [];
let refusal: Error | undefined;
const ADDED = `2026-12-01T10:00:00.000Z`;
const KEY = rpcKey(`system.screenBrowserAccess`);
const stored = (): ScreenBrowserAccess | undefined => queryClient.getQueryData<ScreenBrowserAccess>(KEY);
// The list as the editor's cache already holds it: no daemon answers the read here.
const answer = (access: ScreenBrowserAccess): void => {
    queryClient.setQueryData(KEY, access);
};

// The sandbox on screen, its daemon answering the write as the route does: each write stored whole, a site kept with when
// it was first allowed.
const fakeRpc = fakeSandboxRpc({
    system: {
        setScreenBrowserAccess: async (write) => {
            written.push(write);
            if (refusal !== undefined) {
                throw refusal;
            }
            const kept = new Map((stored()?.sites ?? []).map((entry) => [entry.site, entry.addedAt]));
            return { paused: write.paused, sites: write.sites.map((site) => ({ site, addedAt: kept.get(site) ?? new Date().toISOString() })) };
        },
    },
});
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): the card writes through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock("../../../../client/sandbox/sandboxRpc", () => ({ ...realSandboxRpc, sandboxRpc: fakeRpc }));
const { default: ScreenBrowserSites } = await import("./ScreenBrowserSites.vue");
const { hasScreenBrowser, siteToAdd, writeOf } = await import("./useScreenBrowserAccess");

let app: App | undefined;
const settle = async (): Promise<void> => {
    for (let tick = 0; tick < 3; tick += 1) {
        await nextTick();
    }
    await new Promise((resolve) => setTimeout(resolve));
    await nextTick();
};
const mount = async (): Promise<void> => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ScreenBrowserSites) });
    app.use(VueQueryPlugin, { queryClient });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(el);
    await settle();
};

const shown = (): string => document.body.textContent ?? ``;
const button = (label: string): HTMLButtonElement | undefined =>
    [...document.body.querySelectorAll<HTMLButtonElement>(`button`)].find((each) => each.textContent?.trim() === label || each.getAttribute(`aria-label`) === label);
const sitesShown = (): string[] => [...document.body.querySelectorAll(`[data-screen-browser-site]`)].map((row) => row.getAttribute(`data-screen-browser-site`) ?? ``);
const type = async (value: string): Promise<void> => {
    const field = document.body.querySelector<HTMLInputElement>(`[data-screen-browser-field]`);
    if (field === null) {
        throw new Error(`no field open`);
    }
    field.value = value;
    field.dispatchEvent(new Event(`input`));
    await settle();
    field.form?.dispatchEvent(new Event(`submit`, { cancelable: true }));
    await settle();
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    queryClient.clear();
    written.length = 0;
    refusal = undefined;
});

it(`allows nothing until the owner adds a site, and says so`, async () => {
    answer({ paused: false, sites: [] });
    await mount();
    expect(shown()).toContain(`Sandbox browser on your screen`);
    expect(shown()).toContain(`Agents can't use this browser until you add a site.`);
    // Nothing to hold back, so no pause.
    expect(document.body.querySelector(`[data-screen-browser-pause]`)).toBeNull();
    expect(button(`Add site`)?.disabled).toBe(false);
});

it(`adds a typed site as its host, newest first, and refuses one that names no host before sending anything`, async () => {
    answer({ paused: false, sites: [{ site: `docs.rs`, addedAt: ADDED }] });
    await mount();
    button(`Add site`)?.click();
    await settle();

    await type(`com`);
    expect(shown()).toContain(`com is not a site. Type a host name, like github.com.`);
    await type(`https://DOCS.rs/serde`);
    expect(shown()).toContain(`docs.rs is already allowed.`);
    expect(written).toEqual([]);

    await type(`https://www.GitHub.com/owner/repo`);
    expect(written).toEqual([{ paused: false, sites: [`github.com`, `docs.rs`] }]);
    expect(sitesShown()).toEqual([`github.com`, `docs.rs`]);
    // The field closes once the site is stored.
    expect(document.body.querySelector(`[data-screen-browser-field]`)).toBeNull();
});

it(`takes one site off with its own press, keeping the rest and when each was allowed`, async () => {
    answer({ paused: false, sites: [{ site: `github.com`, addedAt: ADDED }, { site: `docs.rs`, addedAt: ADDED }] });
    await mount();
    button(`Remove github.com`)?.click();
    await settle();
    expect(written).toEqual([{ paused: false, sites: [`docs.rs`] }]);
    expect(sitesShown()).toEqual([`docs.rs`]);
    expect(stored()?.sites[0]?.addedAt).toBe(ADDED);
});

it(`pauses every site at once and keeps the list; a refused write is said under it`, async () => {
    answer({ paused: false, sites: [{ site: `github.com`, addedAt: ADDED }] });
    await mount();
    const toggle = document.body.querySelector<HTMLInputElement>(`[data-screen-browser-pause] input`);
    toggle?.click();
    await settle();
    expect(written).toEqual([{ paused: true, sites: [`github.com`] }]);
    expect(shown()).toContain(`Paused: no agent can use this browser`);
    expect(sitesShown()).toEqual([`github.com`]);

    refusal = new Error(`owner only`);
    button(`Remove github.com`)?.click();
    await settle();
    expect(shown()).toContain(`This browser's sites could not be saved.`);
    expect(sitesShown()).toEqual([`github.com`]);
});

it(`is about a browser this sandbox opened, or one a choice stands about, or one an older daemon cannot speak for`, () => {
    expect(hasScreenBrowser(undefined)).toBe(false);
    expect(hasScreenBrowser({ opened: false, paused: false, sites: [] })).toBe(false);
    expect(hasScreenBrowser({ opened: true, paused: false, sites: [] })).toBe(true);
    // A choice outlives the browser's profile, and is still taken back here.
    expect(hasScreenBrowser({ opened: false, paused: false, sites: [{ site: `github.com`, addedAt: ADDED }] })).toBe(true);
    expect(hasScreenBrowser({ opened: false, paused: true, sites: [] })).toBe(true);
    expect(hasScreenBrowser({ paused: false, sites: [] })).toBe(true);
});

it(`reads a write as the whole list the press leaves`, () => {
    const current: ScreenBrowserAccess = { paused: true, sites: [{ site: `github.com`, addedAt: ADDED }] };
    expect(writeOf(current, { kind: `add`, site: `docs.rs` })).toEqual({ paused: true, sites: [`docs.rs`, `github.com`] });
    expect(writeOf(current, { kind: `remove`, site: `github.com` })).toEqual({ paused: true, sites: [] });
    expect(writeOf(current, { kind: `pause`, paused: false })).toEqual({ paused: false, sites: [`github.com`] });
    expect(siteToAdd(current, `mail.google.com`)).toEqual({ site: `mail.google.com` });
    expect(siteToAdd(current, `www.github.com`)).toEqual({ kind: `already`, site: `github.com` });
    expect(siteToAdd(current, `chrome://settings`)).toEqual({ kind: `notASite`, value: `chrome://settings` });
});
