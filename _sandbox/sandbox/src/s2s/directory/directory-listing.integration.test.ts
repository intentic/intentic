import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TxtAnswer, verifyDirectoryCard } from "@intentic/sandbox-contract/s2s";
import {
    S2S_CARD_VALID_MAX_MS,
    type S2sDirectoryCard,
    type S2sListing,
    S2sListingSchema,
    type SandboxIdentityV2,
} from "@intentic/sandbox-contract/schemas/s2s";
import { createS2sIdentity } from "../identity/s2s-identity.js";
import {
    ANNOUNCE_EVERY_MS,
    ANNOUNCE_JITTER_MS,
    BACKOFF_FLOOR_MS,
    basisOf,
    CARD_RENEW_BEFORE_MS,
    cardDue,
    createListing,
    listingDueAt,
    REFUSED_RETRY_MS,
} from "./directory-listing.js";
import type { DirectoryAnnounced } from "@intentic/api-contract/ingress";
import type { DirectoryPlatform, PlatformOutcome } from "./directory-platform.js";
import { openListingFile } from "./listing-store.js";

// The listing on real files and a real identity, with the platform faked: when a card is signed again, what GET
// /s2s/card would serve, and how the announce and the withdraw move the state the Identity section shows.

const HOST = "0123456789ab.sandbox.example";
const DOMAIN = "ops.acme.example";
const START = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const listingOf = (input: Partial<S2sListing>): S2sListing =>
    S2sListingSchema.parse({ listed: true, description: "Answers tax questions", keywords: ["tax"], ...input });

// What the faked platform answers next, in order; nothing queued, it takes the card or the withdraw.
interface Answers {
    readonly announce: PlatformOutcome<DirectoryAnnounced>[];
    readonly withdraw: PlatformOutcome<unknown>[];
}

const setup = (options: { platform?: false } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "s2s-listing-"));
    const clock = { now: START };
    const txt = new Map<string, TxtAnswer>();
    const self = { sandbox: "0123456789ab", name: "ops", host: HOST };
    const identity = createS2sIdentity({
        keysPath: join(root, "auth", "sandbox-identity.json"),
        domainsPath: join(root, "history", "s2s", "identity-domains.json"),
        attestationsPath: join(root, "history", "s2s", "identity-attestations.json"),
        self: () => self,
        resolveTxt: async (name) => txt.get(name) ?? { kind: "missing" },
        now: () => clock.now,
    });
    const announced: { card: S2sDirectoryCard; identity: SandboxIdentityV2 }[] = [];
    let withdrawn = 0;
    const answers: Answers = { announce: [], withdraw: [] };
    const platform: DirectoryPlatform = {
        announce: async (body) => {
            announced.push(body);
            return answers.announce.shift() ?? { kind: "ok", data: { state: "listed", seq: body.card.seq, validUntil: body.card.validUntil } };
        },
        withdraw: async () => {
            withdrawn += 1;
            return answers.withdraw.shift() ?? { kind: "ok", data: { ok: true } };
        },
        search: async () => ({ kind: "unreachable", error: "unused" }),
    };
    const path = join(root, "history", "s2s", "listing.json");
    const listing = createListing({
        path,
        identity: () => identity,
        platform: options.platform === false ? undefined : platform,
        now: () => clock.now,
        random: () => 0.5,
        logger: { warn: () => undefined },
    });
    return { root, path, clock, txt, self, identity, listing, announced, answers, withdrawn: () => withdrawn };
};

test("is off and serves no card until a person lists it", async () => {
    const { listing, announced } = setup();
    expect(await listing.view()).toEqual({ listing: { ...S2sListingSchema.parse({}), personal: false }, card: null, directory: { state: "off" } });
    expect(await listing.card()).toBeUndefined();
    await listing.tick();
    expect(announced).toEqual([]);
});

test("signs a card about itself once listed, valid for a week, that verifies against its own document", async () => {
    const { listing, identity } = setup();
    const view = await listing.put(listingOf({}));
    const doc = await identity.document();
    expect(view.directory).toEqual({ state: "announcing" });
    expect(view.card).toMatchObject({
        sandbox: "0123456789ab",
        name: "ops",
        address: HOST,
        fingerprint: doc.fingerprint,
        seq: 1,
        issuedAt: START,
        validUntil: START + S2S_CARD_VALID_MAX_MS,
    });
    expect(view.card === null ? undefined : verifyDirectoryCard(view.card, doc, { now: START })).toEqual({ ok: true });
    expect(await listing.card()).toEqual(view.card ?? undefined);
});

test("signs a person's own sandbox as one, and keeps the mark for an editor that says nothing of it", async () => {
    const { listing } = setup();
    expect((await listing.put(listingOf({ personal: true }))).card).toMatchObject({ seq: 1, personal: true });
    const reworded = await listing.put(listingOf({ keywords: ["running"] }));
    expect(reworded.listing.personal).toBe(true);
    expect(reworded.card).toMatchObject({ seq: 2, personal: true, keywords: ["running"] });
    const project = await listing.put(listingOf({ keywords: ["running"], personal: false }));
    expect(project.listing.personal).toBe(false);
    expect(project.card?.seq).toBe(3);
    expect(project.card).not.toHaveProperty("personal");
});

test("signs again, one seq up, when its words, its identity or its validity call for it, and not otherwise", async () => {
    const { listing, identity, clock, txt } = setup();
    await listing.put(listingOf({}));
    clock.now += DAY;
    expect((await listing.card())?.seq).toBe(1);

    expect((await listing.put(listingOf({ keywords: ["tax", "vat"] }))).card).toMatchObject({ seq: 2, keywords: ["tax", "vat"] });

    // An own domain verified: the card's address moves to it.
    const fingerprint = (await identity.document()).fingerprint;
    await identity.claimDomain(DOMAIN);
    txt.set(`_intentic.${DOMAIN}`, { kind: "records", records: [[`v=isk2 fp=${fingerprint} host=${HOST}`]] });
    await identity.checkDomain(DOMAIN);
    expect(await listing.card()).toMatchObject({ seq: 3, address: DOMAIN });

    // A rotation: signed by the new key.
    await identity.rotate();
    const rotated = await listing.card();
    expect(rotated?.seq).toBe(4);
    expect(rotated?.fingerprint).toBe((await identity.document()).fingerprint);

    // Close to lapsing: renewed.
    clock.now = (rotated?.validUntil ?? 0) - CARD_RENEW_BEFORE_MS + 1;
    expect((await listing.card())?.seq).toBe(5);
});

test("cardDue says why a card is due, or nothing while the one held serves", async () => {
    const { listing, identity } = setup();
    const card = (await listing.put(listingOf({}))).card;
    const basis = basisOf(await identity.document());
    const held = { listing: listingOf({}), card, basis };
    expect(cardDue(held, basis, START)).toBeUndefined();
    expect(cardDue({ ...held, card: null }, basis, START)).toBe("no card yet");
    expect(cardDue({ ...held, listing: listingOf({ offers: ["message", "task"] }) }, basis, START)).toBe("the listing changed");
    expect(cardDue(held, `${basis} renamed`, START)).toBe("the identity changed");
    expect(cardDue(held, basis, START + S2S_CARD_VALID_MAX_MS - CARD_RENEW_BEFORE_MS + 1)).toBe("it lapses within two days");
});

test("announces each new card with its document, records the directory's answer, and announces again daily", async () => {
    const { listing, announced, answers, clock, identity } = setup();
    await listing.put(listingOf({}));
    answers.announce.push({ kind: "ok", data: { state: "hidden", seq: 1, validUntil: START + DAY } });
    await listing.tick();
    expect(announced).toHaveLength(1);
    expect(announced[0]?.identity).toEqual(await identity.document());
    expect((await listing.view()).directory).toEqual({ state: "hidden", at: START });

    // Due again a day less the jitter later (here half of it), and not before.
    clock.now = START + ANNOUNCE_EVERY_MS - ANNOUNCE_JITTER_MS / 2 - 1;
    await listing.tick();
    expect(announced).toHaveLength(1);
    clock.now += 1;
    await listing.tick();
    expect(announced).toHaveLength(2);
    expect((await listing.view()).directory).toEqual({ state: "listed", at: clock.now });

    // A new card goes at once.
    await listing.put(listingOf({ description: "Now answers VAT questions too" }));
    await listing.tick();
    expect(announced.map((body) => body.card.seq)).toEqual([1, 1, 2]);
});

test("backs off while the platform is unreachable, and keeps a refusal's words with a longer wait", async () => {
    const { listing, announced, answers, clock } = setup();
    await listing.put(listingOf({}));
    answers.announce.push({ kind: "unreachable", error: "connect ECONNREFUSED" }, { kind: "unreachable", error: "connect ECONNREFUSED" });
    await listing.tick();
    expect((await listing.view()).directory).toEqual({
        state: "failed",
        at: START,
        error: "the platform could not be reached: connect ECONNREFUSED",
    });
    clock.now += BACKOFF_FLOOR_MS - 1;
    await listing.tick();
    expect(announced).toHaveLength(1);
    clock.now += 1;
    await listing.tick();
    expect(announced).toHaveLength(2);
    // The second miss doubles the wait.
    clock.now += BACKOFF_FLOOR_MS;
    await listing.tick();
    expect(announced).toHaveLength(2);
    clock.now += BACKOFF_FLOOR_MS;
    answers.announce.push({ kind: "refused", status: 403, error: "this card's address is not this sandbox's" });
    await listing.tick();
    expect(announced).toHaveLength(3);
    expect((await listing.view()).directory).toEqual({ state: "failed", at: clock.now, error: "this card's address is not this sandbox's" });
    clock.now += REFUSED_RETRY_MS - 1;
    await listing.tick();
    expect(announced).toHaveLength(3);
    clock.now += 1;
    await listing.tick();
    expect(announced).toHaveLength(4);
    expect((await listing.view()).directory.state).toBe("listed");
});

test("stops serving the card the moment it is unlisted, and retries the withdraw until the directory hears", async () => {
    const { listing, answers, withdrawn, clock, path } = setup();
    await listing.put(listingOf({}));
    await listing.tick();
    answers.withdraw.push({ kind: "unreachable", error: "timed out" });
    const view = await listing.put(listingOf({ listed: false }));
    expect(view.card).toBeNull();
    expect(view.directory).toEqual({ state: "off", at: START });
    expect(await listing.card()).toBeUndefined();
    await listing.tick();
    expect(withdrawn()).toBe(1);
    expect((await listing.view()).directory).toEqual({ state: "off", at: START, error: "the platform could not be reached: timed out" });
    expect(await listing.card()).toBeUndefined();
    clock.now += BACKOFF_FLOOR_MS;
    await listing.tick();
    expect(withdrawn()).toBe(2);
    expect((await openListingFile(path).read()).withdraw).toBe(false);
    // Nothing more to tell it.
    clock.now += DAY;
    await listing.tick();
    expect(withdrawn()).toBe(2);
    // What the card said is kept for the next time it is listed.
    expect((await listing.view()).listing).toEqual(listingOf({ listed: false, personal: false }));
});

test("reads no-platform while listed on a daemon with no platform, and still serves its card", async () => {
    const { listing } = setup({ platform: false });
    const view = await listing.put(listingOf({}));
    expect(view.directory).toEqual({ state: "no-platform" });
    await listing.tick();
    expect(await listing.card()).toMatchObject({ seq: 1 });
});

test("says when a tick next has work of its own: the announce, its retry, the renewal, a withdraw; nothing while unlisted", async () => {
    const { listing, clock, answers, path } = setup();
    expect(await listing.dueAt()).toBeUndefined();
    await listing.put(listingOf({}));
    // Listed and never announced: due now.
    expect(await listing.dueAt()).toBe(START);
    await listing.tick();
    const held = await openListingFile(path).read();
    // Announced: the daily one, or the card's renewal, whichever falls first.
    expect(await listing.dueAt()).toBe(Math.min(held.nextAt ?? Number.NaN, (held.card?.validUntil ?? 0) - CARD_RENEW_BEFORE_MS));
    answers.withdraw.push({ kind: "unreachable", error: "timed out" });
    await listing.put(listingOf({ listed: false }));
    await listing.tick();
    expect(await listing.dueAt()).toBe(clock.now + BACKOFF_FLOOR_MS);
    clock.now += BACKOFF_FLOOR_MS;
    await listing.tick();
    // Withdrawn: nothing left to keep up, so no timer is set at all.
    expect(await listing.dueAt()).toBeUndefined();
    expect(listingDueAt({ listing: listingOf({}), card: null, withdraw: false }, false, START)).toBeUndefined();
});

test("once started, a tick sets the timer for what it left due, and none while nothing is", async () => {
    jest.useFakeTimers();
    try {
        const { listing } = setup();
        const stop = listing.start();
        // The start's own tick, and this one after it: unlisted, neither leaves anything due.
        await listing.tick();
        expect(jest.getTimerCount()).toBe(0);
        await listing.put(listingOf({}));
        await listing.tick();
        expect(jest.getTimerCount()).toBe(1);
        stop();
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
