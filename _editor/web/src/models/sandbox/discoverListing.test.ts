import type { RegistryEntry } from "@intentic/registry";
import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { checksOk, checksProblem, listingState } from "./discoverListing";

const SHA = `a`.repeat(40);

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
    test(`matches on the manifest identity, not on what the installer happened to name it`, () => {
        const installed = [installedAs(`intentic.saldeo`, SHA)];
        expect(listingState(entry(), installed).kind).toBe(`installed`);
    });

    test(`a blocked row carries the registry's reason`, () => {
        const blocked = entry({ trust: `blocked`, trustReason: `Exfiltrates workspace files.` });
        expect(listingState(blocked, [])).toEqual({ kind: `blocked`, reason: `Exfiltrates workspace files.` });
    });

    test(`an official row with no current security admission installs, flagged unaudited`, () => {
        expect(listingState(entry({ admitted: false }), [])).toEqual({ kind: `installable`, action: `Install`, unaudited: true });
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
});

describe(`what last night's scan is allowed to claim`, () => {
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
