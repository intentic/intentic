import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DirectoryAnnounceBody, DirectoryAnnounced, ListedWithdrawBody } from "@intentic/api-contract/ingress";
import { verifyListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import { verifyDirectoryCard } from "@intentic/sandbox-contract/s2s";
import { type S2sListing, S2sListingSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { S2S_LISTING_STATEMENT_VALID_MAX_MS } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { opt } from "../../opt.js";
import { createS2sIdentity } from "../identity/s2s-identity.js";
import { hostProblem } from "../s2s-wiring.js";
import { ANNOUNCE_EVERY_MS, ANNOUNCE_JITTER_MS, BACKOFF_FLOOR_MS, createListing, REFUSED_RETRY_MS } from "./directory-listing.js";
import type { PlatformOutcome } from "./directory-platform.js";
import { createListedOn, isListedOnRefusal } from "./listed-on.js";

// The platforms a sandbox is listed on besides its home, on real files, a real identity and the real home listing, with
// each platform's directory faked: the consent an editor asks for, the card announced there whenever the home signs one
// and daily, the signed withdraw when the listing goes off or the platform is removed, and the retries.

const HOST = "0123456789ab.sandbox.example";
const HOME = "https://api.home.example";
const OTHER = "https://api.other.example";
const START = 1_800_000_000_000;
const MINUTE = 60 * 1000;

const listingOf = (input: Partial<S2sListing>): S2sListing =>
    S2sListingSchema.parse({ listed: true, description: "Answers tax questions", keywords: ["tax"], ...input });

type Sent = { readonly platform: string; readonly kind: "announce"; readonly body: DirectoryAnnounceBody } | { readonly platform: string; readonly kind: "withdraw"; readonly body: ListedWithdrawBody };

// What the faked platform answers next, in order; nothing queued, it takes the card or the withdraw.
interface Answers {
    readonly announce: PlatformOutcome<DirectoryAnnounced>[];
    readonly withdraw: PlatformOutcome<unknown>[];
}

const setup = (options: { privateHosts?: boolean } = {}) => {
    const root = mkdtempSync(join(tmpdir(), "s2s-listed-on-"));
    const clock = { now: START };
    const identity = createS2sIdentity({
        keysPath: join(root, "auth", "sandbox-identity.json"),
        domainsPath: join(root, "history", "s2s", "identity-domains.json"),
        attestationsPath: join(root, "history", "s2s", "identity-attestations.json"),
        self: () => ({ sandbox: "0123456789ab", name: "ops", host: HOST }),
        resolveTxt: async () => ({ kind: "missing" }),
        now: () => clock.now,
    });
    // The home listing with no home platform: the card it serves is all this suite reads of it.
    const home = createListing({
        path: join(root, "history", "s2s", "listing.json"),
        identity: () => identity,
        platform: undefined,
        now: () => clock.now,
        logger: { warn: () => undefined },
    });
    const sent: Sent[] = [];
    const answers: Answers = { announce: [], withdraw: [] };
    const listedOn = createListedOn({
        path: join(root, "history", "s2s", "listed-on.json"),
        identity: () => identity,
        home,
        homePlatform: HOME,
        platformRow: async () => "cmhomerow",
        directory: (platform) => ({
            announce: async (body) => {
                sent.push({ platform, kind: "announce", body });
                return answers.announce.shift() ?? { kind: "ok", data: { state: "listed", seq: body.card.seq, validUntil: body.card.validUntil } };
            },
            withdraw: async (body) => {
                sent.push({ platform, kind: "withdraw", body });
                return answers.withdraw.shift() ?? { kind: "ok", data: { ok: true } };
            },
        }),
        hostProblem: (host) => (options.privateHosts === true ? undefined : hostProblem(host, undefined)),
        now: () => clock.now,
        random: () => 0.5,
        logger: { warn: () => undefined },
    });
    const added = async (platform = OTHER, account = "owner@acme.example") => {
        const answer = await listedOn.add(platform, account);
        if (isListedOnRefusal(answer)) {
            throw new Error(answer.refused);
        }
        return answer;
    };
    const stateOf = async () => (await listedOn.view()).platforms.map(({ platform, state, error }) => ({ platform, state, ...opt("error", error) }));
    return { clock, identity, home, listedOn, sent, answers, added, stateOf };
};

test("signs a consent for the account it is given, to one platform, and refuses the home platform, a private host and a non-origin", async () => {
    const { listedOn, identity, clock, added } = setup();
    expect(await listedOn.add(HOME, "owner@acme.example")).toEqual({
        refused: "api.home.example is this sandbox's home platform, which lists it through its own connect token: no consent is needed there",
        status: 409,
    });
    expect(await listedOn.add("https://localhost:6480", "owner@acme.example")).toEqual({
        refused: "localhost:6480 is no platform this sandbox can be listed on: it is a name only a local network answers",
        status: 400,
    });
    expect(await listedOn.add("https://10.0.0.7", "owner@acme.example")).toMatchObject({ status: 400 });
    expect(await listedOn.add(`${OTHER}/v1`, "owner@acme.example")).toMatchObject({ status: 400 });

    const { identity: doc, consent } = await added(OTHER, "Owner@Acme.example");
    expect(doc).toEqual(await identity.document());
    expect(consent).toMatchObject({ act: "consent", sandbox: "0123456789ab", platform: OTHER, account: "Owner@Acme.example", issuedAt: START });
    expect(consent.validUntil).toBe(START + S2S_LISTING_STATEMENT_VALID_MAX_MS);
    expect(verifyListingStatement(consent, doc, { act: "consent", platform: OTHER, account: "owner@acme.example", now: START })).toEqual({ ok: true });
    expect(verifyListingStatement(consent, doc, { act: "consent", platform: HOME, account: "owner@acme.example", now: START }).ok).toBe(false);

    // Asked again: one row, as it was.
    clock.now += MINUTE;
    await added();
    expect(await listedOn.view()).toEqual({ home: { platformId: "cmhomerow" }, platforms: [{ platform: OTHER, addedAt: START, state: "off" }] });
});

test("a local platform may be listed on behind the private-hosts switch", async () => {
    const { listedOn } = setup({ privateHosts: true });
    expect(isListedOnRefusal(await listedOn.add("https://localhost:6480", "owner@acme.example"))).toBe(false);
});

test("announces the card the home serves, with its document, once listed; again on a new card, and daily", async () => {
    const { listedOn, home, identity, sent, clock, added, stateOf, answers } = setup();
    await added();
    await listedOn.tick();
    expect(sent).toEqual([]);

    await home.put(listingOf({}));
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "announcing" }]);
    answers.announce.push({ kind: "ok", data: { state: "hidden", seq: 1, validUntil: START } });
    await listedOn.tick();
    const card = await home.card();
    if (card === undefined) {
        throw new Error("the home serves no card while listed");
    }
    expect(sent).toEqual([{ platform: OTHER, kind: "announce", body: { card, identity: await identity.document() } }]);
    expect(verifyDirectoryCard(card, await identity.document(), { now: START })).toEqual({ ok: true });
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "hidden" }]);
    await listedOn.tick();
    expect(sent).toHaveLength(1);

    // A new card goes at once.
    await home.put(listingOf({ description: "Now answers VAT questions too" }));
    await listedOn.tick();
    // Signed again by a rotation: at once too.
    await identity.rotate();
    await listedOn.tick();
    expect(sent.map((one) => (one.kind === "announce" ? one.body.card.seq : -1))).toEqual([1, 2, 3]);
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "listed" }]);

    // Daily, less the jitter (here half of it), and not before.
    clock.now = START + ANNOUNCE_EVERY_MS - ANNOUNCE_JITTER_MS / 2 - 1;
    await listedOn.tick();
    expect(sent).toHaveLength(3);
    clock.now += 1;
    await listedOn.tick();
    expect(sent).toHaveLength(4);
});

test("tells its listeners whenever the home listing changes or signs a new card, until they stop listening", async () => {
    const { home, identity } = setup();
    const heard = jest.fn();
    const stop = home.onCardChanged(heard);
    await home.put(listingOf({}));
    const afterPut = heard.mock.calls.length;
    expect(afterPut).toBeGreaterThan(0);
    await identity.rotate();
    await home.card();
    expect(heard.mock.calls.length).toBeGreaterThan(afterPut);
    stop();
    const stopped = heard.mock.calls.length;
    await home.put(listingOf({ listed: false }));
    expect(heard.mock.calls.length).toBe(stopped);
});

test("withdraws, signed for that platform, when the listing goes off; and when a person removes the platform", async () => {
    const { listedOn, home, identity, sent, added, stateOf } = setup();
    await home.put(listingOf({}));
    await added();
    await listedOn.tick();
    expect(sent.map(({ kind }) => kind)).toEqual(["announce"]);

    await home.put(listingOf({ listed: false }));
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "off" }]);
    await listedOn.tick();
    const withdrawal = sent[1];
    expect(withdrawal?.kind).toBe("withdraw");
    if (withdrawal?.kind === "withdraw") {
        const doc = await identity.document();
        expect(withdrawal.body.identity).toEqual(doc);
        expect(verifyListingStatement(withdrawal.body.statement, doc, { act: "withdraw", platform: OTHER, now: START })).toEqual({ ok: true });
    }
    await listedOn.tick();
    expect(sent).toHaveLength(2);
    expect(await listedOn.dueAt()).toBeUndefined();

    // Listed again, then removed here: withdrawn there, and gone once it hears.
    await home.put(listingOf({}));
    await listedOn.tick();
    expect(sent.map(({ kind }) => kind)).toEqual(["announce", "withdraw", "announce"]);
    expect(await listedOn.remove("API.other.example")).toMatchObject({ platforms: [{ platform: OTHER, state: "withdrawing" }] });
    expect(await listedOn.remove("api.nowhere.example")).toBeUndefined();
    await listedOn.tick();
    expect(sent.map(({ kind }) => kind)).toEqual(["announce", "withdraw", "announce", "withdraw"]);
    expect((await listedOn.view()).platforms).toEqual([]);
    expect(await listedOn.dueAt()).toBeUndefined();
});

test("a 404 while the consent is fresh is the pin still on its way; after, it says to attach again and waits six hours", async () => {
    const { listedOn, home, sent, clock, added, stateOf, answers } = setup();
    await home.put(listingOf({}));
    await added();
    const unpinned = { kind: "refused", status: 404, error: "no sandbox here is pinned to that identity" } as const;
    answers.announce.push(unpinned);
    await listedOn.tick();
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "announcing" }]);
    expect(await listedOn.dueAt()).toBe(START + BACKOFF_FLOOR_MS);
    clock.now += BACKOFF_FLOOR_MS;
    await listedOn.tick();
    expect(sent).toHaveLength(2);
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "listed" }]);

    // Removed on that platform since: the next announce is told so, and says what to do.
    clock.now += S2S_LISTING_STATEMENT_VALID_MAX_MS + ANNOUNCE_EVERY_MS;
    answers.announce.push(unpinned);
    await listedOn.tick();
    expect(await stateOf()).toEqual([
        { platform: OTHER, state: "failed", error: "api.other.example holds no sandbox pinned to this identity: attach it there again" },
    ]);
    expect(await listedOn.dueAt()).toBe(clock.now + REFUSED_RETRY_MS);

    // Attached there again: a fresh consent sends the card at once.
    await added();
    await listedOn.tick();
    expect(sent).toHaveLength(4);
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "listed" }]);

    // A platform that holds nothing of this sandbox's goes at once, with nothing to withdraw.
    answers.announce.push({ kind: "refused", status: 404, error: "gone" });
    await home.put(listingOf({ keywords: ["vat"] }));
    clock.now += S2S_LISTING_STATEMENT_VALID_MAX_MS;
    await listedOn.tick();
    expect(await listedOn.remove("api.other.example")).toMatchObject({ platforms: [] });
    await listedOn.tick();
    expect(sent.map(({ kind }) => kind)).not.toContain("withdraw");
});

test("backs off while a platform cannot be reached, keeps a refusal's words six hours, and a withdraw's 404 counts as heard", async () => {
    const { listedOn, home, sent, clock, added, stateOf, answers } = setup();
    await home.put(listingOf({}));
    await added();
    answers.announce.push({ kind: "unreachable", error: "connect ECONNREFUSED" }, { kind: "unreachable", error: "connect ECONNREFUSED" });
    await listedOn.tick();
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "failed", error: "api.other.example could not be reached: connect ECONNREFUSED" }]);
    clock.now += BACKOFF_FLOOR_MS - 1;
    await listedOn.tick();
    expect(sent).toHaveLength(1);
    clock.now += 1;
    await listedOn.tick();
    expect(sent).toHaveLength(2);
    // The second miss doubles the wait.
    expect(await listedOn.dueAt()).toBe(clock.now + 2 * BACKOFF_FLOOR_MS);
    clock.now += 2 * BACKOFF_FLOOR_MS;
    answers.announce.push({ kind: "refused", status: 403, error: "this card's address is not the one this sandbox was attached by" });
    await listedOn.tick();
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "failed", error: "this card's address is not the one this sandbox was attached by" }]);
    expect(await listedOn.dueAt()).toBe(clock.now + REFUSED_RETRY_MS);

    // Removed: the withdraw backs off too, until a 404 says nothing is held there.
    answers.withdraw.push({ kind: "refused", status: 503, error: "the platform is restarting" }, { kind: "refused", status: 404, error: "no such sandbox" });
    await listedOn.remove("api.other.example");
    await listedOn.tick();
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "withdrawing", error: "the platform is restarting" }]);
    expect(await listedOn.dueAt()).toBe(clock.now + BACKOFF_FLOOR_MS);
    clock.now += BACKOFF_FLOOR_MS;
    await listedOn.tick();
    expect((await listedOn.view()).platforms).toEqual([]);
});

test("re-adding a platform being withdrawn revives it", async () => {
    const { listedOn, home, sent, added, stateOf, answers } = setup();
    await home.put(listingOf({}));
    await added();
    await listedOn.tick();
    answers.withdraw.push({ kind: "unreachable", error: "timed out" });
    await listedOn.remove("api.other.example");
    await listedOn.tick();
    await added();
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "announcing" }]);
    await listedOn.tick();
    expect(sent.map(({ kind }) => kind)).toEqual(["announce", "withdraw", "announce"]);
    expect(await stateOf()).toEqual([{ platform: OTHER, state: "listed" }]);
});

test("arms no timer with no platform to keep up, and one while a platform has a card due", async () => {
    jest.useFakeTimers();
    try {
        const { listedOn, home, added } = setup();
        const stop = listedOn.start();
        await listedOn.tick();
        expect(jest.getTimerCount()).toBe(0);
        // Listed on another platform while not listed at all: nothing to keep up there either.
        await added();
        await listedOn.tick();
        expect(jest.getTimerCount()).toBe(0);
        await home.put(listingOf({}));
        await listedOn.tick();
        expect(jest.getTimerCount()).toBe(1);
        stop();
        expect(jest.getTimerCount()).toBe(0);
    } finally {
        jest.useRealTimers();
    }
});
