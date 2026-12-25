import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { type IntenticNative, readEmbed } from "./nativeApp";

// Whether this page is the Android app's, and how it speaks to the app. The flag is read once per page, so each case
// below that reads it evaluates the module afresh; `readEmbed` is the rule itself, over a storage the case hands in.

const MODULE = import.meta.resolve(`./nativeApp`);
const load = () => freshImport<typeof import("./nativeApp")>(MODULE, import.meta.url);

/** What this tab's session storage holds, as a record. */
const tabHolds = () =>
    Object.fromEntries(
        Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index) ?? ``).map((key) => [key, sessionStorage.getItem(key)]),
    );

/** The app's object as `addJavascriptInterface` presents it: one method per message, each call recorded. */
const methodsApp = (look?: string) => {
    const calls: unknown[][] = [];
    const native: IntenticNative = {
        open: (path) => void calls.push([`open`, path]),
        signOut: () => void calls.push([`signOut`]),
        setLook: (named) => void calls.push([`setLook`, named]),
        routed: (path, title, canGoBack) => void calls.push([`routed`, path, title, canGoBack]),
    };
    if (look !== undefined) {
        native.look = () => look;
    }
    return { native, calls };
};

beforeEach(() => {
    sessionStorage.clear();
    delete window.intenticNative;
});

// Google Play takes payment for a digital service only through its own billing, which the app does not have.
it(`sells plans in a browser and never in the app`, async () => {
    expect((await load()).sellsPlans()).toBe(true);
    sessionStorage.setItem(`intentic.embed`, `native`);
    expect((await load()).sellsPlans()).toBe(false);
});

describe(`whether this page is the app's`, () => {
    it(`is turned on by the address and kept for the tab, with the look it names`, () => {
        expect(readEmbed(`?embed=native&look=silver`)).toBe(true);
        expect(tabHolds()).toEqual({ "intentic.embed": `native`, "intentic.embed.look": `silver` });
    });

    // Dark has been Sanctum since 2026-12-03; an app build or a tab from before spells it `sanctum`.
    it(`reads the old spelling of Dark as Dark`, () => {
        expect(readEmbed(`?embed=native&look=sanctum`)).toBe(true);
        expect(tabHolds()).toEqual({ "intentic.embed": `native`, "intentic.embed.look": `dark` });
    });

    // An in-app navigation drops the query, and a reload loads the address the page was left on: the tab remembers.
    it(`stays on for an address that no longer says, in the same tab`, () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        expect(readEmbed(`?dir=src`)).toBe(true);
        expect(readEmbed(``)).toBe(true);
    });

    it(`is off in a tab that was never told, which is every browser`, () => {
        expect(readEmbed(``)).toBe(false);
        expect(readEmbed(`?look=dark`)).toBe(false);
        expect(tabHolds()).toEqual({});
    });

    it(`is turned off by any other embed, and the tab forgets it and its look`, () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        sessionStorage.setItem(`intentic.embed.look`, `dark`);
        expect(readEmbed(`?embed=off`)).toBe(false);
        expect(tabHolds()).toEqual({});
    });

    // An app build that pairs the phone itself says so beside the look; the tab keeps it with the rest.
    it(`keeps whether the app pairs this phone itself, and forgets it with the app`, () => {
        expect(readEmbed(`?embed=native&look=dark&phone=pair`)).toBe(true);
        expect(tabHolds()).toEqual({ "intentic.embed": `native`, "intentic.embed.look": `dark`, "intentic.embed.phone": `pair` });
        expect(readEmbed(`?dir=src`)).toBe(true);
        expect(tabHolds()[`intentic.embed.phone`]).toBe(`pair`);
        expect(readEmbed(`?embed=native&phone=no`)).toBe(true);
        expect(tabHolds()[`intentic.embed.phone`]).toBeUndefined();
        sessionStorage.setItem(`intentic.embed.phone`, `pair`);
        expect(readEmbed(`?embed=off&phone=pair`)).toBe(false);
        expect(tabHolds()).toEqual({});
    });

    it(`says the app pairs the phone only inside an app build that said so`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        expect((await load()).nativePairsPhone()).toBe(false);
        sessionStorage.setItem(`intentic.embed.phone`, `pair`);
        expect((await load()).nativePairsPhone()).toBe(true);
        sessionStorage.clear();
        expect((await load()).nativePairsPhone()).toBe(false);
    });

    // The same for an app build whose New agent sheet takes words from a page; one that never said so is asked nothing.
    it(`keeps whether the app takes words for a new agent, and forgets it with the app`, async () => {
        expect(readEmbed(`?embed=native&newagent=sheet`)).toBe(true);
        expect((await load()).nativeAsks()).toBe(true);
        expect(readEmbed(`?embed=native&newagent=no`)).toBe(true);
        expect((await load()).nativeAsks()).toBe(false);
        sessionStorage.setItem(`intentic.embed.ask`, `sheet`);
        expect(readEmbed(`?embed=off&newagent=sheet`)).toBe(false);
        expect(tabHolds()).toEqual({});
    });

    // And for one that answers a page's way back and draws a bar over it: the bar is said on every load the app starts, so
    // one that names none has none, while a reload keeps what the app last said.
    it(`keeps whether the app takes a way back and draws a bar, and forgets both with the app`, async () => {
        expect(readEmbed(`?embed=native&back=app&bar=1`)).toBe(true);
        expect((await load()).nativeTakesBack()).toBe(true);
        expect((await load()).nativeBarKept()).toBe(true);
        expect(readEmbed(`?dir=src`)).toBe(true);
        expect((await load()).nativeBarKept()).toBe(true);
        expect(readEmbed(`?embed=native&back=app`)).toBe(true);
        expect((await load()).nativeTakesBack()).toBe(true);
        expect((await load()).nativeBarKept()).toBe(false);
        expect(readEmbed(`?embed=off&back=app&bar=1`)).toBe(false);
        expect(tabHolds()).toEqual({});
    });

    it(`keeps whether the app pastes for the page, as each load the app starts says it`, async () => {
        expect(readEmbed(`?embed=native&paste=app`)).toBe(true);
        expect((await load()).nativePastes()).toBe(true);
        expect(readEmbed(`?dir=src`)).toBe(true);
        expect((await load()).nativePastes()).toBe(true);
        expect(readEmbed(`?embed=native`)).toBe(true);
        expect((await load()).nativePastes()).toBe(false);
    });

    it(`keeps whether the app opens the share sheet for the page, as each load the app starts says it`, async () => {
        expect(readEmbed(`?embed=native&share=app`)).toBe(true);
        expect((await load()).nativeShares()).toBe(true);
        expect(readEmbed(`?dir=src`)).toBe(true);
        expect((await load()).nativeShares()).toBe(true);
        expect(readEmbed(`?embed=native`)).toBe(true);
        expect((await load()).nativeShares()).toBe(false);
    });

    it(`keeps what of the phone's the app changes for the page, as each load the app starts says it`, async () => {
        expect(readEmbed(`?embed=native&settings=notifications,language`)).toBe(true);
        const both = await load();
        expect([both.nativeSetsNotifications(), both.nativeSetsLanguage()]).toEqual([true, true]);
        expect(readEmbed(`?embed=native&settings=notifications`)).toBe(true);
        const one = await load();
        expect([one.nativeSetsNotifications(), one.nativeSetsLanguage()]).toEqual([true, false]);
        expect(readEmbed(`?embed=native`)).toBe(true);
        expect((await load()).nativeSetsNotifications()).toBe(false);
    });

    it(`names a download for the app to save, and leaves a browser's address alone`, async () => {
        const url = `https://box.example/workspace/media?path=a&download=1`;
        expect((await load()).downloadAddress(url, `über report.md`)).toBe(url);
        sessionStorage.setItem(`intentic.embed`, `native`);
        expect((await load()).downloadAddress(url, `über report.md`)).toBe(`${url}#save=%C3%BCber%20report.md`);
    });

    it(`keeps no look it does not know`, () => {
        sessionStorage.setItem(`intentic.embed.look`, `dark`);
        expect(readEmbed(`?embed=native&look=sepia`)).toBe(true);
        expect(tabHolds()).toEqual({ "intentic.embed": `native`, "intentic.embed.look": `dark` });
    });

    it(`is read once per page, from the tab the page was opened in`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        const { embedded } = await load();
        expect(embedded()).toBe(true);
        sessionStorage.clear();
        expect(embedded()).toBe(true);
    });
});

describe(`the look the app wears`, () => {
    it(`is what the app's object says now, over what the tab kept`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        sessionStorage.setItem(`intentic.embed.look`, `light`);
        window.intenticNative = methodsApp(`silver`).native;
        const { nativeLook } = await load();
        expect(nativeLook()).toBe(`silver`);
    });

    it(`is the one the tab kept when the app's object has none, or says a word it does not know`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        sessionStorage.setItem(`intentic.embed.look`, `dark`);
        window.intenticNative = methodsApp(`blue`).native;
        const { nativeLook } = await load();
        expect(nativeLook()).toBe(`dark`);
    });

    it(`is none outside the app, whatever the tab or an object says`, async () => {
        sessionStorage.setItem(`intentic.embed.look`, `dark`);
        window.intenticNative = methodsApp(`dark`).native;
        const { nativeLook } = await load();
        expect(nativeLook()).toBeUndefined();
    });
});

describe(`telling the app`, () => {
    it(`calls the app's own method where it injected one`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        const app = methodsApp();
        window.intenticNative = app.native;
        const { tellNative } = await load();

        expect(tellNative({ kind: `open`, path: `/agents/cnv_1` })).toBe(true);
        expect(tellNative({ kind: `signOut` })).toBe(true);
        expect(tellNative({ kind: `setLook`, look: `dark` })).toBe(true);
        expect(tellNative({ kind: `routed`, path: `/settings`, title: `Settings`, canGoBack: false })).toBe(true);
        expect(app.calls).toEqual([[`open`, `/agents/cnv_1`], [`signOut`], [`setLook`, `dark`], [`routed`, `/settings`, `Settings`, false]]);
    });

    // An addJavascriptInterface method refuses a call that is not made on its own object.
    it(`calls each method on the app's object, never detached from it`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        const opened: string[] = [];
        const native: IntenticNative = {
            open(this: IntenticNative, path: string): void {
                expect(this).toBe(native);
                opened.push(path);
            },
        };
        window.intenticNative = native;
        const { tellNative } = await load();
        tellNative({ kind: `open`, path: `/menu` });
        expect(opened).toEqual([`/menu`]);
    });

    // The object WebViewCompat.addWebMessageListener injects: one postMessage, the message as JSON.
    it(`posts the message as JSON to an app that listens for messages`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        const posted: string[] = [];
        window.intenticNative = { postMessage: (message) => void posted.push(message) };
        const { tellNative } = await load();

        expect(tellNative({ kind: `open`, path: `/login?returnTo=%2Fsettings` })).toBe(true);
        expect(tellNative({ kind: `signOut` })).toBe(true);
        expect(posted).toEqual([`{"kind":"open","path":"/login?returnTo=%2Fsettings"}`, `{"kind":"signOut"}`]);
    });

    it(`says it could not where the app hears that message neither way, or threw`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        window.intenticNative = {
            open: () => {
                throw new Error(`not on this build`);
            },
        };
        const { tellNative } = await load();
        expect(tellNative({ kind: `signOut` })).toBe(false);
        expect(tellNative({ kind: `open`, path: `/menu` })).toBe(false);
    });

    it(`tells nobody outside the app, even where a page set an object of that name`, async () => {
        const app = methodsApp();
        window.intenticNative = app.native;
        const { tellNative } = await load();
        expect(tellNative({ kind: `signOut` })).toBe(false);
        expect(app.calls).toEqual([]);
    });
});
