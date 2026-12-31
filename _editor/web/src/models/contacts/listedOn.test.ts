import type { SandboxSummary } from "@intentic/api-contract";
import type { S2sListedOn, S2sListingConsent, S2sListingPlatforms } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { ORPCError } from "@orpc/client";
import { SandboxHttpError } from "../../client/sandbox/sandboxHttpError";
import { sandboxSummary } from "../../testing/sandboxSummary";
import { listHere, type ListHereOutcome, type ListHereSeam } from "./listedOn";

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

const HOME: S2sListingPlatforms = { home: { platformId: `row-here` }, platforms: [] };
const LISTED: S2sListingPlatforms = { home: { platformId: `row-at-home` }, platforms: [entry(ELSEWHERE, `listed`), entry(HERE, `failed`)] };
const REFUSED = new ORPCError(`BAD_REQUEST`, { message: `the document's host is not this row's address` });

it(`asks the sandbox for its consent to this platform and hands it to the platform, which pins the row`, async () => {
    const { seam, calls, pinned } = stage();
    expect(await listHere(`row-here`, HERE, seam)).toEqual({ kind: `pinned`, row: pinned });
    expect(calls).toEqual([`platforms`, `consent ${HERE}`, `pin row-here`]);
});

it(`asks nothing where this editor's api is no https origin a consent can name`, async () => {
    const { seam, calls } = stage();
    expect(await listHere(`row-here`, undefined, seam)).toEqual({ kind: `no-platform` });
    expect(calls).toEqual([]);
});

// Never a throw, and a consent the platform did not take is withdrawn, unless the sandbox was listed there before.
it.each([
    [`this platform is its home, which lists it through its token`, { listed: HOME }, `home`, [`platforms`]],
    [`the daemon is older than the list`, { platforms: new SandboxHttpError(404, `not found`) }, `daemon-too-old`, [`platforms`]],
    [`the read is refused`, { platforms: new SandboxHttpError(403, `Only a maintainer reads this.`) }, `refused`, [`platforms`]],
    [`the sandbox refuses its consent`, { consent: new SandboxHttpError(409, `That platform is its home.`) }, `refused`, [`platforms`, `consent ${HERE}`]],
    [
        `the platform is older than the pin`,
        { pin: new ORPCError(`NOT_FOUND`, { message: `Not found` }) },
        `platform-too-old`,
        [`platforms`, `consent ${HERE}`, `pin row-here`, `remove api.intentic.dev`],
    ],
    [`the platform refuses the pin`, { pin: REFUSED }, `refused`, [`platforms`, `consent ${HERE}`, `pin row-here`, `remove api.intentic.dev`]],
    [`a press to pin it again is refused`, { listed: LISTED, pin: REFUSED }, `refused`, [`platforms`, `consent ${HERE}`, `pin row-here`]],
])(`stops where %s`, async (_case, over, kind, asked) => {
    const { seam, calls } = stage(over);
    expect((await listHere(`row-here`, HERE, seam)).kind).toBe(kind as ListHereOutcome[`kind`]);
    expect(calls).toEqual(asked);
});
