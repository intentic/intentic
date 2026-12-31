import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { type IntenticNative, type NativeLook, readEmbed } from "./nativeApp";

// Whether this page is the Android app's, and how it speaks to the app. The flag is read once per page, so each case
// below that reads it evaluates the module afresh; `readEmbed` is the rule itself, over a storage the case hands in.

const MODULE = import.meta.resolve(`./nativeApp`);
const load = () => freshImport<typeof import("./nativeApp")>(MODULE, import.meta.url);

/** What this tab's session storage holds, as a record. */
const tabHolds = () =>
    Object.fromEntries(
        Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index) ?? ``).map((key) => [key, sessionStorage.getItem(key)]),
    );

beforeEach(() => {
    sessionStorage.clear();
    delete window.intenticNative;
});

// Whether the page's own address, or what the tab remembers of an earlier one, makes it the app's.
describe(`whether this page is the app's`, () => {
    const NATIVE = { "intentic.embed": `native` };
    it.each<[string, Record<string, string>, boolean, Record<string, string>]>([
        // On by the address and kept for the tab, with the look it names. Dark was spelled `sanctum` before 2026-12-03.
        [`?embed=native&look=silver`, {}, true, { ...NATIVE, "intentic.embed.look": `silver` }],
        [`?embed=native&look=sanctum`, {}, true, { ...NATIVE, "intentic.embed.look": `dark` }],
        [`?embed=native&look=sepia`, { "intentic.embed.look": `dark` }, true, { ...NATIVE, "intentic.embed.look": `dark` }],
        // An in-app navigation drops the query, and a reload loads the address the page was left on: the tab remembers.
        [`?dir=src`, { ...NATIVE, "intentic.embed.bar": `1` }, true, { ...NATIVE, "intentic.embed.bar": `1` }],
        // Every browser: a tab that was never told.
        [`?look=dark`, {}, false, {}],
        // Any other embed turns it off, and the tab forgets it with all it kept.
        [`?embed=off&phone=pair&back=app&bar=1`, { ...NATIVE, "intentic.embed.look": `dark`, "intentic.embed.ask": `sheet` }, false, {}],
    ])(`%s in a tab holding %j`, (search, held, on, kept) => {
        for (const [key, value] of Object.entries(held)) {
            sessionStorage.setItem(key, value);
        }
        expect(readEmbed(search)).toBe(on);
        expect(tabHolds()).toEqual(kept);
    });

    // What the app's build can do for a page, said beside the embed: a page offers none of it to an app that never said
    // so, nor in a browser, whatever the tab holds.
    it.each([
        [`nativePairsPhone`, `phone=pair`],
        [`nativeAsks`, `newagent=sheet`],
        [`nativeTakesBack`, `back=app`],
        [`nativeBarKept`, `bar=1`],
        [`nativePastes`, `paste=app`],
        [`nativeShares`, `share=app`],
        [`nativeSetsNotifications`, `settings=notifications,language`],
        [`nativeSetsLanguage`, `settings=notifications,language`],
        [`nativeKeepsCalls`, `calls=app`],
        [`nativeDrawsCards`, `board=cards`],
        [`nativeSaysShell`, `shell=app`],
    ] as const)(`%s only where the app said %s, a reload included`, async (can, said) => {
        expect((await load())[can]()).toBe(false);
        readEmbed(`?embed=native`);
        expect((await load())[can]()).toBe(false);
        readEmbed(`?embed=native&${said}`);
        readEmbed(`?dir=src`);
        expect((await load())[can]()).toBe(true);
        sessionStorage.removeItem(`intentic.embed`);
        expect((await load())[can]()).toBe(false);
    });

    // Each load the app starts says these anew, so one that names none has none.
    it(`forgets a bar and a paste the app's next load does not say`, async () => {
        readEmbed(`?embed=native&bar=1&paste=app`);
        readEmbed(`?embed=native`);
        const { nativeBarKept, nativePastes } = await load();
        expect([nativeBarKept(), nativePastes()]).toEqual([false, false]);
    });

    // Google Play takes payment for a digital service only through its own billing, which the app does not have.
    it(`sells plans, and leaves a download's address alone, in a browser alone`, async () => {
        const url = `https://box.example/workspace/media?path=a&download=1`;
        const browser = await load();
        expect([browser.sellsPlans(), browser.downloadAddress(url, `über report.md`)]).toEqual([true, url]);
        sessionStorage.setItem(`intentic.embed`, `native`);
        const app = await load();
        expect([app.sellsPlans(), app.downloadAddress(url, `über report.md`)]).toEqual([false, `${url}#save=%C3%BCber%20report.md`]);
    });
});

describe(`the look the app wears`, () => {
    it.each<[string, boolean, string, string, NativeLook | undefined]>([
        [`what the app's object says now, over what the tab kept`, true, `silver`, `light`, `silver`],
        [`the one the tab kept, over a word it does not know`, true, `blue`, `dark`, `dark`],
        [`none outside the app, whatever the tab or an object says`, false, `dark`, `dark`, undefined],
    ])(`is %s`, async (_rule, inside, said, kept, worn) => {
        if (inside) {
            sessionStorage.setItem(`intentic.embed`, `native`);
        }
        sessionStorage.setItem(`intentic.embed.look`, kept);
        window.intenticNative = { look: () => said };
        expect((await load()).nativeLook()).toBe(worn);
    });
});

describe(`telling the app`, () => {
    // An addJavascriptInterface method refuses a call that is not made on its own object.
    it(`calls the app's own method, on its object, where it injected one`, async () => {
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
        expect(tellNative({ kind: `open`, path: `/agents/cnv_1` })).toBe(true);
        expect(opened).toEqual([`/agents/cnv_1`]);
    });

    // The object WebViewCompat.addWebMessageListener injects: one postMessage, the message as JSON.
    it(`posts the message as JSON to an app that listens for messages`, async () => {
        sessionStorage.setItem(`intentic.embed`, `native`);
        const posted: string[] = [];
        window.intenticNative = { postMessage: (message) => void posted.push(message) };
        expect((await load()).tellNative({ kind: `open`, path: `/login?returnTo=%2Fsettings` })).toBe(true);
        expect(posted).toEqual([`{"kind":"open","path":"/login?returnTo=%2Fsettings"}`]);
    });

    it(`says it could not where the app hears that message neither way, or threw, and tells nobody outside the app`, async () => {
        const signOut = jest.fn();
        window.intenticNative = { signOut };
        expect((await load()).tellNative({ kind: `signOut` })).toBe(false);
        expect(signOut).not.toHaveBeenCalled();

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
});
