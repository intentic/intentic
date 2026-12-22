import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { type ResolvedAddress, type S2sKeySetV2, signAttestation, signDirectoryCard, signIdentity } from "@intentic/sandbox-contract/s2s";
import type { S2sDirectoryCard, S2sDirectoryQuery, SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s";
import type { ContactRow } from "../contacts/contacts-store.js";
import { hostProblem } from "../s2s-wiring.js";
import type { DirectoryPlatform, PlatformOutcome } from "./directory-platform.js";
import { contactAt, createDirectorySearch, RESOLVE_CACHE_MS, SEARCH_CONCURRENCY } from "./directory-search.js";

// A search's checks with the platform and the network faked: each card the directory answers is held against the
// identity its own address serves. Contradicted cards are dropped and counted, unanswered addresses kept unconfirmed,
// this sandbox's own card left out, and each hit's contact cut to the ones the caller may use.

const START = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const QUERY: S2sDirectoryQuery = { limit: 10 };

interface Far {
    readonly keySet: S2sKeySetV2;
    readonly doc: SandboxIdentityV2;
    readonly card: S2sDirectoryCard;
}

const notary = keySetFor("notary");

const farSandbox = (name: string, options: { domain?: string; vouched?: boolean; cardBy?: S2sKeySetV2; cardSandbox?: string } = {}): Far => {
    const keySet = keySetFor(name);
    const host = `${name}.sandbox.example`;
    const attestations =
        options.vouched === true
            ? [
                  signAttestation(
                      {
                          issuer: { sandbox: "notary-sandbox", address: "notary.example", name: "notary" },
                          subject: { sandbox: `${name}-id`, address: host, fingerprint: keySet.fingerprint },
                          claims: { kind: "organisation" },
                          issuedAt: START,
                          validUntil: START + 30 * DAY,
                      },
                      notary,
                  ),
              ]
            : undefined;
    const doc = signIdentity(
        { sandbox: `${name}-id`, name, host, domains: options.domain === undefined ? [] : [options.domain], attestations, issuedAt: START },
        keySet,
    );
    const card = signDirectoryCard(
        {
            sandbox: options.cardSandbox ?? doc.sandbox,
            address: options.domain ?? host,
            name,
            description: `${name} answers questions`,
            keywords: ["tax"],
            languages: ["en"],
            offers: ["message"],
            seq: 1,
            issuedAt: START,
            validUntil: START + 7 * DAY,
        },
        options.cardBy ?? keySet,
    );
    return { keySet, doc, card };
};

const resolvedOf = (far: Far, txt = false): ResolvedAddress => ({
    ok: true,
    address: far.card.address,
    host: far.doc.host,
    document: far.doc,
    txt: txt ? { fingerprint: far.doc.fingerprint, host: far.doc.host } : undefined,
});

const rowFor = (far: Far, id: string, scope: ContactRow["scope"], state: ContactRow["state"] = "accepted"): ContactRow => ({
    id,
    address: far.doc.host,
    document: far.doc,
    scope,
    state,
    grants: { message: true, report: false, records: false, operate: false, wake: false },
    notices: [],
    origin: "request",
    createdAt: START,
    updatedAt: START,
});

const setup = (cards: readonly S2sDirectoryCard[], answers: Readonly<Record<string, ResolvedAddress>>, rows: readonly ContactRow[] = []) => {
    const me = farSandbox("me");
    const clock = { now: START + DAY };
    const resolved: string[] = [];
    const searched: unknown[] = [];
    let inFlight = 0;
    let most = 0;
    const platform: DirectoryPlatform = {
        announce: async () => ({ kind: "unreachable", error: "unused" }),
        withdraw: async () => ({ kind: "unreachable", error: "unused" }),
        search: async (body): Promise<PlatformOutcome<{ entries: { card: S2sDirectoryCard; listedAt: string }[] }>> => {
            searched.push(body);
            return { kind: "ok", data: { entries: [me.card, ...cards].map((card) => ({ card, listedAt: "2026-12-01T00:00:00Z" })) } };
        },
    };
    const search = createDirectorySearch({
        identity: () => ({ document: async () => me.doc }),
        platform,
        resolve: async (address) => {
            resolved.push(address);
            inFlight += 1;
            most = Math.max(most, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 5));
            inFlight -= 1;
            return answers[address] ?? { ok: false, code: "unreachable", message: `${address} did not answer: asleep` };
        },
        hostProblem: (host) => hostProblem(host, "sandbox.example"),
        contacts: { list: async () => rows },
        trustedIssuers: async () => [notary.fingerprint],
        now: () => clock.now,
    });
    return { search, clock, resolved, searched, most: () => most };
};

test("confirms a card its address's identity stands behind, leaves this sandbox's own out, and counts its vouches", async () => {
    const ann = farSandbox("ann", { vouched: true });
    const { search, searched } = setup([ann.card], { [ann.card.address]: resolvedOf(ann) });
    const outcome = await search.search({ q: "tax", limit: 5 }, () => true);
    expect(searched).toEqual([{ query: "tax", limit: 6 }]);
    expect(outcome).toEqual({
        kind: "ok",
        results: { hits: [{ card: ann.card, confirmed: true, ownDomain: false, vouches: 1, trustedVouches: 1 }], dropped: 0 },
    });
});

test("drops and counts a card its address contradicts: another key, another sandbox, or an address that does not resolve to it", async () => {
    const ann = farSandbox("ann");
    const forged = farSandbox("bob", { cardBy: keySetFor("mallory") });
    const renamed = farSandbox("cid", { cardSandbox: "someone-else" });
    const lying = farSandbox("dee");
    const { search } = setup([ann.card, forged.card, renamed.card, lying.card], {
        [ann.card.address]: resolvedOf(ann),
        [forged.card.address]: resolvedOf(forged),
        [renamed.card.address]: resolvedOf(renamed),
        [lying.card.address]: { ok: false, code: "fingerprint", message: "it serves another key" },
    });
    const outcome = await search.search(QUERY, () => true);
    expect(outcome.kind === "ok" && outcome.results.hits.map((hit) => hit.card.name)).toEqual(["ann"]);
    expect(outcome.kind === "ok" && outcome.results.dropped).toBe(3);
});

test("keeps a card whose address did not answer, unconfirmed with why, and drops one naming a private host", async () => {
    const asleep = farSandbox("eve");
    const local = { ...farSandbox("fay").card, address: "127.0.0.1:8080" };
    const { search, resolved } = setup([asleep.card, local], {});
    const outcome = await search.search(QUERY, () => true);
    expect(outcome).toEqual({
        kind: "ok",
        results: {
            hits: [
                {
                    card: asleep.card,
                    confirmed: false,
                    problem: `${asleep.card.address} did not answer: asleep`,
                    ownDomain: false,
                    vouches: 0,
                    trustedVouches: 0,
                },
            ],
            dropped: 1,
        },
    });
    expect(resolved).toEqual([asleep.card.address]);
});

test("says an own domain is one when its TXT record named the key, and not for a platform host", async () => {
    const gus = farSandbox("gus", { domain: "gus.example.org" });
    const { search } = setup([gus.card], { "gus.example.org": resolvedOf(gus, true) });
    const outcome = await search.search(QUERY, () => true);
    expect(outcome.kind === "ok" && outcome.results.hits[0]).toMatchObject({ confirmed: true, ownDomain: true });
});

test("names the caller's existing contact by its key, wherever it was last found, and only one the caller may use", async () => {
    const hal = farSandbox("hal", { domain: "hal.example.org" });
    const rows = [
        rowFor(hal, "c-person", { kind: "person", person: "pat@example.com" }),
        rowFor(hal, "c-sandbox", { kind: "sandbox" }, "pending-out"),
    ];
    const { search } = setup([hal.card], { "hal.example.org": resolvedOf(hal, true) }, rows);
    const maintainer = await search.search(QUERY, (row) => row.scope.kind === "sandbox");
    expect(maintainer.kind === "ok" && maintainer.results.hits[0]?.contact).toEqual({ id: "c-sandbox", state: "pending-out" });
    const nobody = await search.search(QUERY, () => false);
    expect(nobody.kind === "ok" && nobody.results.hits[0]?.contact).toBeUndefined();
    // An accepted one before the rest, at whatever address its key is found now.
    const key = { fingerprint: hal.doc.fingerprint };
    expect(contactAt(rows, { address: "hal-moved.example", key, served: true }, () => true)).toEqual({ id: "c-person", state: "accepted" });
    // Another key at its address is another sandbox once it answered there; a card alone, nothing having answered, may be either.
    const other = { fingerprint: farSandbox("other").doc.fingerprint };
    expect(contactAt(rows, { address: hal.doc.host, key: other, served: true }, () => true)).toBeUndefined();
    expect(contactAt(rows, { address: hal.doc.host, key: other, served: false }, () => true)).toEqual({ id: "c-person", state: "accepted" });
    expect(contactAt(rows, { address: "other.example", key: other, served: false }, () => true)).toBeUndefined();
});

test("reuses an address's resolution for five minutes, and checks at most four cards at once", async () => {
    const many = ["ivy", "jay", "kim", "lee", "max", "ned"].map((name) => farSandbox(name));
    const { search, resolved, clock, most } = setup(
        many.map((far) => far.card),
        Object.fromEntries(many.map((far) => [far.card.address, resolvedOf(far)])),
    );
    await search.search(QUERY, () => true);
    expect(resolved).toHaveLength(6);
    expect(most()).toBeLessThanOrEqual(SEARCH_CONCURRENCY);
    expect(most()).toBeGreaterThan(1);
    await search.search(QUERY, () => true);
    expect(resolved).toHaveLength(6);
    clock.now += RESOLVE_CACHE_MS;
    await search.search(QUERY, () => true);
    expect(resolved).toHaveLength(12);
});

test("answers that there is no directory when the daemon has no platform, and passes a platform's refusal on", async () => {
    const without = createDirectorySearch({
        identity: () => ({ document: async () => farSandbox("me").doc }),
        platform: undefined,
        resolve: async () => ({ ok: false, code: "unreachable", message: "unused" }),
        hostProblem: () => undefined,
        contacts: { list: async () => [] },
        trustedIssuers: async () => [],
        now: () => START,
    });
    expect(await without.search(QUERY, () => true)).toEqual({ kind: "no-platform" });
    const refusing = createDirectorySearch({
        identity: () => ({ document: async () => farSandbox("me").doc }),
        platform: {
            announce: async () => ({ kind: "unreachable", error: "unused" }),
            withdraw: async () => ({ kind: "unreachable", error: "unused" }),
            search: async () => ({ kind: "refused", status: 429, error: "too many searches" }),
        },
        resolve: async () => ({ ok: false, code: "unreachable", message: "unused" }),
        hostProblem: () => undefined,
        contacts: { list: async () => [] },
        trustedIssuers: async () => [],
        now: () => START,
    });
    expect(await refusing.search(QUERY, () => true)).toEqual({ kind: "refused", status: 429, error: "too many searches" });
});
