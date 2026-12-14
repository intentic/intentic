import { join } from "node:path";
import { resolveAddress, verifyDirectoryCard } from "@intentic/sandbox-contract/s2s";
import {
    S2sDirectoryCardSchema,
    S2sDirectoryResultsSchema,
    S2sListingViewSchema,
    S2sPairingAnswerSchema,
} from "@intentic/sandbox-contract/schemas/s2s";
import { verifyListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import { S2sListingConsentSchema, S2sListingPlatformsSchema } from "@intentic/sandbox-contract/schemas/s2s-listing";
import type { Caller } from "../../auth/auth.js";
import type { AskerDeps } from "../askers.js";
import { type S2sDaemon, s2sDaemon } from "../s2s.testing.js";
import { hostUrl, identityFetcher } from "../s2s-wiring.js";
import { createListing } from "./directory-listing.js";
import type { DirectoryPlatform, ListedPlatform } from "./directory-platform.js";
import { createDirectorySearch } from "./directory-search.js";
import { directoryRoutesOf } from "./directory.routes.js";
import type { S2sDirectory } from "./directory-slice.js";
import { createListedOn } from "./listed-on.js";

// The directory's routes on two sandboxes over HTTP, each its real identity and contacts on a port, the platform faked:
// ann lists itself and serves its card at GET /s2s/card; bob searches, and ann's card comes back confirmed against the
// identity ann's own address serves, with bob's contact at ann's address shown only to those who may use it.

const OWNER_A = "owner@ann.test";
const OWNER_B = "owner@bob.test";
const VIEWER_B = "viewer@bob.test";

let open: S2sDaemon[] = [];
afterEach(async () => {
    await Promise.all(open.map((made) => made.close()));
    open = [];
});

const askersOf = (roster: Readonly<Record<string, Caller>>): AskerDeps => ({
    peopleOf: () => [],
    ownerEmail: async () => Object.values(roster).find((caller) => caller.tier === "owner")?.email,
    tierOf: async (email) => roster[email]?.tier,
});

// The home platform every daemon here is announced to, and another it may also be listed on; neither is ever reached.
const HOME = "https://api.home.example";
const OTHER = "https://api.other.example";
const UNREACHED: ListedPlatform = {
    announce: async () => ({ kind: "unreachable", error: "not in this suite" }),
    withdraw: async () => ({ kind: "unreachable", error: "not in this suite" }),
};

// The directory a daemon serves, set once the daemon it is built over exists.
interface Built {
    directory?: S2sDirectory;
}

// A daemon serving the directory's routes over a directory built once it exists (its identity and contacts are its own).
const listedDaemon = async (name: string, roster: Readonly<Record<string, Caller>>, platform: DirectoryPlatform | undefined): Promise<S2sDaemon> => {
    const built: Built = {};
    const made = await s2sDaemon(name, {
        roster,
        routes: () => {
            const need = (): S2sDirectory => {
                if (built.directory === undefined) {
                    throw new Error(`${name}'s directory is not built yet`);
                }
                return built.directory;
            };
            return {
                "GET /s2s/card": async (c) => directoryRoutesOf(need(), askersOf(roster))["GET /s2s/card"](c),
                "GET /s2s/me/listing": async (c) => directoryRoutesOf(need(), askersOf(roster))["GET /s2s/me/listing"](c),
                "PUT /s2s/me/listing": async (c) => directoryRoutesOf(need(), askersOf(roster))["PUT /s2s/me/listing"](c),
                "GET /s2s/directory": async (c) => directoryRoutesOf(need(), askersOf(roster))["GET /s2s/directory"](c),
                "GET /s2s/me/listing/platforms": async (c) => directoryRoutesOf(need(), askersOf(roster))["GET /s2s/me/listing/platforms"](c),
                "POST /s2s/me/listing/platforms": async (c) => directoryRoutesOf(need(), askersOf(roster))["POST /s2s/me/listing/platforms"](c),
                "DELETE /s2s/me/listing/platforms/{host}": async (c) => directoryRoutesOf(need(), askersOf(roster))["DELETE /s2s/me/listing/platforms/{host}"](c),
            };
        },
    });
    open.push(made);
    const search = createDirectorySearch({
        identity: made.identity,
        platform,
        resolve: async (address) =>
            resolveAddress(address, { resolveTxt: async () => ({ kind: "missing" }), fetchIdentity: identityFetcher(fetch, hostUrl) }),
        hostProblem: () => undefined,
        contacts: made.s2s.contacts,
        trustedIssuers: async () => [],
        now: Date.now,
    });
    const listing = createListing({
        path: join(made.root, "history", "s2s", "listing.json"),
        identity: made.identity,
        platform,
        now: Date.now,
        logger: { warn: () => undefined },
    });
    const listedOn = createListedOn({
        path: join(made.root, "history", "s2s", "listed-on.json"),
        identity: made.identity,
        home: listing,
        homePlatform: HOME,
        platformRow: async () => "cmhomerow",
        directory: () => UNREACHED,
        hostProblem: () => undefined,
        now: Date.now,
        logger: { warn: () => undefined },
    });
    built.directory = { listing, listedOn, search: search.search };
    return made;
};

test("serves no card until listed, then the card it signed; and refuses a listing that does not read", async () => {
    const ann = await listedDaemon("ann", { [OWNER_A]: { email: OWNER_A, tier: "owner" } }, undefined);
    expect(await ann.http(undefined, "GET", "/s2s/card")).toEqual({ status: 404, body: { error: "this sandbox is not listed in a directory" } });
    expect(S2sListingViewSchema.parse((await ann.http(OWNER_A, "GET", "/s2s/me/listing")).body)).toMatchObject({
        card: null,
        directory: { state: "off" },
    });

    expect((await ann.http(OWNER_A, "PUT", "/s2s/me/listing", { listed: true, keywords: ["no\nline breaks"] })).status).toBe(400);
    const put = await ann.http(OWNER_A, "PUT", "/s2s/me/listing", {
        listed: true,
        description: "Answers tax questions",
        keywords: ["tax"],
        languages: ["en"],
    });
    expect(put.status).toBe(200);
    const view = S2sListingViewSchema.parse(put.body);
    expect(view).toMatchObject({ listing: { listed: true, offers: ["message"] }, directory: { state: "no-platform" } });

    const served = await ann.http(undefined, "GET", "/s2s/card");
    expect(served.status).toBe(200);
    const card = S2sDirectoryCardSchema.parse(served.body);
    expect(view.card).toEqual(card);
    expect(verifyDirectoryCard(card, await ann.identity().document(), { now: Date.now() })).toEqual({ ok: true });

    await ann.http(OWNER_A, "PUT", "/s2s/me/listing", { listed: false });
    expect((await ann.http(undefined, "GET", "/s2s/card")).status).toBe(404);
});

test("a search confirms a listed sandbox's card at its own address and shows the contact to whoever may use it", async () => {
    const ann = await listedDaemon("ann", { [OWNER_A]: { email: OWNER_A, tier: "owner" } }, undefined);
    await ann.http(OWNER_A, "PUT", "/s2s/me/listing", { listed: true, description: "Answers tax questions", keywords: ["tax"] });
    const card = S2sDirectoryCardSchema.parse((await ann.http(undefined, "GET", "/s2s/card")).body);
    const searched: unknown[] = [];
    const platform: DirectoryPlatform = {
        announce: async () => ({ kind: "unreachable", error: "unused" }),
        withdraw: async () => ({ kind: "unreachable", error: "unused" }),
        search: async (body) => {
            searched.push(body);
            return { kind: "ok", data: { entries: [{ card, listedAt: "2026-12-01T00:00:00Z" }] } };
        },
    };
    const roster = { [OWNER_B]: { email: OWNER_B, tier: "owner" }, [VIEWER_B]: { email: VIEWER_B, tier: "viewer" } } satisfies Record<string, Caller>;
    const bob = await listedDaemon("bob", roster, platform);

    expect((await bob.http(OWNER_B, "GET", "/s2s/directory?limit=99")).status).toBe(400);
    const first = S2sDirectoryResultsSchema.parse((await bob.http(OWNER_B, "GET", "/s2s/directory?q=tax&lang=en")).body);
    expect(searched).toEqual([{ query: "tax", lang: "en", limit: 11 }]);
    expect(first).toEqual({ hits: [{ card, confirmed: true, ownDomain: false, vouches: 0, trustedVouches: 0 }], dropped: 0 });

    // bob's owner pairs with ann: a sandbox-scoped contact, the owner's and maintainers' to use.
    const answered = await ann.http(OWNER_A, "POST", "/s2s/pairings", { document: await bob.identity().document(), scope: "sandbox", grants: {} });
    const answer = S2sPairingAnswerSchema.parse(answered.body);
    expect((await bob.http(OWNER_B, "POST", "/s2s/contacts/paired", { answer, scope: "sandbox", grants: {} })).status).toBe(200);
    const row = (await bob.s2s.contacts.list()).find((held) => held.address === ann.host);

    const owner = S2sDirectoryResultsSchema.parse((await bob.http(OWNER_B, "GET", "/s2s/directory?q=tax")).body);
    expect(owner.hits[0]?.contact).toEqual({ id: row?.id ?? "no row", state: "accepted" });
    const viewer = S2sDirectoryResultsSchema.parse((await bob.http(VIEWER_B, "GET", "/s2s/directory?q=tax")).body);
    expect(viewer.hits[0]).toMatchObject({ confirmed: true });
    expect(viewer.hits[0]?.contact).toBeUndefined();
});

test("a search on a daemon with no platform says there is no directory", async () => {
    const lone = await listedDaemon("lone", { [OWNER_A]: { email: OWNER_A, tier: "owner" } }, undefined);
    expect(await lone.http(OWNER_A, "GET", "/s2s/directory")).toEqual({
        status: 503,
        body: { error: "this sandbox has no platform, so no directory to search" },
    });
});

test("a consent names the signed-in person's account, never the body's; the home platform is refused, and removing lists it no more", async () => {
    const ann = await listedDaemon("ann", { [OWNER_A]: { email: OWNER_A, tier: "owner" } }, undefined);
    expect((await ann.http(OWNER_A, "POST", "/s2s/me/listing/platforms", { platform: `${OTHER}/api` })).status).toBe(400);
    expect(await ann.http(OWNER_A, "POST", "/s2s/me/listing/platforms", { platform: HOME })).toEqual({
        status: 409,
        body: { error: "api.home.example is this sandbox's home platform, which lists it through its own connect token: no consent is needed there" },
    });
    expect((await ann.http(undefined, "POST", "/s2s/me/listing/platforms", { platform: OTHER })).status).toBe(403);

    const asked = await ann.http(OWNER_A, "POST", "/s2s/me/listing/platforms", { platform: OTHER, account: "someone@else.test" });
    expect(asked.status).toBe(200);
    const { identity, consent } = S2sListingConsentSchema.parse(asked.body);
    expect(identity).toEqual(await ann.identity().document());
    expect(consent).toMatchObject({ act: "consent", platform: OTHER, account: OWNER_A });
    expect(verifyListingStatement(consent, identity, { act: "consent", platform: OTHER, account: OWNER_A, now: Date.now() })).toEqual({ ok: true });

    const listed = S2sListingPlatformsSchema.parse((await ann.http(OWNER_A, "GET", "/s2s/me/listing/platforms")).body);
    expect(listed).toEqual({ home: { platformId: "cmhomerow" }, platforms: [{ platform: OTHER, addedAt: expect.any(Number), state: "off" }] });

    expect((await ann.http(OWNER_A, "DELETE", "/s2s/me/listing/platforms/api.nowhere.example")).status).toBe(404);
    // Never announced there (the sandbox is not listed): nothing to withdraw, so it is gone at once.
    const removed = await ann.http(OWNER_A, "DELETE", "/s2s/me/listing/platforms/api.other.example");
    expect(removed).toEqual({ status: 200, body: { home: { platformId: "cmhomerow" }, platforms: [] } });
});
