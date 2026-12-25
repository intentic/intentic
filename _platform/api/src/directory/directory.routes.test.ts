import { createHash } from "node:crypto";
import { DirectorySearchAnswerSchema } from "@intentic/api-contract/ingress";
import { canonicalBytes, s2sSign, signDirectoryCard, signIdentity, type S2sKeySetV2 } from "@intentic/sandbox-contract/s2s";
import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import type { S2sDirectoryCard } from "@intentic/sandbox-contract/schemas/s2s-directory";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s-identity";
import { Hono } from "hono";
import { type Logger, pino } from "pino";
import { z } from "zod";
import { DAY_MS, HOUR_MS } from "../durations.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { memoryAllowances } from "../testing.js";
import { adminDirectory, setDirectoryHidden } from "../admin/admin-directory.js";
import { DIRECTORY_ANNOUNCES_PER_HOUR, directoryHttpRoutes } from "./directory.routes.js";
import { sweepLapsedListings } from "./directory-retention.js";

// The directory keeps only a card that verifies against an identity document that is the announcing sandbox's own, and
// a search shows only current, shown cards of other sandboxes. Real signed cards and documents throughout: the platform's
// whole job here is checking them.

const logger: Logger = pino({ level: `silent` });
const START = new Date(`2026-12-01T12:00:00Z`).getTime();

const digestOf = (token: string) => createHash(`sha256`).update(token).digest(`hex`);

interface Box {
    readonly id: string;
    readonly tunnelId: string;
    readonly name: string;
    readonly daemonUrl: string | null;
    readonly token: string;
    readonly ownerEmail: string;
    readonly ownerId: string;
}
const box = (id: string, tunnelId: string, name: string, daemonUrl: string | null = `https://sandbox-${tunnelId}.sbx.test`, ownerId = `owner-${id}`): Box => ({
    id,
    tunnelId,
    name,
    daemonUrl,
    token: `tok-${id}`,
    ownerEmail: `${id}@example.com`,
    ownerId,
});
const BOXES = [
    box(`s1`, `aaaaaaaaaaaa`, `ops`),
    box(`s2`, `bbbbbbbbbbbb`, `invoices`),
    box(`s3`, `cccccccccccc`, `fresh`, null),
    box(`s4`, `dddddddddddd`, `translator`),
    box(`s5`, `eeeeeeeeeeee`, `quiet`),
    // Two people's own sandboxes, and one owner's three projects.
    box(`p1`, `111111111111`, `Marta`),
    box(`p2`, `222222222222`, `Jan`),
    box(`f1`, `333333333333`, `fleet one`, undefined, `owner-fleet`),
    box(`f2`, `444444444444`, `fleet two`, undefined, `owner-fleet`),
    box(`f3`, `555555555555`, `fleet three`, undefined, `owner-fleet`),
];
const byId = (id: string): Box => {
    const found = BOXES.find((row) => row.id === id);
    if (found === undefined) {
        throw new Error(`no fixture sandbox ${id}`);
    }
    return found;
};
const hostOf = (row: Box) => `sandbox-${row.tunnelId}.sbx.test`;

// One key set per sandbox, made once: an ML-DSA key set takes a moment.
const KEYS = new Map<string, S2sKeySetV2>();
const keysOf = (name: string): S2sKeySetV2 => {
    const held = KEYS.get(name) ?? keySetFor(name);
    KEYS.set(name, held);
    return held;
};

const identityOf = (row: Box, keys = keysOf(row.id), facts: { sandbox?: string; host?: string } = {}): SandboxIdentityV2 =>
    signIdentity({ sandbox: facts.sandbox ?? row.tunnelId, name: row.name, host: facts.host ?? hostOf(row), domains: [], issuedAt: START - DAY_MS }, keys);

interface CardFacts {
    readonly name?: string;
    readonly description?: string;
    readonly keywords?: string[];
    readonly languages?: string[];
    readonly offers?: S2sDirectoryCard[`offers`];
    readonly personal?: boolean;
    readonly seq?: number;
    readonly issuedAt?: number;
    readonly validUntil?: number;
}
const cardOf = (row: Box, facts: CardFacts = {}, keys = keysOf(row.id)): S2sDirectoryCard =>
    signDirectoryCard(
        {
            sandbox: row.tunnelId,
            address: hostOf(row),
            name: facts.name ?? row.name,
            description: facts.description ?? ``,
            keywords: facts.keywords ?? [],
            languages: facts.languages ?? [`en`],
            offers: facts.offers ?? [`message`],
            personal: facts.personal ?? false,
            seq: facts.seq ?? 1,
            issuedAt: facts.issuedAt ?? START,
            validUntil: facts.validUntil ?? START + 3 * DAY_MS,
        },
        keys,
    );

interface Listing extends Record<string, unknown> {
    readonly sandboxId: string;
    card: unknown;
}

const AnswerSchema = z.record(z.string(), z.unknown());

const directory = () => {
    let now = START;
    const rows: Listing[] = [];
    const clock = () => new Date(now);
    const { prisma } = memoryDb({
        directoryListing: memoryTable(rows, {
            uniques: [[`sandboxId`]],
            defaults: () => ({ listedAt: clock(), hiddenAt: null, hiddenReason: null }),
            relations: { sandbox: (row) => ({ ...byId(row.sandboxId), owner: { email: byId(row.sandboxId).ownerEmail } }) },
            now: clock,
            touch: true,
        }),
        sandbox: memoryTable(BOXES.map((row) => ({ ...row, tokenDigest: digestOf(row.token) }))),
    });
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    host.route(`/directory`, directoryHttpRoutes({ prisma, platform: `https://api.platform.test`, allowances: memoryAllowances(), now: () => new Date(now) }));
    const call = async (path: string, token: string | undefined, body?: unknown) => {
        const headers = new Headers({ "content-type": `application/json` });
        if (token !== undefined) {
            headers.set(`x-intentic-connect`, token);
        }
        const response = await host.request(`/directory/${path}`, { method: `POST`, headers, body: JSON.stringify(body ?? {}) });
        return { status: response.status, body: AnswerSchema.parse(await response.json()) };
    };
    const announce = (row: Box, card = cardOf(row), identity = identityOf(row)) => call(`announce`, row.token, { card, identity });
    const search = async (row: Box, body: Record<string, unknown> = {}) => {
        const answer = await call(`search`, row.token, body);
        expect(answer.status).toBe(200);
        return DirectorySearchAnswerSchema.parse(answer.body).entries.map((entry) => entry.card.name);
    };
    return {
        call,
        announce,
        search,
        prisma,
        rows,
        listing: (id: string) => rows.find((row) => row.sandboxId === id),
        advance: (ms: number) => {
            now += ms;
        },
    };
};

describe(`directory announce`, () => {
    it(`keeps a card that verifies against the sandbox's own identity document, and copies what a search reads beside it`, async () => {
        const dir = directory();
        const answer = await dir.announce(byId(`s1`), cardOf(byId(`s1`), { keywords: [`Invoices`, `PDF`], languages: [`en-GB`, `pl`] }));
        expect(answer).toEqual({ status: 200, body: { state: `listed`, seq: 1, validUntil: START + 3 * DAY_MS } });
        expect(dir.listing(`s1`)).toMatchObject({ address: hostOf(byId(`s1`)), keywords: [`invoices`, `pdf`], languages: [`en-gb`, `en`, `pl`], offers: [`message`] });
    });

    it(`refuses an unknown token with 404 and a body that is no card and document with 400`, async () => {
        const dir = directory();
        expect((await dir.call(`announce`, `tok-nobody`, { card: cardOf(byId(`s1`)), identity: identityOf(byId(`s1`)) })).status).toBe(404);
        expect((await dir.call(`announce`, undefined, {})).status).toBe(404);
        expect(await dir.call(`announce`, byId(`s1`).token, { card: { name: `x` } })).toMatchObject({ status: 400 });
    });

    it(`keeps no card it cannot check, and says why`, async () => {
        const s1 = byId(`s1`);
        const intruder = keysOf(`intruder`);
        const { sig: _sig, ...unsigned } = identityOf(s1);
        const later = { ...unsigned, protocols: [`s2s/9`] };
        // Signed properly, but naming only a protocol this build does not speak.
        const elsewhere = { ...later, sig: s2sSign(`identity`, canonicalBytes(later), keysOf(`s1`)) };
        const refusals: [Box, S2sDirectoryCard, SandboxIdentityV2, number, string][] = [
            [s1, cardOf(s1), { ...identityOf(s1), name: `someone else` }, 400, `does not verify`],
            [s1, cardOf(s1), elsewhere, 400, `s2s/2`],
            [byId(`s2`), cardOf(s1), identityOf(s1), 403, `not this sandbox's (bbbbbbbbbbbb)`],
            [s1, cardOf(s1), identityOf(s1, keysOf(`s1`), { host: `elsewhere.example` }), 403, `host elsewhere.example`],
            [byId(`s3`), cardOf(byId(`s3`)), identityOf(byId(`s3`)), 409, `address`],
            [s1, cardOf(s1, {}, intruder), identityOf(s1), 400, `not its sandbox's current key`],
            [s1, cardOf(s1, { issuedAt: START - 2 * DAY_MS, validUntil: START - DAY_MS }), identityOf(s1), 400, `lapsed`],
        ];
        const dir = directory();
        for (const [caller, card, identity, status, reason] of refusals) {
            expect(await dir.announce(caller, card, identity)).toMatchObject({ status, body: { error: expect.stringContaining(reason) } });
        }
        expect(dir.rows).toEqual([]);
    });

    it(`refuses a lower seq as stale, replaces on an equal or higher one, and keeps listedAt`, async () => {
        const dir = directory();
        const s1 = byId(`s1`);
        expect((await dir.announce(s1, cardOf(s1, { seq: 5 }))).status).toBe(200);
        dir.advance(HOUR_MS);
        expect(await dir.announce(s1, cardOf(s1, { seq: 4 }))).toMatchObject({ status: 409, body: { error: expect.stringContaining(`stale`) } });
        expect((await dir.announce(s1, cardOf(s1, { seq: 5, description: `again` }))).status).toBe(200);
        expect(await dir.announce(s1, cardOf(s1, { seq: 6, name: `renamed` }))).toMatchObject({ status: 200, body: { seq: 6 } });
        expect(dir.listing(`s1`)).toMatchObject({ seq: 6, name: `renamed`, listedAt: new Date(START) });
    });

    it(`keeps a hidden card hidden across a re-announce, and answers that it is`, async () => {
        const dir = directory();
        const s1 = byId(`s1`);
        await dir.announce(s1);
        expect(await setDirectoryHidden(dir.prisma, `s1`, { reason: `spam` }, new Date(START))).toMatchObject({ ok: true });
        expect(await dir.announce(s1, cardOf(s1, { seq: 2 }))).toMatchObject({ status: 200, body: { state: `hidden`, seq: 2 } });
        expect(dir.listing(`s1`)).toMatchObject({ hiddenAt: new Date(START), hiddenReason: `spam` });
        expect(await dir.search(byId(`s2`))).toEqual([]);
        expect(await setDirectoryHidden(dir.prisma, `s1`, undefined)).toMatchObject({ ok: true });
        expect(await dir.search(byId(`s2`))).toEqual([`ops`]);
    });

    it(`allows ${DIRECTORY_ANNOUNCES_PER_HOUR} announces an hour per sandbox, then 429 until the hour ends`, async () => {
        const dir = directory();
        const s1 = byId(`s1`);
        const card = cardOf(s1);
        for (let index = 0; index < DIRECTORY_ANNOUNCES_PER_HOUR; index += 1) {
            expect((await dir.announce(s1, card)).status).toBe(200);
        }
        expect(await dir.announce(s1, card)).toMatchObject({ status: 429, body: { error: expect.stringContaining(`in the last hour`) } });
        expect((await dir.announce(byId(`s2`))).status).toBe(200);
        dir.advance(HOUR_MS);
        expect((await dir.announce(s1, card)).status).toBe(200);
    });
});

describe(`directory withdraw`, () => {
    it(`drops the caller's card, and answers ok whether or not it had one`, async () => {
        const dir = directory();
        await dir.announce(byId(`s1`));
        expect(await dir.call(`withdraw`, byId(`s1`).token)).toEqual({ status: 200, body: { ok: true } });
        expect(dir.rows).toEqual([]);
        expect(await dir.call(`withdraw`, byId(`s1`).token)).toEqual({ status: 200, body: { ok: true } });
        expect((await dir.call(`withdraw`, `tok-nobody`)).status).toBe(404);
    });
});

describe(`directory search`, () => {
    const listed = async () => {
        const dir = directory();
        await dir.announce(byId(`s1`), cardOf(byId(`s1`), { description: `Runs the invoices pipeline`, keywords: [`ops`], offers: [`message`, `task`] }));
        dir.advance(1000);
        await dir.announce(byId(`s2`), cardOf(byId(`s2`), { description: `Reads and files invoices`, keywords: [`PDF`, `billing`], languages: [`en-GB`] }));
        dir.advance(1000);
        const translator = cardOf(byId(`s4`), { description: `Translates anything`, keywords: [`invoices`], languages: [`pl`, `de-AT`] });
        await dir.announce(byId(`s4`), translator);
        dir.advance(1000);
        return { ...dir, translator };
    };

    it(`answers the newest cards first with no filter, never the caller's own, and honours the limit`, async () => {
        const dir = await listed();
        expect(await dir.search(byId(`s5`))).toEqual([`translator`, `invoices`, `ops`]);
        expect(await dir.search(byId(`s1`))).toEqual([`translator`, `invoices`]);
        expect(await dir.search(byId(`s5`), { limit: 2 })).toEqual([`translator`, `invoices`]);
        const answer = await dir.call(`search`, byId(`s5`).token, { limit: 1 });
        // The card as the sandbox signed it, unknown fields and signature untouched.
        expect(answer.body[`entries`]).toEqual([{ card: dir.translator, listedAt: new Date(START + 2000).toISOString() }]);
    });

    it(`answers who there is with no words: people's own in turn with the rest, one per owner before anyone's second, never the asker's owner's`, async () => {
        const dir = directory();
        const announced: [string, CardFacts][] = [
            [`p1`, { personal: true }],
            [`s2`, {}],
            [`p2`, { personal: true }],
            [`f1`, {}],
            [`f2`, {}],
            [`f3`, { description: `Moves parcels` }],
        ];
        for (const [id, facts] of announced) {
            await dir.announce(byId(id), cardOf(byId(id), facts));
            dir.advance(1000);
        }
        expect(await dir.search(byId(`s5`))).toEqual([`Jan`, `fleet three`, `Marta`, `invoices`, `fleet two`, `fleet one`]);
        expect(await dir.search(byId(`s5`), { limit: 3 })).toEqual([`Jan`, `fleet three`, `Marta`]);
        // Its owner's other sandboxes are found by words alone.
        expect(await dir.search(byId(`f1`))).toEqual([`Jan`, `invoices`, `Marta`]);
        expect(await dir.search(byId(`f1`), { query: `parcels` })).toEqual([`fleet three`]);
    });

    it(`matches a query in the name, the description or a keyword, case-insensitively, with name matches first`, async () => {
        const dir = await listed();
        expect(await dir.search(byId(`s5`), { query: `INVOICES` })).toEqual([`invoices`, `translator`, `ops`]);
        expect(await dir.search(byId(`s5`), { query: `pdf` })).toEqual([`invoices`]);
        expect(await dir.search(byId(`s5`), { query: `files invoices` })).toEqual([`invoices`]);
        expect(await dir.search(byId(`s5`), { query: `nothing like it` })).toEqual([]);
        expect(await dir.search(byId(`s5`), { query: `invoices`, limit: 2 })).toEqual([`invoices`, `translator`]);
    });

    it(`filters by keyword case-insensitively, by language exactly or by primary subtag, and by offer`, async () => {
        const dir = await listed();
        expect(await dir.search(byId(`s5`), { keyword: `Billing` })).toEqual([`invoices`]);
        expect(await dir.search(byId(`s5`), { lang: `en` })).toEqual([`invoices`, `ops`]);
        expect(await dir.search(byId(`s5`), { lang: `en-GB` })).toEqual([`invoices`]);
        expect(await dir.search(byId(`s5`), { lang: `de` })).toEqual([`translator`]);
        expect(await dir.search(byId(`s5`), { offer: `task` })).toEqual([`ops`]);
        expect(await dir.search(byId(`s5`), { lang: `en`, query: `invoices`, offer: `message` })).toEqual([`invoices`, `ops`]);
    });

    it(`finds the card of one key by its fingerprint, its owner's included, and nothing for a key no card is under`, async () => {
        const dir = await listed();
        await dir.announce(byId(`f1`), cardOf(byId(`f1`)));
        expect(await dir.search(byId(`s5`), { fingerprint: keysOf(`s2`).fingerprint })).toEqual([`invoices`]);
        expect(await dir.search(byId(`f2`), { fingerprint: keysOf(`f1`).fingerprint, limit: 1 })).toEqual([`fleet one`]);
        expect(await dir.search(byId(`s5`), { fingerprint: keysOf(`f3`).fingerprint })).toEqual([]);
        expect((await dir.call(`search`, byId(`s5`).token, { fingerprint: `not a key` })).status).toBe(400);
    });

    it(`leaves out lapsed and hidden cards, and a row that no longer reads as a card`, async () => {
        const dir = await listed();
        await setDirectoryHidden(dir.prisma, `s2`, { reason: `impersonation` });
        const s4 = dir.listing(`s4`);
        expect(s4).toMatchObject({ sandboxId: `s4` });
        Object.assign(s4 ?? {}, { card: { name: `not a card` } });
        expect(await dir.search(byId(`s5`))).toEqual([`ops`]);
        dir.advance(3 * DAY_MS);
        expect(await dir.search(byId(`s5`))).toEqual([]);
    });

    it(`refuses an unknown token with 404 and a search that does not read with 400`, async () => {
        const dir = await listed();
        expect((await dir.call(`search`, `tok-nobody`, {})).status).toBe(404);
        expect((await dir.call(`search`, byId(`s5`).token, { limit: 500 })).status).toBe(400);
    });
});

describe(`directory moderation and retention`, () => {
    it(`lists every listing with its sandbox and owner, narrowed by state and query`, async () => {
        const dir = directory();
        await dir.announce(byId(`s1`));
        dir.advance(1000);
        await dir.announce(byId(`s2`));
        await setDirectoryHidden(dir.prisma, `s2`, { reason: `spam` }, new Date(START));
        const now = new Date(START + 2000);
        const all = await adminDirectory(dir.prisma, { state: `all`, limit: 100 }, now);
        expect(all.total).toBe(2);
        expect(all.listings.map((row) => [row.sandboxName, row.ownerEmail, row.hiddenReason, row.lapsed])).toEqual([
            [`invoices`, `s2@example.com`, `spam`, false],
            [`ops`, `s1@example.com`, null, false],
        ]);
        expect((await adminDirectory(dir.prisma, { state: `hidden`, limit: 100 }, now)).listings.map((row) => row.sandboxId)).toEqual([`s2`]);
        expect((await adminDirectory(dir.prisma, { state: `listed`, limit: 100 }, now)).listings.map((row) => row.sandboxId)).toEqual([`s1`]);
        expect((await adminDirectory(dir.prisma, { state: `all`, query: `S1@EXAMPLE`, limit: 100 }, now)).listings.map((row) => row.sandboxId)).toEqual([`s1`]);
        expect((await adminDirectory(dir.prisma, { state: `lapsed`, limit: 100 }, new Date(START + 4 * DAY_MS))).total).toBe(2);
        expect(await setDirectoryHidden(dir.prisma, `s5`, { reason: `spam` })).toMatchObject({ ok: false });
    });

    it(`sweeps a listing 30 days after its card lapsed, not before`, async () => {
        const dir = directory();
        await dir.announce(byId(`s1`));
        const lapsedAt = START + 3 * DAY_MS;
        expect(await sweepLapsedListings(dir.prisma, new Date(lapsedAt + 29 * DAY_MS))).toEqual({ count: 0 });
        expect(await sweepLapsedListings(dir.prisma, new Date(lapsedAt + 31 * DAY_MS))).toEqual({ count: 1 });
    });
});
