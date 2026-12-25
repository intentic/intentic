import type { PasswordItem, PasswordStore } from "../port.js";

// Whether Attention offers to bring a browser's passwords in, and stops once hidden, until that browser lacks more.

const { hideOffers, lacking, storesToBringIn } = await import("./stores.js");

const BRAVE: PasswordStore = { kind: `chromium`, id: `Brave/Default`, browser: `Brave`, profile: `Ada`, default: true, logins: 89, missing: 89, exportPage: `brave://password-manager/settings`, exportSteps: `download-file` };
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

describe(`stores`, () => {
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
});
