import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sListedOn, S2sListingConsent, S2sListingPlatforms } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { ORPCError } from "@orpc/client";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { type ListHereSeam, listedOnWords, listHere, listHereNotice, platformName } from "./listedOn";

// LISTING A SANDBOX ON THIS PLATFORM TOO: its home lists it already and is left alone; anywhere else the sandbox's consent
// is asked for and handed to the platform, which pins the row; an older daemon or platform is a gap said in words, a
// consent the platform did not take is withdrawn again, and every refusal comes back as a value the page shows.

const HERE = `https://api.intentic.dev`;
const ELSEWHERE = `https://api.example.org`;
// The seam passes both on untouched, so their signatures are the daemon's business, not this suite's.
const FINGERPRINT = `isk2:${`a`.repeat(52)}`;
const ASKED: S2sListingConsent = {
    identity: {
        v: 2,
        sandbox: `sbx-ada`,
        name: `Ada`,
        host: `ada.example.org`,
        domains: [],
        keys: { hsig: `k`, hkem: `k` },
        fingerprint: FINGERPRINT,
        protocols: [`s2s/2`],
        issuedAt: 1,
        sig: { hsig: `s` },
    },
    consent: {
        v: 1,
        type: `listing`,
        act: `consent`,
        sandbox: `sbx-ada`,
        fingerprint: FINGERPRINT,
        platform: HERE,
        account: `ada@example.org`,
        issuedAt: 1,
        validUntil: 2,
        sig: { hsig: `s` },
    },
};

const entry = (platform: string, state: S2sListedOn[`state`] = `announcing`): S2sListedOn => ({ platform, addedAt: 1, state });

// A sandbox answering `listed` to the read, and the calls each step made, in order.
const stage = (over: { listed?: S2sListingPlatforms; platforms?: Error; consent?: Error; pin?: Error } = {}) => {
    const calls: string[] = [];
    const pinned = sandboxSummary({ id: `row-here`, identityPinned: true });
    const seam: ListHereSeam = {
        platforms: async () => {
            calls.push(`platforms`);
            if (over.platforms !== undefined) {
                throw over.platforms;
            }
            return over.listed ?? { home: { platformId: `row-at-home` }, platforms: [] };
        },
        consent: async (platform) => {
            calls.push(`consent ${platform}`);
            if (over.consent !== undefined) {
                throw over.consent;
            }
            return ASKED;
        },
        remove: async (host) => {
            calls.push(`remove ${host}`);
            return { home: {}, platforms: [] };
        },
        pin: async (input): Promise<SandboxSummary> => {
            calls.push(`pin ${input.sandboxId}`);
            expect({ identity: input.identity, consent: input.consent }).toEqual(ASKED);
            if (over.pin !== undefined) {
                throw over.pin;
            }
            return pinned;
        },
    };
    return { seam, calls, pinned };
};

describe(`listHere`, () => {
    it(`asks the sandbox for its consent to this platform and hands it to the platform, which pins the row`, async () => {
        const { seam, calls, pinned } = stage();
        expect(await listHere(`row-here`, HERE, seam)).toEqual({ kind: `pinned`, row: pinned });
        expect(calls).toEqual([`platforms`, `consent ${HERE}`, `pin row-here`]);
    });

    it(`leaves the sandbox alone where this platform is its home, which lists it through its token`, async () => {
        const { seam, calls } = stage({ listed: { home: { platformId: `row-here` }, platforms: [] } });
        expect(await listHere(`row-here`, HERE, seam)).toEqual({ kind: `home` });
        expect(calls).toEqual([`platforms`]);
    });

    it(`asks nothing where this editor's api is no https origin a consent can name`, async () => {
        const { seam, calls } = stage();
        expect(await listHere(`row-here`, undefined, seam)).toEqual({ kind: `no-platform` });
        expect(calls).toEqual([]);
    });

    it(`reads a daemon without the list as one to update, and asks it nothing more`, async () => {
        const { seam, calls } = stage({ platforms: new SandboxHttpError(404, `not found`) });
        const outcome = await listHere(`row-here`, HERE, seam);
        expect(outcome).toEqual({ kind: `daemon-too-old` });
        expect(calls).toEqual([`platforms`]);
        expect(listHereNotice(outcome, HERE)).toEqual({ tone: `warning`, title: `This sandbox needs an update before it can be listed here.` });
    });

    it(`reads a platform without the pin as one that cannot list it yet, and withdraws the consent it did not take`, async () => {
        const { seam, calls } = stage({ pin: new ORPCError(`NOT_FOUND`, { message: `Not found` }) });
        const outcome = await listHere(`row-here`, HERE, seam);
        expect(outcome).toEqual({ kind: `platform-too-old` });
        expect(calls).toEqual([`platforms`, `consent ${HERE}`, `pin row-here`, `remove api.intentic.dev`]);
        expect(listHereNotice(outcome, HERE)).toEqual({ tone: `warning`, title: `intentic.dev can't list sandboxes from other platforms yet.` });
    });

    it(`keeps a platform the sandbox listed it on before, when a press to pin it again is refused`, async () => {
        const { seam, calls } = stage({
            listed: { home: { platformId: `row-at-home` }, platforms: [entry(ELSEWHERE, `listed`), entry(HERE, `failed`)] },
            pin: new ORPCError(`BAD_REQUEST`, { message: `the document's host is not this row's address` }),
        });
        const outcome = await listHere(`row-here`, HERE, seam);
        expect(outcome.kind).toBe(`refused`);
        expect(calls).toEqual([`platforms`, `consent ${HERE}`, `pin row-here`]);
        expect(listHereNotice(outcome, HERE)).toEqual({
            tone: `danger`,
            title: `Couldn't list it on intentic.dev`,
            detail: `the document's host is not this row's address`,
            action: undefined,
            key: undefined,
        });
    });

    it(`answers the sandbox's refusal as a value to show, never a throw, and hands the platform nothing`, async () => {
        const { seam, calls } = stage({ consent: new SandboxHttpError(409, `That platform is this sandbox's home.`) });
        const outcome = await listHere(`row-here`, HERE, seam);
        expect(calls).toEqual([`platforms`, `consent ${HERE}`]);
        expect(listHereNotice(outcome, HERE)).toMatchObject({ tone: `danger`, title: `Couldn't list it on intentic.dev`, detail: `That platform is this sandbox's home.` });
    });

    it(`answers a refused read the same way, as a refusal rather than an older daemon`, async () => {
        const { seam } = stage({ platforms: new SandboxHttpError(403, `Only a maintainer reads this.`) });
        expect(listHereNotice(await listHere(`row-here`, HERE, seam), HERE)).toMatchObject({ detail: `Only a maintainer reads this.` });
    });
});

describe(`a listed-on platform in words`, () => {
    it(`names a platform by its api's host, a leading api. dropped`, () => {
        expect(platformName(HERE)).toBe(`intentic.dev`);
        expect(platformName(`https://localhost:6480`)).toBe(`localhost:6480`);
    });

    it(`badges every state but off, and keeps what a refused announce was told`, () => {
        expect(listedOnWords({ state: `off` })).toEqual({});
        expect(listedOnWords({ state: `listed` })).toEqual({ badge: { label: `Listed`, tone: `success` } });
        expect(listedOnWords({ state: `withdrawing` })).toEqual({ badge: { label: `Being removed`, tone: `neutral` } });
        expect(listedOnWords({ state: `failed`, error: `no row is pinned to this identity` })).toEqual({
            badge: { label: `Failed`, tone: `danger` },
            problem: `no row is pinned to this identity`,
        });
        expect(listedOnWords({ state: `failed` }).problem).toBe(`the directory gave no reason`);
    });
});
