import type { PasswordItem, PasswordStore, SourceStatus } from "../port.js";

// What the app says of the browsers here, as pure functions: a store's button and the first run's lead, whether
// Attention offers to bring a store in (and stops once hidden, until it lacks more), and the extension's state in each
// browser.

const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { messages, PASSWORDS_EXTENSION_ID } = await import("../../i18n.js");
await registerExtensionMessages(PASSWORDS_EXTENSION_ID, messages);
const { allHere, bringInLabel, browserLines, foundLine, hideOffers, lacking, storeName, storesToBringIn } = await import("./stores.js");

const BRAVE: PasswordStore = { kind: `chromium`, id: `Brave/Default`, browser: `Brave`, profile: `Ada`, default: true, logins: 89, missing: 89, exportPage: `brave://password-manager/settings`, exportSteps: `download-file` };
const BRAVE_WORK: PasswordStore = { ...BRAVE, id: `Brave/Profile 1`, profile: `Work`, default: false, logins: 12, missing: 12 };
const EDGE: PasswordStore = { kind: `chromium`, id: `Edge/Default`, browser: `Edge`, profile: `Ada`, default: true, logins: 4, missing: 4, exportPage: `edge://wallet/passwords`, exportSteps: `menu` };
const FIREFOX: PasswordStore = { kind: `firefox`, id: `/home/ada/.mozilla/firefox/x8k2.default-release`, browser: `Firefox`, profile: `default-release`, default: true, logins: 37 };

const item = (name: string, via: string): PasswordItem => ({
    name,
    title: name,
    kind: `password`,
    category: `site`,
    origins: [],
    fresh: false,
    unverified: false,
    createdAt: 0,
    updatedAt: 0,
    versions: 0,
    anyField: false,
    access: [],
    captured: { source: `browser`, via, at: 0 },
});

const browserSource = (over: Partial<SourceStatus>): SourceStatus => ({ source: `browser`, on: true, ready: true, available: true, ...over });

describe(`stores`, () => {
    it(`names a store by its browser, and its profile only where the browser has several`, () => {
        expect(storeName(BRAVE, [BRAVE, EDGE])).toBe(`Brave`);
        expect(storeName(BRAVE_WORK, [BRAVE, BRAVE_WORK])).toBe(`Brave (Work)`);
        expect(bringInLabel(BRAVE, [BRAVE, EDGE])).toBe(`Bring in 89 passwords from Brave`);
        expect(bringInLabel({ ...BRAVE, missing: 7 }, [BRAVE])).toBe(`Bring in 7 new passwords from Brave`);
        expect(bringInLabel({ ...BRAVE, logins: 1, missing: undefined }, [BRAVE])).toBe(`Bring in 1 password from Brave`);
        expect(bringInLabel({ ...BRAVE, logins: undefined, missing: undefined }, [BRAVE])).toBe(`Bring in passwords from Brave`);
        expect(allHere({ ...BRAVE, missing: 0 })).toBe(true);
        expect(allHere(BRAVE)).toBe(false);
    });

    it(`leads the first run with what was found, across browsers`, () => {
        expect(foundLine([])).toBeUndefined();
        expect(foundLine([{ ...BRAVE, logins: undefined }])).toBeUndefined();
        expect(foundLine([BRAVE])).toBe(`Found 89 passwords in Brave`);
        expect(foundLine([BRAVE, BRAVE_WORK])).toBe(`Found 101 passwords in Brave`);
        expect(foundLine([BRAVE, FIREFOX])).toBe(`Found 126 passwords in Brave and Firefox`);
        expect(foundLine([BRAVE, EDGE, FIREFOX])).toBe(`Found 130 passwords in Brave and 2 more browsers`);
    });

    it(`offers a store while it lacks something, and once hidden only when it lacks more`, () => {
        // Counted by the agent where it could; Firefox's, by whether anything came from Firefox yet.
        expect(lacking(BRAVE, [])).toBe(89);
        expect(lacking(FIREFOX, [item(`A`, `Brave`)])).toBe(37);
        expect(lacking(FIREFOX, [item(`A`, `Firefox`)])).toBe(0);
        expect(storesToBringIn([BRAVE, { ...EDGE, missing: 0 }, FIREFOX], [item(`A`, `Firefox`)], {}).map((store) => store.id)).toEqual([`Brave/Default`]);

        const hidden = hideOffers([BRAVE, FIREFOX], [], { "Edge/Default": 4 });
        expect(hidden).toEqual({ "Edge/Default": 4, "Brave/Default": 89, [FIREFOX.id]: 37 });
        expect(storesToBringIn([BRAVE, FIREFOX], [], hidden)).toEqual([]);
        // Ten more saved in Brave since: the offer comes back for Brave alone.
        expect(storesToBringIn([{ ...BRAVE, logins: 99, missing: 99 }, FIREFOX], [], hidden).map((store) => store.id)).toEqual([`Brave/Default`]);
    });

    it(`says the extension's state in each browser found, and nothing for another source`, () => {
        const lines = browserLines(
            browserSource({
                detail: `Brave, Chrome, Edge`,
                browsers: [
                    { name: `Brave`, extension: `capturing`, seenAt: 0 },
                    { name: `Edge`, extension: `needs-permission`, seenAt: 0 },
                    { name: `Vivaldi`, extension: `off`, seenAt: 0 },
                ],
            }),
        );
        expect(lines).toEqual([
            { text: `Saving sign-ins in Brave`, tone: `text-success` },
            { text: `Chrome: the Intentic extension hasn't connected yet`, tone: `text-muted` },
            { text: `Edge: open the Intentic extension and press Turn on saving`, tone: `text-warning` },
            { text: `Vivaldi: turned off in the extension`, tone: `text-muted` },
        ]);
        // With the source off, the extension saves nothing yet.
        expect(browserLines(browserSource({ on: false, browsers: [{ name: `Brave`, extension: `capturing`, seenAt: 0 }] }))).toEqual([{ text: `Brave: the Intentic extension is ready`, tone: `text-muted` }]);
        // An agent from before the per-browser report: each browser found, none heard from.
        expect(browserLines(browserSource({ detail: `Brave` }))).toEqual([{ text: `Brave: the Intentic extension hasn't connected yet`, tone: `text-muted` }]);
        expect(browserLines(browserSource({}))).toEqual([]);
        expect(browserLines({ source: `terminal`, on: true, ready: true, available: true, detail: `Brave` })).toEqual([]);
    });
});
