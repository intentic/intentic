import type { RegistryEntry } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { checksOk, checksProblem, listingState, listingsToAdd, publisherOf, publisherShown, toListing } from "./discoverListing";

const SHA = `a`.repeat(40);
const OTHER_SHA = `b`.repeat(40);

const entry = (over: Partial<RegistryEntry> = {}): RegistryEntry => ({
    name: `intentic.saldeo`,
    kind: `extension`,
    trust: `listed`,
    admitted: true,
    install: { url: `https://github.com/radarsu/intentic-saldeo.git`, ref: SHA },
    ...over,
});

// Only the fields the join reads; the daemon's real summary is much wider. Installed under a capability id that is
// not the one a listing derives (`intentic-saldeo`), the way a hand install often is.
const installedAs = (id: string, commit: string, source: ExtensionSummary[`source`] = `installed`): ExtensionSummary => {
    const [publisher = ``, name = ``] = id.split(`.`);
    return { id: name, manifest: { publisher, name }, commit, source } as unknown as ExtensionSummary;
};

describe(`what a registry row becomes against this sandbox`, () => {
    test(`nothing installed under that identity ⇒ it is there to be installed`, () => {
        expect(listingState(entry(), [])).toEqual({ kind: `installable`, action: `Install` });
    });

    test(`matches on the manifest identity, not on what the installer happened to name it`, () => {
        const installed = [installedAs(`intentic.saldeo`, SHA)];
        expect(listingState(entry(), installed).kind).toBe(`installed`);
    });

    test(`one that is here is installed and says no more: an update or a block is the Installed tab's to say`, () => {
        const here = [installedAs(`intentic.saldeo`, OTHER_SHA)];
        expect(listingState(entry(), here)).toEqual({ kind: `installed` });
        expect(listingState(entry({ admitted: false }), here)).toEqual({ kind: `installed` });
        expect(listingState(entry({ trust: `blocked`, trustReason: `Exfiltrates workspace files.` }), here)).toEqual({ kind: `installed` });
        for (const source of [`builtin`, `workspace`] as const) {
            expect(listingState(entry(), [installedAs(`intentic.saldeo`, OTHER_SHA, source)])).toEqual({ kind: `installed` });
        }
    });

    test(`a blocked row carries the registry's reason`, () => {
        const blocked = entry({ trust: `blocked`, trustReason: `Exfiltrates workspace files.` });
        expect(listingState(blocked, [])).toEqual({ kind: `blocked`, reason: `Exfiltrates workspace files.` });
    });

    test(`a blocked row with no stated reason still says something`, () => {
        expect(listingState(entry({ trust: `blocked` }), []).reason).toEqual(expect.stringMatching(/\S/));
    });

    test(`an official row with no current security admission installs, flagged unaudited`, () => {
        expect(listingState(entry({ admitted: false }), [])).toEqual({ kind: `installable`, action: `Install`, unaudited: true });
    });

    test(`an audited row carries no unaudited flag`, () => {
        expect(listingState(entry(), []).unaudited).toBeUndefined();
    });

    test(`a pointer with no exact commit reads, but cannot be installed in one click`, () => {
        const branch = entry({ install: { url: `https://github.com/o/e.git`, ref: `main` } });
        const state = listingState(branch, []);
        expect(state.kind).toBe(`unavailable`);
        // Two distinct "unavailable" reasons must read differently to the user.
        expect(state.reason).not.toBe(listingState(entry({ install: undefined }), []).reason);
    });

    test(`a source this daemon cannot clone is unavailable rather than absent`, () => {
        // An entry that can't be installed is still information; a missing row would read as a bug.
        expect(listingState(entry({ install: undefined }), []).kind).toBe(`unavailable`);
    });

    test(`every state that cannot be acted on explains itself`, () => {
        const dead = [entry({ trust: `blocked` }), entry({ install: undefined }), entry({ install: { url: `https://x/y.git` } })];
        for (const row of dead) {
            expect(listingState(row, []).reason).toEqual(expect.stringMatching(/\S/));
        }
    });
});

describe(`what last night's scan is allowed to claim`, () => {
    test(`no checks at all says nothing: most registries run no scanner`, () => {
        expect(checksProblem(entry())).toBeUndefined();
        expect(checksOk(entry())).toBe(false);
    });

    test(`a bundle-less extension loads fine: "none" is a daemon-only pack, not a fault`, () => {
        expect(checksOk(entry({ checks: { sha: SHA, manifest: `ok`, bundle: `none` } }))).toBe(true);
    });

    test(`a manifest problem is reported before a bundle one, and quotes the scan verbatim`, () => {
        const manifestProblem = `the manifest does not parse`;
        const broken = entry({ checks: { sha: SHA, manifest: manifestProblem, bundle: `missing` } });
        expect(checksProblem(broken)).toContain(manifestProblem);
    });

    test(`a bundle that cannot load is a problem`, () => {
        const bundleProblem = `is missing`;
        expect(checksProblem(entry({ checks: { sha: SHA, manifest: `ok`, bundle: bundleProblem } }))).toContain(bundleProblem);
    });
});

describe(`what Browse lists, and by what words it is found`, () => {
    const listings = [
        toListing(entry({ name: `intentic.saldeo`, description: `SaldeoSMART invoices and bank reconciliation.` }), []),
        toListing(entry({ name: `acme.gone`, trust: `blocked` }), []),
        toListing(entry({ name: `intentic.e-urzad`, title: `e-Urząd` }), []),
        toListing(entry({ name: `acme.standup`, description: `Yesterday, today, blockers.`, trust: `verified` }), []),
        toListing(entry({ name: `intentic.knowledge` }), [installedAs(`intentic.knowledge`, SHA)]),
    ];

    test(`leaves out what is already here, leads with what somebody read, and ends with what leads nowhere`, () => {
        expect(listingsToAdd(listings).map((listing) => listing.entry.name)).toEqual([
            `acme.standup`,
            `intentic.saldeo`,
            `intentic.e-urzad`,
            `acme.gone`,
        ]);
    });

    test(`is called by its title, or by its name in words`, () => {
        expect(listings.map((listing) => listing.title)).toEqual([`Saldeo`, `Gone`, `e-Urząd`, `Standup`, `Knowledge`]);
    });

    test(`the search reaches the title, the publisher and the description`, () => {
        const found = (needle: string) => listings.filter((listing) => listing.search.includes(needle)).map((listing) => listing.entry.name);
        expect(found(`urząd`)).toEqual([`intentic.e-urzad`]);
        expect(found(`acme`)).toEqual([`acme.gone`, `acme.standup`]);
        expect(found(`invoices`)).toEqual([`intentic.saldeo`]);
    });
});

describe(`who published it`, () => {
    test(`is said only when that is somebody else`, () => {
        expect(publisherShown(publisherOf(`acme.standup`))).toBe(`acme`);
        expect(publisherShown(publisherOf(`intentic.saldeo`))).toBeUndefined();
        // A name with no dot, which this app would never install, still has to draw as something.
        expect(publisherShown(publisherOf(`oddity`))).toBeUndefined();
    });
});
