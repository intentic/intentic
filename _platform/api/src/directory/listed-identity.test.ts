import type { PrismaClient } from "@intentic/prisma";
import { type ListingStatementInput, signListingStatement } from "@intentic/sandbox-contract/protocol/s2s/listing-statement";
import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { signDirectoryCard, signIdentity, vouchFor, type S2sKeySetV2 } from "@intentic/sandbox-contract/s2s";
import type { S2sDirectoryCard } from "@intentic/sandbox-contract/schemas/s2s-directory";
import type { SandboxIdentityV2 } from "@intentic/sandbox-contract/schemas/s2s-identity";
import type { S2sListingAct, S2sListingStatement } from "@intentic/sandbox-contract/schemas/s2s-listing";
import { call, ORPCError } from "@orpc/server";
import { Hono } from "hono";
import { type Logger, pino } from "pino";
import { z } from "zod";
import type { OrpcContext } from "../context.js";
import { DAY_MS, HOUR_MS } from "../durations.js";
import { memoryAllowances, testIngressConfig } from "../testing.js";
import { sandboxRoutes } from "../sandbox/sandbox.routes.js";
import { directoryHttpRoutes } from "./directory.routes.js";

// A sandbox whose home is another platform, attached here by its address: its owner pins the row to its identity on its
// signed consent (sandbox.pinIdentity), and the directory then takes its card with no connect token, held to that key,
// the row's address and the document's own rotation. Real signed documents, consents and cards throughout.

const logger: Logger = pino({ level: `silent` });
const PLATFORM = `https://api.platform.test`;
const OWNER = { id: `u1`, email: `Owner@Example.com`, name: `Owner`, image: null, emailVerified: true };
const MINUTE = 60_000;

// The sandbox listed here: its id is its home platform's tunnel id, which no row here has.
const DEV = { sandbox: `82789f4106b4`, name: `dev`, host: `dev.example.com` };

const KEYS = new Map<string, S2sKeySetV2>();
const keysOf = (name: string): S2sKeySetV2 => {
    const held = KEYS.get(name) ?? keySetFor(`listed ${name}`);
    KEYS.set(name, held);
    return held;
};

const identityOf = (keys = keysOf(`dev`), facts: Partial<typeof DEV> = {}, prev?: SandboxIdentityV2[`prev`]): SandboxIdentityV2 =>
    signIdentity({ ...DEV, ...facts, domains: [], issuedAt: Date.now() - DAY_MS }, keys, prev);

// A consent names the account it is for, the session's email in another spelling; a withdrawal names none.
const statementOf = (act: S2sListingAct, keys = keysOf(`dev`), facts: { sandbox?: string; platform?: string; account?: string } = {}): S2sListingStatement => {
    const input: ListingStatementInput = {
        act,
        sandbox: facts.sandbox ?? DEV.sandbox,
        platform: facts.platform ?? PLATFORM,
        issuedAt: Date.now(),
        validUntil: Date.now() + 10 * MINUTE,
    };
    if (act === `consent`) {
        input.account = facts.account ?? `owner@example.com`;
    }
    return signListingStatement(input, keys);
};

const cardOf = (keys = keysOf(`dev`), facts: { seq?: number; address?: string; sandbox?: string } = {}): S2sDirectoryCard =>
    signDirectoryCard(
        {
            sandbox: facts.sandbox ?? DEV.sandbox,
            address: facts.address ?? DEV.host,
            name: DEV.name,
            description: `the platform, in development`,
            keywords: [],
            languages: [`en`],
            offers: [`message`],
            seq: facts.seq ?? 1,
            issuedAt: Date.now(),
            validUntil: Date.now() + DAY_MS,
        },
        keys,
    );

/* THE SANDBOX AND LISTING TABLES IN MEMORY, with the slice of Prisma's API pinning and the listed doors call: equality,
 * `in` and `not`, and the unique pinned key, which a write that would break it throws on as Postgres would. */
type Row = Record<string, unknown> & { id: string };
const isOperators = (condition: unknown): condition is Record<string, unknown> =>
    condition !== null && Object.getPrototypeOf(condition) === Object.prototype;
const fieldMatches = (value: unknown, condition: unknown): boolean =>
    isOperators(condition)
        ? Object.entries(condition).every(([op, operand]) => {
              if (op === `in`) {
                  return Array.isArray(operand) && operand.includes(value);
              }
              if (op === `not`) {
                  return value !== operand;
              }
              throw new Error(`the fake has no operator ${op}`);
          })
        : value === condition;
const matches = (row: Row, where: Record<string, unknown> = {}) => Object.entries(where).every(([key, condition]) => fieldMatches(row[key], condition));
const picked = (row: Row, select?: Record<string, unknown>) => (select === undefined ? row : Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])));

const sandboxRow = (id: string, tunnelId: string, daemonUrl: string | null, ownerId = OWNER.id): Row => ({
    id,
    ownerId,
    name: id,
    image: null,
    token: `tok-${id}`,
    tunnelId,
    daemonUrl,
    lastSeenAt: null,
    setupCodeClaimedAt: null,
    setupReport: null,
    bootReport: null,
    announceRefusal: null,
    removedAt: null,
    removedBy: null,
    listedSandbox: null,
    listedKey: null,
});

const fakePrisma = () => {
    const sandboxes = new Map<string, Row>(
        [
            sandboxRow(`r1`, `111111111111`, `https://dev.example.com`),
            sandboxRow(`r2`, `222222222222`, `https://dev.example.com/`),
            sandboxRow(`home`, `333333333333`, `https://home.example.com`),
            sandboxRow(`other`, `444444444444`, `https://other.example.com`),
            sandboxRow(`bare`, `555555555555`, null),
            sandboxRow(`theirs`, `666666666666`, `https://dev.example.com`, `u2`),
        ].map((row) => [row.id, row]),
    );
    const listings = new Map<string, Row>();
    const write = (row: Row, data: Record<string, unknown>) => {
        const next = { ...row, ...data };
        if (next[`listedKey`] !== null && [...sandboxes.values()].some((held) => held.id !== row.id && held[`listedKey`] === next[`listedKey`])) {
            throw new Error(`unique constraint failed on listedKey`);
        }
        sandboxes.set(row.id, next);
        return next;
    };
    const one = (where: Record<string, unknown>) => [...sandboxes.values()].find((row) => matches(row, where));
    const sandbox = {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => one(where) ?? null,
        findUnique: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
            const row = one(where);
            return row === undefined ? null : picked(row, select);
        },
        findUniqueOrThrow: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
            const row = one(where);
            if (row === undefined) {
                throw new Error(`no sandbox ${JSON.stringify(where)}`);
            }
            return picked(row, select);
        },
        findMany: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) =>
            [...sandboxes.values()].filter((row) => matches(row, where)).map((row) => picked(row, select)),
        update: async ({ where, data, include }: { where: { id: string }; data: Record<string, unknown>; include?: unknown }) => {
            const row = sandboxes.get(where.id);
            if (row === undefined) {
                throw new Error(`no sandbox ${where.id}`);
            }
            const next = write(row, data);
            return include === undefined ? next : { ...next, hosted: null };
        },
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
            const hit = [...sandboxes.values()].filter((row) => matches(row, where));
            for (const row of hit) {
                write(row, data);
            }
            return { count: hit.length };
        },
    };
    const directoryListing = {
        findUnique: async ({ where, select }: { where: { sandboxId: string }; select?: Record<string, unknown> }) => {
            const row = listings.get(where.sandboxId);
            return row === undefined ? null : picked(row, select);
        },
        upsert: async ({ where, create, update, select }: { where: { sandboxId: string }; create: Record<string, unknown>; update: Record<string, unknown>; select?: Record<string, unknown> }) => {
            const held = listings.get(where.sandboxId);
            const row: Row = held === undefined ? { id: where.sandboxId, hiddenAt: null, ...create } : { ...held, ...update };
            listings.set(where.sandboxId, row);
            return picked(row, select);
        },
        deleteMany: async ({ where }: { where: { sandboxId: unknown } }) => {
            const gone = [...listings.keys()].filter((sandboxId) => fieldMatches(sandboxId, where.sandboxId));
            for (const sandboxId of gone) {
                listings.delete(sandboxId);
            }
            return { count: gone.length };
        },
    };
    const client = { sandbox, directoryListing };
    // Transaction-scoped advisory locks as Postgres holds them: taken by the transaction's raw SELECT, waited for by
    // anyone asking for the same one, let go when the transaction ends.
    const locks = new Map<string, Promise<void>>();
    type Transaction = typeof client & { $executeRaw: (sql: TemplateStringsArray, ...values: unknown[]) => Promise<number> };
    const transaction = async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
        const releases: (() => void)[] = [];
        const $executeRaw = async (_sql: TemplateStringsArray, ...values: unknown[]): Promise<number> => {
            const key = values.map(String).join(`|`);
            for (let held = locks.get(key); held !== undefined; held = locks.get(key)) {
                await held;
            }
            const lock = Promise.withResolvers<void>();
            locks.set(key, lock.promise);
            releases.push(() => {
                locks.delete(key);
                lock.resolve();
            });
            return 1;
        };
        try {
            return await work({ ...client, $executeRaw });
        } finally {
            for (const release of releases) {
                release();
            }
        }
    };
    // SAFETY: only the delegates pinning, its summary and the listed doors call, each in the shape they read; a
    // transaction runs on the same tables.
    const prisma: PrismaClient = { ...client, $transaction: transaction } as never;
    return { prisma, sandboxes, listings };
};

const AnswerSchema = z.record(z.string(), z.unknown());

const platform = () => {
    const { prisma, sandboxes, listings } = fakePrisma();
    let now = Date.now();
    // SAFETY: the config and context fields pinning and its summary read; nothing else is reached.
    const context = (email = OWNER.email): OrpcContext =>
        ({
            prisma,
            config: {
                api: { url: `${PLATFORM}/` },
                webOrigin: `https://app.platform.test`,
                intenticCloudflare: { apiToken: ``, zone: `` },
                ingress: { ...testIngressConfig },
                secrets: { key: `` },
                hosted: { flyApiToken: `` },
            },
            user: { ...OWNER, email },
            logger,
            headers: new Headers(),
        }) as never;
    const pin = (sandboxId: string, identity = identityOf(), consent = statementOf(`consent`), email = OWNER.email) =>
        call(sandboxRoutes.pinIdentity, { sandboxId, identity, consent }, { context: context(email) });
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    host.route(`/directory`, directoryHttpRoutes({ prisma, platform: PLATFORM, allowances: memoryAllowances(), now: () => new Date(now) }));
    const door = async (path: `announce` | `withdraw`, body: unknown) => {
        const response = await host.request(`/directory/listed/${path}`, { method: `POST`, headers: { "content-type": `application/json` }, body: JSON.stringify(body) });
        return { status: response.status, body: AnswerSchema.parse(await response.json()) };
    };
    return {
        pin,
        rename: (sandboxId: string) => call(sandboxRoutes.update, { sandboxId, name: `renamed` }, { context: context() }),
        announce: (card = cardOf(), identity = identityOf()) => door(`announce`, { card, identity }),
        withdraw: (statement = statementOf(`withdraw`), identity = identityOf()) => door(`withdraw`, { identity, statement }),
        sandboxes,
        listings,
        pinOf: (id: string) => {
            const row = sandboxes.get(id);
            return { listedSandbox: row?.[`listedSandbox`], listedKey: row?.[`listedKey`] };
        },
        advance: (ms: number) => {
            now += ms;
        },
    };
};

const refusal = async (promise: Promise<unknown>) => {
    const error = await promise.then(
        () => undefined,
        (thrown: unknown) => thrown,
    );
    if (!(error instanceof ORPCError)) {
        throw new Error(`expected an oRPC refusal, got ${String(error)}`);
    }
    return { code: error.code, message: error.message };
};

const UNPINNED = { listedSandbox: null, listedKey: null };

describe(`sandbox.pinIdentity`, () => {
    it(`pins the owner's row to the sandbox's identity on its consent for this platform and this account, and says so`, async () => {
        const here = platform();
        const summary = await here.pin(`r1`);
        expect(summary).toMatchObject({ id: `r1`, identityPinned: true });
        expect(here.pinOf(`r1`)).toEqual({ listedSandbox: DEV.sandbox, listedKey: keysOf(`dev`).fingerprint });
        // Every other row's summary says it is not.
        expect(await here.rename(`r2`)).toMatchObject({ id: `r2`, identityPinned: false });
    });

    it(`refuses a consent for another platform or another account, and a consent or document that does not verify`, async () => {
        const here = platform();
        expect(await refusal(here.pin(`r1`, identityOf(), statementOf(`consent`, keysOf(`dev`), { platform: `https://api.elsewhere.test` })))).toEqual({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`not this one (${PLATFORM})`),
        });
        expect(await refusal(here.pin(`r1`, identityOf(), statementOf(`consent`, keysOf(`dev`), { account: `someone@example.com` })))).toEqual({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`lets someone@example.com list the sandbox, not this account`),
        });
        const tampered = { ...statementOf(`consent`), issuedAt: Date.now() - 1 };
        expect(await refusal(here.pin(`r1`, identityOf(), tampered))).toEqual({ code: `BAD_REQUEST`, message: expect.stringContaining(`signature does not verify`) });
        expect(await refusal(here.pin(`r1`, identityOf(), statementOf(`consent`, keysOf(`stranger`))))).toEqual({
            code: `BAD_REQUEST`,
            message: expect.stringContaining(`not its sandbox's current key`),
        });
        expect(await refusal(here.pin(`r1`, identityOf(), statementOf(`withdraw`)))).toEqual({ code: `BAD_REQUEST`, message: expect.stringContaining(`not a consent`) });
        const forged = { ...identityOf(), name: `someone else` };
        expect(await refusal(here.pin(`r1`, forged))).toEqual({ code: `BAD_REQUEST`, message: expect.stringContaining(`identity document does not verify`) });
        expect(here.pinOf(`r1`)).toEqual(UNPINNED);
    });

    it(`refuses a document for another host than the row's address, and a row with no address yet`, async () => {
        const here = platform();
        expect(await refusal(here.pin(`other`))).toEqual({
            code: `BAD_REQUEST`,
            message: `the identity document is for dev.example.com, not this sandbox's address here (other.example.com)`,
        });
        expect(await refusal(here.pin(`bare`))).toEqual({ code: `BAD_REQUEST`, message: expect.stringContaining(`no address here yet`) });
        expect([here.pinOf(`other`), here.pinOf(`bare`)]).toEqual([UNPINNED, UNPINNED]);
    });

    it(`refuses with CONFLICT a sandbox whose home is this platform: its own row, or any row here`, async () => {
        const here = platform();
        const home = keysOf(`home`);
        const homeIdentity = signIdentity({ sandbox: `333333333333`, name: `home`, host: `home.example.com`, domains: [], issuedAt: Date.now() }, home);
        const homeConsent = statementOf(`consent`, home, { sandbox: `333333333333` });
        expect(await refusal(here.pin(`home`, homeIdentity, homeConsent))).toEqual({ code: `CONFLICT`, message: expect.stringContaining(`home is this platform`) });
        // Another row attached at the same address, for the sandbox whose token a row here holds.
        here.sandboxes.set(`r1`, { ...sandboxRow(`r1`, `111111111111`, `https://home.example.com`) });
        expect(await refusal(here.pin(`r1`, homeIdentity, homeConsent))).toMatchObject({ code: `CONFLICT` });
        expect([here.pinOf(`home`), here.pinOf(`r1`)]).toEqual([UNPINNED, UNPINNED]);
    });

    it(`is NOT_FOUND on a row the caller does not own`, async () => {
        const here = platform();
        expect(await refusal(here.pin(`theirs`))).toMatchObject({ code: `NOT_FOUND` });
    });

    it(`moves the pin, and drops the card, from the row that held the key to the one a later consent names`, async () => {
        const here = platform();
        await here.pin(`r1`);
        expect((await here.announce()).status).toBe(200);
        expect(here.listings.has(`r1`)).toBe(true);
        expect(await here.pin(`r2`)).toMatchObject({ id: `r2`, identityPinned: true });
        expect([here.pinOf(`r1`), here.pinOf(`r2`)]).toEqual([UNPINNED, { listedSandbox: DEV.sandbox, listedKey: keysOf(`dev`).fingerprint }]);
        expect(here.listings.has(`r1`)).toBe(false);
        expect((await here.announce(cardOf(keysOf(`dev`), { seq: 2 }))).status).toBe(200);
        expect([...here.listings.keys()]).toEqual([`r2`]);
    });

    /* TWO PINS OF ONE KEY AT THE SAME INSTANT, from two rows: both used to read the key unheld, and the second write
     * broke the unique pinned key and answered 500. They now run one after the other, and the later moves the pin. */
    it(`pins one key from two rows at the same instant one after the other, leaving it on exactly one row`, async () => {
        const here = platform();
        const outcomes = await Promise.allSettled([here.pin(`r1`), here.pin(`r2`)]);
        const said = outcomes.map((outcome) => (outcome.status === `rejected` ? String(outcome.reason) : outcome.status));
        expect(said).toEqual([`fulfilled`, `fulfilled`]);
        const pinned = [here.pinOf(`r1`), here.pinOf(`r2`)].filter((pin) => pin.listedKey !== null);
        expect(pinned).toEqual([{ listedSandbox: DEV.sandbox, listedKey: keysOf(`dev`).fingerprint }]);
    });

    it(`drops the card a row held for another identity when it is pinned to a new one, and keeps it for the same one`, async () => {
        const here = platform();
        await here.pin(`r1`);
        await here.announce();
        await here.pin(`r1`);
        expect(here.listings.has(`r1`)).toBe(true);
        const fresh = keysOf(`reinstalled`);
        await here.pin(`r1`, identityOf(fresh), statementOf(`consent`, fresh));
        expect(here.pinOf(`r1`)).toEqual({ listedSandbox: DEV.sandbox, listedKey: fresh.fingerprint });
        expect(here.listings.has(`r1`)).toBe(false);
    });
});

describe(`the listed directory doors`, () => {
    it(`take a pinned sandbox's card with no connect token, and stamp the row's check-in`, async () => {
        const here = platform();
        await here.pin(`r1`);
        expect(await here.announce()).toEqual({ status: 200, body: { state: `listed`, seq: 1, validUntil: expect.any(Number) } });
        expect(here.listings.get(`r1`)).toMatchObject({ address: DEV.host, seq: 1 });
        expect(here.sandboxes.get(`r1`)?.[`lastSeenAt`]).toBeInstanceOf(Date);
        expect(await here.announce(cardOf(keysOf(`dev`), { seq: 0 }))).toMatchObject({ status: 409, body: { error: expect.stringContaining(`stale card`) } });
    });

    it(`answer 404 for an identity no row is pinned to, and touch nothing`, async () => {
        const here = platform();
        expect(await here.announce()).toEqual({ status: 404, body: { error: `no sandbox here is pinned to this identity: attach it here again` } });
        expect((await here.withdraw()).status).toBe(404);
        await here.pin(`r1`);
        const stranger = keysOf(`stranger`);
        expect((await here.announce(cardOf(stranger), identityOf(stranger))).status).toBe(404);
        expect(here.listings.size).toBe(0);
    });

    it(`refuse a document for another host than the row's, and a card for another host than its document's`, async () => {
        const here = platform();
        await here.pin(`r1`);
        const moved = identityOf(keysOf(`dev`), { host: `elsewhere.example` });
        expect(await here.announce(cardOf(keysOf(`dev`), { address: `elsewhere.example` }), moved)).toMatchObject({
            status: 403,
            body: { error: expect.stringContaining(`host elsewhere.example`) },
        });
        expect(await here.announce(cardOf(keysOf(`dev`), { address: `elsewhere.example` }))).toMatchObject({ status: 400, body: { error: expect.stringContaining(`card does not verify`) } });
        expect(here.listings.size).toBe(0);
    });

    it(`move the pin to the key a document rotated to under the pinned one, and refuse a rotation the pinned key never made`, async () => {
        const here = platform();
        await here.pin(`r1`);
        const next = keysOf(`rotated`);
        const vouched = vouchFor(DEV.sandbox, next, { by: `key`, keySet: keysOf(`dev`) }, Date.now());
        // The pinned key's public half, which anyone can copy, under a vouch another key signed.
        const posing = { ...keysOf(`stranger`), fingerprint: keysOf(`dev`).fingerprint, public: keysOf(`dev`).public };
        const forged = identityOf(next, {}, vouchFor(DEV.sandbox, next, { by: `key`, keySet: posing }, Date.now()));
        expect(await here.announce(cardOf(next), forged)).toMatchObject({ status: 400, body: { error: expect.stringContaining(`prev signature does not verify`) } });
        expect(here.pinOf(`r1`).listedKey).toBe(keysOf(`dev`).fingerprint);
        expect(await here.announce(cardOf(next), identityOf(next, {}, vouched))).toMatchObject({ status: 200, body: { state: `listed` } });
        expect(here.pinOf(`r1`)).toEqual({ listedSandbox: DEV.sandbox, listedKey: next.fingerprint });
        // The old key alone no longer reaches the row.
        expect((await here.announce(cardOf(keysOf(`dev`), { seq: 2 }))).status).toBe(404);
    });

    it(`drop the card on the sandbox's signed withdrawal for this platform, and keep the pin for a later announce`, async () => {
        const here = platform();
        await here.pin(`r1`);
        await here.announce();
        expect(await here.withdraw(statementOf(`withdraw`, keysOf(`dev`), { platform: `https://api.elsewhere.test` }))).toMatchObject({
            status: 400,
            body: { error: expect.stringContaining(`not this one`) },
        });
        expect(await here.withdraw(statementOf(`consent`))).toMatchObject({ status: 400, body: { error: expect.stringContaining(`not a withdraw`) } });
        expect(here.listings.has(`r1`)).toBe(true);
        expect(await here.withdraw()).toEqual({ status: 200, body: { ok: true } });
        expect(here.listings.size).toBe(0);
        here.advance(HOUR_MS);
        expect((await here.announce(cardOf(keysOf(`dev`), { seq: 2 }))).status).toBe(200);
    });
});
