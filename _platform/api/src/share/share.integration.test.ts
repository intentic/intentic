import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    CONNECT_TOKEN_HEADER,
    type ShareAccess,
    type ShareListAnswer,
    ShareListAnswerSchema,
    SharePassSchema,
    ShareStatusSchema,
    ShareViewerErrorSchema,
} from "@intentic/api-contract/ingress";
import { SHARE_FRAME_CSP, SHARE_PAGE_CSP } from "@intentic/api-contract/share-host";
import { Prisma, type PrismaClient } from "@intentic/prisma";
import { ishareBlobSize, isharePasswordCheckDigest } from "@intentic/sandbox-contract/crypto";
import { Hono } from "hono";
import { pino } from "pino";
import { z } from "zod";
import { adminShares, setShareHeld } from "../admin/admin-shares.js";
import { configSchema, type Config } from "../config.js";
import type { Mail } from "../mail.js";
import type { GoogleIdentity, ShareDeps } from "./share-context.js";
import { serveBlob } from "./share-blob.js";
import { blobGate } from "./share-viewer.js";
import { endShare, runSharePurges, sweepShares } from "./share-lifecycle.js";
import { mountShares } from "./share-mount.js";
import { shareOriginRefusal } from "./share-rules.js";
import { changeSettings } from "./share-sandbox.js";
import type { ShareStore } from "./share-store.js";

/* SHARED LINKS, END TO END THROUGH THEIR ROUTES: the sandbox's (share-sandbox.routes.ts) and the share origin's
 * (share-host.ts), mounted as app.ts mounts them (share-mount.ts), over the rows and the store held in memory below.
 *
 * The rows and the store, in memory: the slice of Prisma the share code writes (equality,
 * null, in, notIn, not, lt, lte, gt, gte, OR, AND, the relation filters it uses, increments, composite unique keys, a
 * unique violation as Prisma throws it) and the trigger that records a purge for a deleted share. A transaction is the
 * same store, run in place. */

type Row = Record<string, unknown>;
type Where = Record<string, unknown>;

const isPlain = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === `object` && Object.getPrototypeOf(value) === Object.prototype;

const same = (left: unknown, right: unknown): boolean =>
    left instanceof Date && right instanceof Date ? left.getTime() === right.getTime() : left === right || (left === undefined && right === null);

type Ordinal = number | string | bigint;

// A column's value as `<` orders it: a date by its time.
const ordinal = (value: unknown): Ordinal =>
    // SAFETY: the columns the share code orders and compares are numbers, bigints, strings and dates, which `<` orders
    // as Postgres does; a null is kept out by the comparisons' own check, as SQL keeps it out.
    value instanceof Date ? value.getTime() : (value as Ordinal);

const ordered = (left: unknown, right: unknown): number => {
    const [a, b] = [ordinal(left), ordinal(right)];
    return a < b ? -1 : a > b ? 1 : 0;
};

// A comparison with null holds for neither side, as in SQL.
const compared = (value: unknown, operand: unknown, holds: (order: number) => boolean): boolean =>
    value !== null && value !== undefined && operand !== null && operand !== undefined && holds(ordered(value, operand));

const OPERATORS = new Set([`in`, `notIn`, `not`, `lt`, `lte`, `gt`, `gte`, `mode`, `has`]);

const operatorsMatch = (value: unknown, condition: Record<string, unknown>): boolean =>
    Object.entries(condition).every(([op, operand]) => {
        switch (op) {
            case `has`:
                return Array.isArray(value) && value.includes(operand);
            case `in`:
                return Array.isArray(operand) && operand.some((candidate) => same(value, candidate));
            case `notIn`:
                return Array.isArray(operand) && !operand.some((candidate) => same(value, candidate));
            case `not`:
                return isPlain(operand) ? !operatorsMatch(value, operand) : !same(value ?? null, operand);
            case `lt`:
                return compared(value, operand, (order) => order < 0);
            case `lte`:
                return compared(value, operand, (order) => order <= 0);
            case `gt`:
                return compared(value, operand, (order) => order > 0);
            case `gte`:
                return compared(value, operand, (order) => order >= 0);
            default:
                return true;
        }
    });

type Relations = Record<string, (row: Row, condition: unknown) => boolean>;

const matches = (row: Row, where: Where | undefined, relations: Relations): boolean =>
    Object.entries(where ?? {}).every(([key, condition]) => {
        if (key === `AND` || key === `OR`) {
            const parts = Array.isArray(condition) ? condition.filter(isPlain) : [];
            return key === `AND` ? parts.every((part) => matches(row, part, relations)) : parts.some((part) => matches(row, part, relations));
        }
        const relation = relations[key];
        if (relation !== undefined) {
            return relation(row, condition);
        }
        if (isPlain(condition) && Object.keys(condition).every((op) => OPERATORS.has(op))) {
            return operatorsMatch(row[key], condition);
        }
        return same(row[key] ?? null, condition);
    });

// `data` applied to a row: increments added, everything else set.
const applied = (row: Row, data: Row): Row => {
    for (const [key, value] of Object.entries(data)) {
        if (isPlain(value) && `increment` in value) {
            row[key] = Number(row[key]) + Number(value[`increment`]);
        } else if (value !== undefined) {
            row[key] = value;
        }
    }
    return row;
};

// A `where` naming a composite key (`shareId_blobId: { … }`) flattened to its columns.
const flat = (where: Where): Where =>
    Object.fromEntries(Object.entries(where).flatMap(([key, value]) => (key.includes(`_`) && isPlain(value) ? Object.entries(value) : [[key, value]])));

const uniqueViolation = () => new Prisma.PrismaClientKnownRequestError(`Unique constraint failed`, { code: `P2002`, clientVersion: `test` });

interface TableSpec {
    readonly uniques: readonly (readonly string[])[];
    readonly defaults: () => Row;
    readonly relations?: Relations;
    readonly include?: (row: Row, include: Record<string, unknown>) => Row;
    readonly touch?: boolean;
    readonly onDelete?: (row: Row) => void;
}

const sortedBy = (rows: Row[], orderBy: unknown): Row[] => {
    const order = Array.isArray(orderBy) ? orderBy[0] : orderBy;
    const [field, direction] = isPlain(order) ? (Object.entries(order)[0] ?? []) : [];
    if (field === undefined) {
        return rows;
    }
    const sign = direction === `desc` ? -1 : 1;
    return rows.toSorted((a, b) => sign * ordered(a[field], b[field]));
};

const timeOf = (row: Row): number => Number(ordinal(row[`createdAt`]));

const tableOf = (rows: Row[], spec: TableSpec, clock: () => Date) => {
    const relations = spec.relations ?? {};
    const conflicts = (candidate: Row, except?: Row) =>
        spec.uniques.some((columns) => rows.some((row) => row !== except && columns.every((column) => same(row[column], candidate[column]))));
    const returned = (row: Row | undefined, args: { include?: Record<string, unknown> }) =>
        row === undefined ? null : args.include !== undefined && spec.include !== undefined ? spec.include(row, args.include) : { ...row };
    const create = (data: Row) => {
        const now = clock();
        const row = Object.assign(spec.defaults(), { createdAt: now });
        if (spec.touch === true) {
            row[`updatedAt`] = now;
        }
        applied(row, data);
        if (conflicts(row)) {
            throw uniqueViolation();
        }
        rows.push(row);
        return row;
    };
    const update = (row: Row, data: Row) => {
        applied(row, data);
        if (spec.touch === true) {
            row[`updatedAt`] = clock();
        }
        return row;
    };
    const remove = (doomed: Row[]) => {
        for (const row of doomed) {
            rows.splice(rows.indexOf(row), 1);
            spec.onDelete?.(row);
        }
        return doomed.length;
    };
    const hits = (where: Where | undefined) => rows.filter((row) => matches(row, where, relations));
    return {
        rows,
        hits,
        findUnique: async (args: { where: Where; include?: Record<string, unknown> }) => returned(hits(flat(args.where))[0], args),
        findUniqueOrThrow: async (args: { where: Where; include?: Record<string, unknown> }) => {
            const found = returned(hits(flat(args.where))[0], args);
            if (found === null) {
                throw new Error(`no row`);
            }
            return found;
        },
        findMany: async (args: { where?: Where; orderBy?: unknown; take?: number; include?: Record<string, unknown> } = {}) =>
            sortedBy(hits(args.where), args.orderBy)
                .slice(0, args.take ?? Number.POSITIVE_INFINITY)
                .map((row) => returned(row, args)),
        count: async (args: { where?: Where } = {}) => hits(args.where).length,
        create: async (args: { data: Row }) => ({ ...create(args.data) }),
        createMany: async (args: { data: Row[]; skipDuplicates?: boolean }) => {
            let count = 0;
            for (const data of args.data) {
                try {
                    create(data);
                    count += 1;
                } catch (error) {
                    if (args.skipDuplicates !== true) {
                        throw error;
                    }
                }
            }
            return { count };
        },
        update: async (args: { where: Where; data: Row }) => {
            const row = hits(flat(args.where))[0];
            if (row === undefined) {
                throw new Error(`no row to update`);
            }
            return { ...update(row, args.data) };
        },
        updateMany: async (args: { where?: Where; data: Row }) => {
            const found = hits(args.where);
            for (const row of found) {
                update(row, args.data);
            }
            return { count: found.length };
        },
        upsert: async (args: { where: Where; create: Row; update: Row }) => {
            const row = hits(flat(args.where))[0];
            return row === undefined ? { ...create(args.create) } : { ...update(row, args.update) };
        },
        deleteMany: async (args: { where?: Where } = {}) => ({ count: remove(hits(args.where)) }),
        // The one grouping the admin list asks: by share, its latest report and how many, the latest first.
        groupBy: async (args: { where?: Where; take?: number }) => {
            const groups = new Map<unknown, Row[]>();
            for (const row of hits(args.where)) {
                groups.set(row[`shareId`], [...(groups.get(row[`shareId`]) ?? []), row]);
            }
            const latest = (group: Row[]) => Math.max(...group.map(timeOf));
            return [...groups.entries()]
                .toSorted(([, a], [, b]) => latest(b) - latest(a))
                .slice(0, args.take ?? Number.POSITIVE_INFINITY)
                .map(([shareId, group]) => ({ shareId, _max: { createdAt: new Date(latest(group)) }, _count: { _all: group.length } }));
        },
        aggregate: async (args: { where?: Where; _sum: Record<string, boolean> }) => {
            const found = hits(args.where);
            const sum = Object.fromEntries(
                Object.keys(args._sum).map((key) => [key, found.length === 0 ? null : found.reduce((total, row) => total + BigInt(String(row[key] ?? 0)), 0n)]),
            );
            return { _sum: sum };
        },
    };
};

interface FakeSandbox {
    readonly id: string;
    readonly ownerId: string;
    readonly token: string;
    readonly name: string;
}

interface FakeUser {
    readonly id: string;
    readonly name: string;
    readonly email: string;
}

const fakeShareDb = (clock: () => Date, seed: { sandboxes: FakeSandbox[]; users: FakeUser[] }) => {
    const purges: Row[] = [];
    const blobs: Row[] = [];
    const viewers: Row[] = [];
    const reports: Row[] = [];
    const codes: Row[] = [];
    const shares: Row[] = [];
    const shareRelations = { reports: (row: Row) => reports.some((report) => report[`shareId`] === row[`id`]) } satisfies Relations;
    const sharesOf = (condition: unknown) => shares.filter((share) => isPlain(condition) && matches(share, condition, shareRelations));
    const childOf = (row: Row, condition: unknown) => sharesOf(condition).some((share) => share[`id`] === row[`shareId`]);
    const userOf = (id: unknown) => seed.users.find((user) => user.id === id);
    const sandboxOf = (id: unknown) => seed.sandboxes.find((sandbox) => sandbox.id === id);
    const sharePurge = tableOf(purges, { uniques: [[`id`]], defaults: () => ({ id: crypto.randomUUID(), key: null, at: clock() }) }, clock);
    const dropChildren = (shareId: unknown) => {
        for (const table of [blobs, viewers, reports, codes]) {
            for (const row of table.filter((child) => child[`shareId`] === shareId)) {
                table.splice(table.indexOf(row), 1);
            }
        }
    };
    const share = tableOf(
        shares,
        {
            uniques: [[`id`]],
            touch: true,
            defaults: () => ({
                state: `draft`,
                passwordSalt: null,
                passwordDigest: null,
                invitees: [],
                expiresAt: null,
                notifyLabel: null,
                notifiedAt: null,
                version: 0,
                manifestBlobId: null,
                bytes: 0n,
                views: 0,
                lastViewedAt: null,
                heldAt: null,
                heldReason: null,
                endedAt: null,
            }),
            relations: shareRelations,
            include: (row, include) => {
                const joined = { ...row };
                if (include[`owner`] !== undefined) {
                    joined[`owner`] = userOf(row[`ownerId`]);
                }
                if (include[`sandbox`] !== undefined) {
                    joined[`sandbox`] = { name: sandboxOf(row[`sandboxId`])?.name };
                }
                if (include[`reports`] !== undefined) {
                    joined[`reports`] = sortedBy(
                        reports.filter((report) => report[`shareId`] === row[`id`]),
                        { createdAt: `desc` },
                    );
                }
                return joined;
            },
            // The migration's trigger: every deleted share leaves a purge of everything under it, and takes its children.
            onDelete: (row) => {
                purges.push({ id: crypto.randomUUID(), shareId: row[`id`], key: null, at: clock() });
                dropChildren(row[`id`]);
            },
        },
        clock,
    );
    const child = { share: childOf };
    const delegates = {
        signInCodeAllowance: tableOf([], { uniques: [[`key`]], defaults: () => ({}) }, clock),
        share,
        shareBlob: tableOf(blobs, { uniques: [[`shareId`, `blobId`]], defaults: () => ({ size: 0n, complete: false, live: false }), relations: child }, clock),
        shareViewer: tableOf(
            viewers,
            { uniques: [[`shareId`, `visitorKey`]], defaults: () => ({ id: crypto.randomUUID(), email: null, views: 1 }), relations: child },
            clock,
        ),
        shareVisitorSalt: tableOf([], { uniques: [[`day`]], defaults: () => ({}) }, clock),
        shareReport: tableOf(reports, { uniques: [[`id`]], defaults: () => ({ id: crypto.randomUUID(), details: null, secret: null, email: null }), relations: child }, clock),
        shareSignInCode: tableOf(codes, { uniques: [[`shareId`, `email`]], defaults: () => ({ attempts: 0 }), relations: child }, clock),
        sharePurge,
        sandbox: {
            findUnique: async ({ where }: { where: { tokenDigest?: string; id?: string } }) => {
                const found = seed.sandboxes.find(
                    (sandbox) => (where.id === undefined || sandbox.id === where.id) && (where.tokenDigest === undefined || digestOf(sandbox.token) === where.tokenDigest),
                );
                return found === undefined ? null : { id: found.id, ownerId: found.ownerId, name: found.name };
            },
        },
    };
    // A transaction runs concurrently until it requests the advisory lock, which lasts until it exits.
    let tail = Promise.resolve();
    const $transaction = async <T>(work: (tx: typeof delegates & { $executeRaw: () => Promise<void> }) => Promise<T>): Promise<T> => {
        let release: (() => void) | undefined;
        const $executeRaw = async () => {
            if (release !== undefined) {
                return;
            }
            const previous = tail;
            tail = new Promise<void>((resolve) => {
                release = resolve;
            });
            await previous;
        };
        try {
            return await work({ ...delegates, $executeRaw });
        } finally {
            release?.();
        }
    };
    const db = { ...delegates, $transaction };
    // SAFETY: every delegate and method the share code calls is above, answering in the shapes Prisma answers for the
    // fields it reads; a missing one fails the test naming the call.
    const prisma: PrismaClient = db as never;
    return { prisma, shares, blobs, viewers, reports, codes, purges };
};

const digestOf = (token: string): string => createHash(`sha256`).update(token).digest(`hex`);

/* The store in memory: what was written, under which key. */
const memoryShareStore = () => {
    const objects = new Map<string, Uint8Array>();
    const store: ShareStore = {
        kind: `fs`,
        put: async (key, body, limit) => {
            const parts: Uint8Array[] = [];
            let bytes = 0;
            for await (const chunk of body) {
                bytes += chunk.byteLength;
                if (bytes > limit) {
                    return undefined;
                }
                parts.push(chunk);
            }
            objects.set(key, Buffer.concat(parts));
            return bytes;
        },
        read: async (key, range) => {
            const held = objects.get(key);
            if (held === undefined) {
                return undefined;
            }
            return new Blob([new Uint8Array(range === undefined ? held : held.subarray(range.start, range.end))]).stream();
        },
        remove: async (key) => void objects.delete(key),
        removeAll: async (prefix) => {
            for (const key of [...objects.keys()].filter((held) => held.startsWith(prefix))) {
                objects.delete(key);
            }
        },
    };
    return { store, objects };
};

const SHARE_ORIGIN = `https://share.test`;

const shareTestConfig = (share: Partial<Config[`share`]> = {}): Config =>
    configSchema.parse({
        database: { url: `postgres://x` },
        betterAuth: { secret: `test-secret` },
        webOrigin: `https://app.test`,
        api: { url: `https://api.test`, trustedIpHeader: `cf-connecting-ip` },
        admin: { emails: `ops@example.com` },
        log: { level: `silent`, pretty: `false` },
        share: { origin: SHARE_ORIGIN, googleClientId: `google-client`, ...share },
    });

/* The deps a suite runs the share routes with: the clock it moves, the mail it reads, Google's verdict it decides, and
 * the work left for after an answer, which `settle` waits for. */
const shareTestDeps = (options: {
    config?: Config;
    prisma: PrismaClient;
    store: ShareStore;
    clock: () => Date;
    google?: Map<string, GoogleIdentity> | undefined;
    viewerDist?: string | undefined;
}) => {
    const mails: Mail[] = [];
    const pending: Promise<void>[] = [];
    const deps: ShareDeps = {
        prisma: options.prisma,
        config: options.config ?? shareTestConfig(),
        logger: pino({ level: `silent` }),
        store: options.store,
        now: options.clock,
        mail: async (mail) => {
            mails.push(mail);
            return `sent`;
        },
        verifyGoogle: async (token) => options.google?.get(token) ?? null,
        viewerDist: () => options.viewerDist,
        later: (_what, work) => void pending.push(work()),
    };
    const settle = async () => {
        while (pending.length > 0) {
            await Promise.all(pending.splice(0));
        }
    };
    return { deps, mails, settle };
};

/* The suites' world: two people, Ada with two sandboxes and Bo with one. */

const SEED = {
    users: [
        { id: `u-ada`, name: `Ada`, email: `ada@example.com` },
        { id: `u-bo`, name: `Bo`, email: `bo.owner@example.com` },
    ],
    sandboxes: [
        { id: `sb-laptop`, ownerId: `u-ada`, token: `token-laptop`, name: `laptop` },
        { id: `sb-desk`, ownerId: `u-ada`, token: `token-desk`, name: `desk` },
        { id: `sb-other`, ownerId: `u-bo`, token: `token-other`, name: `other` },
    ],
};
const LAPTOP = `token-laptop`;
const DESK = `token-desk`;
const OTHER = `token-other`;

const START = new Date(`2026-12-14T12:00:00.000Z`);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A share id as the sandbox mints one: base64url, 22 characters.
const idOf = (name: string): string => name.padEnd(22, `x`);

const bytesOf = (size: number, seed = 1): Uint8Array<ArrayBuffer> => new Uint8Array(Array.from({ length: size }, (_, index) => (index * seed + seed) % 256));

const LINK: ShareAccess = { kind: `link` };
const CHECK = new Uint8Array(32).fill(7);
const passwordAccess = (check: Uint8Array): ShareAccess => ({
    kind: `password`,
    salt: `c2FsdHNhbHRzYWx0c2FsdA`,
    checkDigest: Buffer.from(isharePasswordCheckDigest(check)).toString(`hex`),
});
const inviting = (...emails: string[]): ShareAccess => ({ kind: `invite`, emails });

// The limits the suites run with, small enough to reach: a file of 1000 bytes (its blob a little more), a share of
// 3000, an account of 5000.
const LIMITS = { fileMaxBytes: 1000, maxBytes: 3000, accountMaxBytes: 5000 };
const BLOB_MAX = ishareBlobSize(LIMITS.fileMaxBytes);

const harness = (options: { share?: Partial<Config[`share`]>; google?: Map<string, GoogleIdentity>; viewerDist?: string } = {}) => {
    let now = START;
    const clock = () => now;
    const db = fakeShareDb(clock, SEED);
    const { store, objects } = memoryShareStore();
    const config = shareTestConfig({ ...LIMITS, ...options.share });
    const { deps, mails, settle } = shareTestDeps({ config, prisma: db.prisma, store, clock, google: options.google, viewerDist: options.viewerDist });
    const app = new Hono();
    mountShares(app, deps);

    // One sandbox's calls, under its connect token.
    const sandbox = (token: string) => {
        const call = (path: string, body?: unknown) => {
            const headers = new Headers({ [CONNECT_TOKEN_HEADER]: token });
            if (body !== undefined) {
                headers.set(`content-type`, `application/json`);
            }
            return app.request(`https://api.test/sandbox/shares${path}`, { method: `POST`, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        };
        return {
            call,
            create: (id: string, access: ShareAccess = LINK, more: { expiresAt?: number | null; notifyLabel?: string | null } = {}) =>
                call(``, { id, access, expiresAt: more.expiresAt ?? null, notifyLabel: more.notifyLabel ?? null }),
            upload: (id: string, blobId: string, bytes: Uint8Array<ArrayBuffer>) =>
                app.request(`https://api.test/sandbox/shares/${id}/blobs/${blobId}`, {
                    method: `POST`,
                    headers: { [CONNECT_TOKEN_HEADER]: token, "content-type": `application/octet-stream` },
                    body: bytes,
                }),
            commit: (id: string, version: number, blobs: string[], access?: ShareAccess) => call(`/${id}/commit`, { version, manifest: `manifest-${version}`, blobs, access }),
            settings: (id: string, body: Record<string, unknown>) => call(`/${id}/settings`, body),
            remove: (id: string) => call(`/${id}/remove`),
            list: async (ids?: string[]): Promise<ShareListAnswer> => ShareListAnswerSchema.parse(await (await call(`/list`, ids === undefined ? {} : { ids })).json()),
        };
    };

    // A share made and committed at version 1: its files as f1-<n>, a 10-byte manifest.
    const publish = async (token: string, id: string, access: ShareAccess = LINK, more: { files?: Uint8Array<ArrayBuffer>[]; expiresAt?: number; notifyLabel?: string } = {}) => {
        const side = sandbox(token);
        expect((await side.create(id, access, more)).status).toBe(200);
        const files = more.files ?? [bytesOf(100)];
        for (const [index, file] of files.entries()) {
            expect((await side.upload(id, `f1-${index}`, file)).status).toBe(200);
        }
        expect((await side.upload(id, `manifest-1`, bytesOf(10, 9))).status).toBe(200);
        const committed = await side.commit(
            id,
            1,
            files.map((_, index) => `f1-${index}`),
        );
        expect(committed.status).toBe(200);
        return ShareStatusSchema.parse(await committed.json());
    };

    // A visitor's request on the share origin, from an address and a browser of its own.
    const viewer = (path: string, init: { json?: unknown; ip?: string; headers?: Record<string, string> } = {}) => {
        const headers = new Headers({ "cf-connecting-ip": init.ip ?? `203.0.113.1`, "user-agent": `test-browser`, ...init.headers });
        if (init.json !== undefined) {
            headers.set(`content-type`, `application/json`);
        }
        return app.request(`https://share.test${path}`, {
            method: init.json === undefined ? `GET` : `POST`,
            headers,
            body: init.json === undefined ? undefined : JSON.stringify(init.json),
        });
    };
    const status = async (id: string) => (await viewer(`/v1/shares/${id}`)).json();
    const blob = (id: string, blobId: string, init: { pass?: string; ip?: string; range?: string } = {}) => {
        const headers: Record<string, string> = {};
        if (init.pass !== undefined) {
            headers[`authorization`] = `Bearer ${init.pass}`;
        }
        if (init.range !== undefined) {
            headers[`range`] = init.range;
        }
        return viewer(`/v1/shares/${id}/blobs/${blobId}`, { ip: init.ip, headers });
    };
    // The blobs the store holds of a share, each under its own upload's key, whose nonce is left out here.
    const held = (id: string) =>
        [...objects.keys()].filter((key) => key.startsWith(`shares/${id}/`)).map((key) => key.replace(/_[\da-f]{16}$/u, ``)).toSorted();

    return {
        app,
        db,
        deps,
        store,
        objects,
        mails,
        settle,
        config,
        now: clock,
        advance: (ms: number) => {
            now = new Date(now.getTime() + ms);
        },
        sandbox,
        publish,
        viewer,
        status,
        blob,
        held,
    };
};

const RefusalSchema = z.object({ error: z.string() });
const errorOf = async (response: Response): Promise<string> => RefusalSchema.parse(await response.json()).error;
const passOf = async (response: Response): Promise<string> => SharePassSchema.parse(await response.json()).pass;

describe(`shared links: the sandbox's routes`, () => {
    it(`answers 503 to every route where the platform keeps no shares`, async () => {
        const { sandbox } = harness({ share: { origin: `` } });
        const side = sandbox(LAPTOP);
        expect((await side.create(idOf(`none`))).status).toBe(503);
        expect((await side.call(`/list`, {})).status).toBe(503);
        expect((await side.commit(idOf(`none`), 1, [])).status).toBe(503);
    });

    it(`refuses a call without a token, and one with a token no sandbox holds`, async () => {
        const { app, sandbox } = harness();
        const bare = await app.request(`https://api.test/sandbox/shares/list`, { method: `POST`, headers: { "content-type": `application/json` }, body: `{}` });
        expect(bare.status).toBe(400);
        const stranger = await sandbox(`token-nobody`).create(idOf(`one`));
        expect(stranger.status).toBe(404);
        expect(await errorOf(stranger)).toBe(`unknown sandbox`);
    });

    it(`creates a share under the sandbox's id, answers the origin, and refuses a taken id`, async () => {
        const { sandbox } = harness();
        const created = await sandbox(LAPTOP).create(idOf(`one`));
        expect(created.status).toBe(200);
        expect(await created.json()).toEqual({ id: idOf(`one`), origin: `https://share.test` });
        expect((await sandbox(LAPTOP).create(idOf(`one`))).status).toBe(409);
        expect((await sandbox(OTHER).create(idOf(`one`))).status).toBe(409);
        expect((await sandbox(LAPTOP).create(idOf(`two`), LINK, { expiresAt: START.getTime() - 1 })).status).toBe(400);
    });

    it(`touches only the calling sandbox's own shares, the owner's other sandbox included`, async () => {
        const { publish, sandbox, held } = harness();
        await publish(LAPTOP, idOf(`mine`));
        for (const token of [DESK, OTHER]) {
            const side = sandbox(token);
            for (const refused of [
                await side.upload(idOf(`mine`), `f2-0`, bytesOf(5)),
                await side.commit(idOf(`mine`), 2, [`f1-0`]),
                await side.settings(idOf(`mine`), { notifyLabel: `theirs` }),
                await side.remove(idOf(`mine`)),
            ]) {
                expect(refused.status).toBe(404);
                expect(await errorOf(refused)).toBe(`unknown share`);
            }
            expect((await side.list()).shares).toEqual([]);
            expect((await side.list([idOf(`mine`)])).shares).toEqual([]);
        }
        expect((await sandbox(LAPTOP).list()).shares.map((share) => share.state)).toEqual([`live`]);
        expect(held(idOf(`mine`))).toEqual([`shares/${idOf(`mine`)}/f1-0`, `shares/${idOf(`mine`)}/manifest-1`]);
    });

    it(`writes a blob once, refuses a bad id, and refuses a commit naming a blob never uploaded`, async () => {
        const { sandbox } = harness();
        const side = sandbox(LAPTOP);
        await side.create(idOf(`one`));
        expect((await side.upload(idOf(`one`), `f1-0`, bytesOf(50))).status).toBe(200);
        expect((await side.upload(idOf(`one`), `f1-0`, bytesOf(50))).status).toBe(409);
        expect((await side.upload(idOf(`one`), `weird`, bytesOf(50))).status).toBe(400);
        expect((await side.upload(idOf(`one`), `manifest-1`, bytesOf(10))).status).toBe(200);
        const missing = await side.commit(idOf(`one`), 1, [`f1-0`, `f1-1`]);
        expect(missing.status).toBe(409);
        expect(await errorOf(missing)).toContain(`f1-1`);
        expect((await side.commit(idOf(`one`), 1, [`f2-0`])).status).toBe(400);
    });

    it(`swaps a version in at once: the old blobs it does not name go, a later version's stay, an older version is refused`, async () => {
        const { sandbox, publish, held, settle, db } = harness();
        const id = idOf(`versions`);
        await publish(LAPTOP, id, LINK, { files: [bytesOf(100), bytesOf(100, 3)] });
        const side = sandbox(LAPTOP);
        expect((await side.upload(id, `f2-0`, bytesOf(70))).status).toBe(200);
        expect((await side.upload(id, `manifest-2`, bytesOf(10))).status).toBe(200);
        expect((await side.upload(id, `f3-0`, bytesOf(30))).status).toBe(200);
        const committed = await side.commit(id, 2, [`f1-0`, `f2-0`]);
        expect(committed.status).toBe(200);
        const status = ShareStatusSchema.parse(await committed.json());
        expect(status).toMatchObject({ state: `live`, version: 2, bytes: 180 });
        await settle();
        expect(held(id)).toEqual([`f1-0`, `f2-0`, `f3-0`, `manifest-2`].map((blobId) => `shares/${id}/${blobId}`));
        expect(db.blobs.map((row) => row[`blobId`]).toSorted()).toEqual([`f1-0`, `f2-0`, `f3-0`, `manifest-2`]);
        expect((await side.commit(id, 2, [`f1-0`])).status).toBe(409);
        expect((await side.commit(id, 1, [`f1-0`])).status).toBe(409);
        expect((await side.upload(id, `f1-1`, bytesOf(100))).status).toBe(409);
    });

    it(`reserves storage before the first byte, even across two of the owner's sandboxes`, async () => {
        const { app, sandbox, held } = harness({ share: { accountMaxBytes: 1200 } });
        const first = idOf(`slow`);
        const second = idOf(`other`);
        const desk = sandbox(DESK);
        await sandbox(LAPTOP).create(first);
        await desk.create(second);
        const reading = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const upload = app.request(`https://api.test/sandbox/shares/${first}/blobs/f1-0`, {
            method: `POST`,
            headers: { [CONNECT_TOKEN_HEADER]: LAPTOP, "content-length": `900` },
            body: new ReadableStream<Uint8Array>({
                async pull(controller) {
                    reading.resolve();
                    await release.promise;
                    controller.enqueue(bytesOf(901));
                    controller.close();
                },
            }, { highWaterMark: 0 }),
        });
        await reading.promise;
        expect((await desk.list()).limits.usedBytes).toBe(900);
        expect((await desk.upload(second, `f1-0`, bytesOf(900))).status).toBe(413);
        release.resolve();
        expect((await upload).status).toBe(413);
        expect(held(first)).toEqual([]);
        expect((await desk.upload(second, `f1-0`, bytesOf(900))).status).toBe(200);
    });

    it(`refuses a blob past a file's limit, and past what the share has room for`, async () => {
        const { sandbox, held } = harness();
        const side = sandbox(LAPTOP);
        const id = idOf(`full`);
        await side.create(id);
        expect((await side.upload(id, `f1-0`, bytesOf(BLOB_MAX + 1))).status).toBe(413);
        expect(held(id)).toEqual([]);
        for (const index of [0, 1, 2]) {
            expect((await side.upload(id, `f1-${index}`, bytesOf(900))).status).toBe(200);
        }
        // 2700 bytes wait for a commit; the share holds 3000.
        expect((await side.upload(id, `f1-3`, bytesOf(900))).status).toBe(413);
        expect(held(id)).toHaveLength(3);
    });

    it(`refuses a commit whose blobs together pass the share's limit`, async () => {
        const { sandbox, publish } = harness();
        const id = idOf(`big`);
        await publish(LAPTOP, id, LINK, { files: [bytesOf(900), bytesOf(900), bytesOf(900)] });
        const side = sandbox(LAPTOP);
        expect((await side.upload(id, `f2-0`, bytesOf(900))).status).toBe(200);
        expect((await side.upload(id, `manifest-2`, bytesOf(10))).status).toBe(200);
        expect((await side.commit(id, 2, [`f1-0`, `f1-1`, `f1-2`, `f2-0`])).status).toBe(413);
        expect((await side.commit(id, 2, [`f1-0`, `f2-0`])).status).toBe(200);
    });

    it(`counts an account's storage across its sandboxes, and no other account's`, async () => {
        const { sandbox, publish } = harness();
        await publish(LAPTOP, idOf(`first`), LINK, { files: [bytesOf(900), bytesOf(900), bytesOf(900)] });
        const desk = sandbox(DESK);
        await desk.create(idOf(`second`));
        expect((await desk.upload(idOf(`second`), `f1-0`, bytesOf(900))).status).toBe(200);
        expect((await desk.upload(idOf(`second`), `f1-1`, bytesOf(900))).status).toBe(200);
        // 4510 of 5000 held.
        expect((await desk.upload(idOf(`second`), `f1-2`, bytesOf(900))).status).toBe(413);
        const listed = await desk.list();
        expect(listed.limits).toEqual({ fileMaxBytes: 1000, shareMaxBytes: 3000, accountMaxBytes: 5000, usedBytes: 4510 });
        const other = sandbox(OTHER);
        await other.create(idOf(`third`));
        expect((await other.upload(idOf(`third`), `f1-0`, bytesOf(900))).status).toBe(200);
        expect((await other.list()).limits.usedBytes).toBe(900);
    });

    it(`lists the origin, the limits and the shares, or only the limits for no ids`, async () => {
        const { sandbox, publish } = harness();
        await publish(LAPTOP, idOf(`listed`), LINK, { notifyLabel: `Q4 report` });
        const listed = await sandbox(LAPTOP).list();
        expect(listed.origin).toBe(`https://share.test`);
        expect(listed.shares).toEqual([
            expect.objectContaining({ id: idOf(`listed`), state: `live`, version: 1, bytes: 110, access: { kind: `link` }, notifyLabel: `Q4 report`, views: 0, viewers: [] }),
        ]);
        const none = await sandbox(LAPTOP).list([]);
        expect(none.shares).toEqual([]);
        expect(none.limits.usedBytes).toBe(110);
    });

    it(`changes settings that keep the key, and refuses any change into, out of or within password access`, async () => {
        const { sandbox, publish } = harness();
        await publish(LAPTOP, idOf(`link`));
        await publish(LAPTOP, idOf(`password`), passwordAccess(CHECK));
        const side = sandbox(LAPTOP);
        expect((await side.settings(idOf(`link`), { access: passwordAccess(CHECK) })).status).toBe(409);
        expect((await side.settings(idOf(`password`), { access: LINK })).status).toBe(409);
        expect((await side.settings(idOf(`password`), { access: passwordAccess(new Uint8Array(32).fill(8)) })).status).toBe(409);
        expect((await side.settings(idOf(`password`), { access: inviting(`bo@example.com`) })).status).toBe(409);
        const invited = await side.settings(idOf(`link`), { access: inviting(`Bo@Example.com`), notifyLabel: `Plans`, expiresAt: START.getTime() + DAY });
        expect(invited.status).toBe(200);
        expect(await invited.json()).toMatchObject({ access: { kind: `invite`, emails: [`bo@example.com`] }, notifyLabel: `Plans`, expiresAt: START.getTime() + DAY });
        expect((await side.settings(idOf(`link`), { expiresAt: START.getTime() - 1 })).status).toBe(400);
        expect((await side.settings(idOf(`link`), { notifyLabel: null })).status).toBe(200);
    });

    it(`does not let a delayed settings change replace a newly committed password gate`, async () => {
        const { deps, db, sandbox, publish } = harness();
        const id = idOf(`delayed`);
        await publish(LAPTOP, id);
        const before = await db.prisma.share.findUniqueOrThrow({ where: { id } });
        const side = sandbox(LAPTOP);
        await side.upload(id, `manifest-2`, bytesOf(10));
        expect((await side.commit(id, 2, [], passwordAccess(CHECK))).status).toBe(200);
        expect(await changeSettings(deps, before, { access: LINK })).toMatchObject({ status: 409 });
        expect((await side.list()).shares[0]?.access.kind).toBe(`password`);
    });

    it(`takes a share down: removed to its sandbox and its visitors, every blob let go`, async () => {
        const { sandbox, publish, held, settle, status, blob } = harness();
        const id = idOf(`gone`);
        await publish(LAPTOP, id);
        const side = sandbox(LAPTOP);
        expect((await side.remove(id)).status).toBe(200);
        await settle();
        expect(held(id)).toEqual([]);
        expect((await side.list()).shares).toEqual([expect.objectContaining({ id, state: `removed`, bytes: 0 })]);
        expect(await status(id)).toEqual({ state: `removed` });
        expect((await blob(id, `f1-0`)).status).toBe(410);
        expect((await side.upload(id, `f2-0`, bytesOf(5))).status).toBe(410);
        expect((await side.commit(id, 2, [])).status).toBe(410);
    });
});

describe(`shared links: expiry`, () => {
    it(`recovers space for a retry of an abandoned update without removing the live copy`, async () => {
        const { deps, publish, sandbox, held, advance, now } = harness();
        const id = idOf(`abandoned`);
        await publish(LAPTOP, id);
        const side = sandbox(LAPTOP);
        for (const index of [0, 1, 2]) {
            expect((await side.upload(id, `f2-${index}`, bytesOf(900))).status).toBe(200);
        }
        expect((await side.upload(id, `f3-0`, bytesOf(900))).status).toBe(413);
        advance(DAY + HOUR);
        await sweepShares(deps.prisma, deps.store, deps.logger, now());
        expect(held(id)).toEqual([`shares/${id}/f1-0`, `shares/${id}/manifest-1`]);
        expect((await side.upload(id, `f3-0`, bytesOf(900))).status).toBe(200);
    });

    it(`empties the store of an abandoned update of many files before its retry, so no purge left over takes a new blob`, async () => {
        const { db, deps, objects, publish, sandbox, held, advance, now } = harness({ share: { maxBytes: 10_000, accountMaxBytes: 50_000 } });
        const id = idOf(`many`);
        await publish(LAPTOP, id);
        // Seeded rather than uploaded: more than two batches of purges, for the very keys the retry writes.
        const names = Array.from({ length: 1201 }, (_, index) => `f2-${index}`);
        for (const blobId of names) {
            const storageKey = `shares/${id}/${blobId}`;
            objects.set(storageKey, bytesOf(1));
            db.blobs.push({ shareId: id, blobId, storageKey, version: 2, size: 1n, complete: true, live: false, createdAt: now() });
        }
        advance(DAY + HOUR);
        expect(await sweepShares(deps.prisma, deps.store, deps.logger, now())).toMatchObject({ purged: names.length });
        expect(db.purges).toEqual([]);
        const side = sandbox(LAPTOP);
        const last = names.at(-1) ?? ``;
        expect((await side.upload(id, last, bytesOf(20))).status).toBe(200);
        expect((await side.upload(id, `manifest-2`, bytesOf(10))).status).toBe(200);
        expect(held(id)).toEqual([`shares/${id}/f1-0`, `shares/${id}/${last}`, `shares/${id}/manifest-1`, `shares/${id}/manifest-2`]);
    });

    // An update left half uploaded for a day, its blob sent again under the same id once the sweep has dropped it: the
    // purge of the first upload outlives the second's start, and must not take its bytes.
    const resent = async (id: string, purging: (world: ReturnType<typeof harness>, resend: () => Promise<void>) => Promise<void>) => {
        const world = harness();
        const { deps, publish, sandbox, blob, advance, now } = world;
        await publish(LAPTOP, id);
        const side = sandbox(LAPTOP);
        expect((await side.upload(id, `f2-0`, bytesOf(5))).status).toBe(200);
        advance(DAY + HOUR);
        await purging(world, async () => {
            expect((await side.upload(id, `f2-0`, bytesOf(20))).status).toBe(200);
        });
        expect((await side.upload(id, `manifest-2`, bytesOf(10))).status).toBe(200);
        expect((await side.commit(id, 2, [`f2-0`])).status).toBe(200);
        await world.settle();
        await sweepShares(deps.prisma, deps.store, deps.logger, now());
        return { served: new Uint8Array(await (await blob(id, `f2-0`)).arrayBuffer()), held: world.held(id) };
    };

    it(`keeps a blob sent again after its first upload's purge failed`, async () => {
        const id = idOf(`failed`);
        const after = await resent(id, async ({ deps, store, now }, resend) => {
            const down = jest.spyOn(store, `remove`).mockRejectedValue(new Error(`503`));
            await sweepShares(deps.prisma, deps.store, deps.logger, now());
            await resend();
            down.mockRestore();
        });
        expect(after).toEqual({ served: bytesOf(20), held: [`shares/${id}/f2-0`, `shares/${id}/manifest-2`] });
    });

    it(`keeps a blob sent again while the sweep is still deleting its first upload`, async () => {
        const id = idOf(`slow`);
        const after = await resent(id, async ({ deps, store, now }, resend) => {
            const { remove } = store;
            const reached = Promise.withResolvers<void>();
            const go = Promise.withResolvers<void>();
            // The sweep's own delete is slow to land; the ones after it are not.
            jest.spyOn(store, `remove`).mockImplementationOnce(async (key) => {
                reached.resolve();
                await go.promise;
                await remove(key);
            });
            const sweep = sweepShares(deps.prisma, deps.store, deps.logger, now());
            await reached.promise;
            await resend();
            go.resolve();
            await sweep;
        });
        expect(after).toEqual({ served: bytesOf(20), held: [`shares/${id}/f2-0`, `shares/${id}/manifest-2`] });
    });

    it(`passes over objects it cannot delete to the purges behind them, and stops at a store that is down`, async () => {
        const { db, store, now } = harness();
        const queue = (count: number) => {
            db.purges.splice(0);
            for (let index = 0; index < count; index += 1) {
                db.purges.push({ id: `purge-${String(index).padStart(5, `0`)}`, shareId: idOf(`queue`), key: `shares/queue/f1-${index}`, at: now() });
            }
        };
        const silent = pino({ level: `silent` });
        // Every object of the first batch but one is stuck.
        const stuck = new Set(Array.from({ length: 499 }, (_, index) => `shares/queue/f1-${index}`));
        const partly: ShareStore = {
            ...store,
            remove: async (key) => {
                if (stuck.has(key)) {
                    throw new Error(`stuck`);
                }
            },
        };
        queue(1300);
        expect(await runSharePurges(db.prisma, partly, silent)).toBe(801);
        expect(db.purges).toHaveLength(499);

        const down = jest.fn(async () => {
            throw new Error(`down`);
        });
        queue(1300);
        expect(await runSharePurges(db.prisma, { ...store, remove: down }, silent)).toBe(0);
        expect(down).toHaveBeenCalledTimes(500);
        expect(db.purges).toHaveLength(1300);
    });

    it(`does not expire a link extended after the sweep found it`, async () => {
        const { db, publish, sandbox, now } = harness();
        const id = idOf(`extended`);
        await publish(LAPTOP, id, LINK, { expiresAt: now().getTime() + MINUTE });
        await sandbox(LAPTOP).settings(id, { expiresAt: null });
        expect(await endShare(db.prisma, id, `expired`, new Date(now().getTime() + HOUR))).toBe(false);
    });

    it(`answers expired at once, and lets the blobs go after the answer`, async () => {
        const { publish, advance, status, held, settle, sandbox } = harness();
        const id = idOf(`soon`);
        await publish(LAPTOP, id, LINK, { expiresAt: START.getTime() + HOUR });
        advance(2 * HOUR);
        expect(await status(id)).toEqual({ state: `expired` });
        await settle();
        expect(held(id)).toEqual([]);
        expect((await sandbox(LAPTOP).list()).shares).toEqual([expect.objectContaining({ id, state: `expired`, bytes: 0 })]);
    });

    it(`expires a share nobody opens in the retention sweep, and drops its row once it has said so long enough`, async () => {
        const { publish, advance, held, db, store, now } = harness();
        const id = idOf(`quiet`);
        await publish(LAPTOP, id, LINK, { expiresAt: START.getTime() + HOUR });
        advance(2 * HOUR);
        const swept = await sweepShares(db.prisma, store, pino({ level: `silent` }), now());
        expect(swept).toMatchObject({ expired: 1, dropped: 0 });
        expect(held(id)).toEqual([]);
        expect(db.shares[0]).toMatchObject({ state: `expired`, bytes: 0n });
        advance(91 * DAY);
        expect(await sweepShares(db.prisma, store, pino({ level: `silent` }), now())).toMatchObject({ dropped: 1 });
        expect(db.shares).toEqual([]);
    });
});

describe(`shared links: the share origin`, () => {
    it(`requires a secure viewer origin without credentials outside local development`, () => {
        for (const origin of [`http://share.example`, `https://user:pass@share.example`]) {
            expect(shareOriginRefusal(shareTestConfig({ origin }))).toContain(`SHARE_ORIGIN`);
        }
        for (const origin of [`https://share.example`, `http://share.localhost:4000`, `http://127.0.0.1:9999`]) {
            expect(shareOriginRefusal(shareTestConfig({ origin }))).toBeUndefined();
        }
    });

    const viewerBuild = () => {
        const dist = mkdtempSync(join(tmpdir(), `share-viewer-`));
        mkdirSync(join(dist, `assets`));
        writeFileSync(join(dist, `index.html`), `<!doctype html><title>viewer</title>`);
        writeFileSync(join(dist, `frame.html`), `<!doctype html><title>frame</title>`);
        writeFileSync(join(dist, `assets`, `app-C_drkijS.js`), `console.log(1)`);
        writeFileSync(join(dist, `assets`, `scheme.js`), `console.log(2)`);
        writeFileSync(join(dist, `secret.txt`), `not an asset`);
        return dist;
    };

    it(`answers only on its own host, and the api's host answers none of its routes`, async () => {
        const { app, publish } = harness();
        await publish(LAPTOP, idOf(`hosted`));
        expect((await app.request(`https://api.test/v1/shares/${idOf(`hosted`)}`)).status).toBe(404);
        const sandboxOnShareHost = await app.request(`https://share.test/sandbox/shares/list`, {
            method: `POST`,
            headers: { [CONNECT_TOKEN_HEADER]: LAPTOP, "content-type": `application/json` },
            body: `{}`,
        });
        expect(sandboxOnShareHost.status).toBe(404);
        const unknownApi = await app.request(`https://share.test/v1/nothing`);
        expect(unknownApi.status).toBe(404);
        expect(await unknownApi.json()).toEqual({ error: `not-found` });
    });

    it(`leaves the api's own routes as they matched: none of its paths joins the api's router`, async () => {
        const app = new Hono();
        const { deps } = shareTestDeps({ prisma: fakeShareDb(() => START, SEED).prisma, store: memoryShareStore().store, clock: () => START });
        mountShares(app, deps);
        // app.ts's Better Auth mount, which only Hono's RegExpRouter matches.
        app.on([`POST`, `GET`], `/api/auth/**`, (c) => c.text(`auth`));
        expect((await app.request(`https://api.test/api/auth/one-tap/callback`, { method: `POST` })).status).toBe(200);
        expect((await app.request(`https://api.test/api/auth/get-session`)).status).toBe(200);
    });

    it(`serves nothing without a SHARE_ORIGIN`, async () => {
        const { app } = harness({ share: { origin: `` } });
        expect((await app.request(`https://share.test/v1/shares/${idOf(`any`)}`)).status).toBe(404);
        expect((await app.request(`https://share.test/s/${idOf(`any`)}`)).status).toBe(404);
    });

    it(`answers 503 for the viewer's page while the platform holds no build of it`, async () => {
        const { viewer } = harness();
        expect((await viewer(`/s/${idOf(`page`)}`)).status).toBe(503);
        expect((await viewer(`/frame.html`)).status).toBe(503);
    });

    it(`serves the page, the frame and the assets with their headers, and nothing outside the build's assets`, async () => {
        const { viewer } = harness({ viewerDist: viewerBuild() });
        const page = await viewer(`/s/${idOf(`page`)}`);
        expect(page.status).toBe(200);
        expect(await page.text()).toContain(`viewer`);
        expect(page.headers.get(`content-security-policy`)).toBe(SHARE_PAGE_CSP);
        expect(page.headers.get(`cache-control`)).toBe(`no-store`);
        expect(page.headers.get(`x-content-type-options`)).toBe(`nosniff`);
        expect(page.headers.get(`referrer-policy`)).toBe(`no-referrer`);
        expect(page.headers.get(`x-robots-tag`)).toBe(`noindex`);
        expect(page.headers.get(`set-cookie`)).toBeNull();

        const frame = await viewer(`/frame.html`);
        expect(frame.status).toBe(200);
        expect(frame.headers.get(`content-security-policy`)).toBe(SHARE_FRAME_CSP);
        expect(frame.headers.get(`x-content-type-options`)).toBeNull();

        const asset = await viewer(`/assets/app-C_drkijS.js`);
        expect(asset.status).toBe(200);
        expect(asset.headers.get(`cache-control`)).toBe(`public, max-age=31536000, immutable`);
        expect(asset.headers.get(`content-security-policy`)).toBe(SHARE_PAGE_CSP);
        // A file the build does not name by its content is asked again, so a release reaches a browser that has it.
        expect((await viewer(`/assets/scheme.js`)).headers.get(`cache-control`)).toBe(`no-cache`);

        expect((await viewer(`/assets/..%2Fsecret.txt`)).status).toBe(404);
        expect((await viewer(`/assets/missing.js`)).status).toBe(404);
        expect((await viewer(`/s/short`)).status).toBe(404);
    });
});

describe(`shared links: what a visitor is told`, () => {
    it(`says unknown for a share that never existed and for one never committed`, async () => {
        const { sandbox, status, blob } = harness();
        expect(await status(idOf(`never`))).toEqual({ state: `unknown` });
        await sandbox(LAPTOP).create(idOf(`draft`));
        expect(await status(idOf(`draft`))).toEqual({ state: `unknown` });
        expect((await blob(idOf(`draft`), `manifest-1`)).status).toBe(404);
    });

    it(`hands a link share's manifest with its status, and only a password share's salt to a password share`, async () => {
        const { publish, status } = harness();
        await publish(LAPTOP, idOf(`link`));
        await publish(LAPTOP, idOf(`password`), passwordAccess(CHECK));
        await publish(LAPTOP, idOf(`invite`), inviting(`bo@example.com`));
        expect(await status(idOf(`link`))).toMatchObject({
            state: `live`,
            suite: `ishare/1`,
            version: 1,
            gate: `none`,
            manifest: `manifest-1`,
            passwordSalt: null,
            googleClientId: null,
            sender: { name: `Ada`, email: `ada@example.com` },
        });
        expect(await status(idOf(`password`))).toMatchObject({ gate: `password`, manifest: null, passwordSalt: `c2FsdHNhbHRzYWx0c2FsdA`, googleClientId: null });
        expect(await status(idOf(`invite`))).toMatchObject({ gate: `sign-in`, manifest: null, passwordSalt: null, googleClientId: `google-client` });
    });
});

describe(`shared links: blobs`, () => {
    it(`rejects a stale gate when access changes before the blob lookup`, async () => {
        const { publish, sandbox, deps } = harness();
        const id = idOf(`regated`);
        await publish(LAPTOP, id);
        const gate = await blobGate(deps, id, undefined);
        if (!(`ok` in gate)) {
            throw new Error(`expected an open link`);
        }
        await sandbox(LAPTOP).settings(id, { access: inviting(`guest@example.com`) });
        expect(await serveBlob(deps, gate.ok, `f1-0`, { range: undefined, ip: undefined, userAgent: undefined })).toMatchObject({ status: 404 });
    });

    it(`serves a link share's blob as octet-stream, rechecking access on every read, honouring a range`, async () => {
        const { publish, blob } = harness();
        const file = bytesOf(100, 5);
        await publish(LAPTOP, idOf(`ranged`), LINK, { files: [file] });
        const whole = await blob(idOf(`ranged`), `f1-0`);
        expect(whole.status).toBe(200);
        expect(whole.headers.get(`content-type`)).toBe(`application/octet-stream`);
        expect(whole.headers.get(`cache-control`)).toBe(`private, no-store`);
        expect(new Uint8Array(await whole.arrayBuffer())).toEqual(file);

        const part = await blob(idOf(`ranged`), `f1-0`, { range: `bytes=10-19` });
        expect(part.status).toBe(206);
        expect(part.headers.get(`content-range`)).toBe(`bytes 10-19/100`);
        expect(new Uint8Array(await part.arrayBuffer())).toEqual(file.subarray(10, 20));

        const tail = await blob(idOf(`ranged`), `f1-0`, { range: `bytes=-5` });
        expect(new Uint8Array(await tail.arrayBuffer())).toEqual(file.subarray(95));

        const past = await blob(idOf(`ranged`), `f1-0`, { range: `bytes=200-` });
        expect(past.status).toBe(416);
        expect(past.headers.get(`content-range`)).toBe(`bytes */100`);
        expect((await blob(idOf(`ranged`), `f9-9`)).status).toBe(404);
    });

    it(`counts an open when the manifest is fetched, once per visitor an hour`, async () => {
        const { publish, blob, advance, sandbox } = harness();
        const id = idOf(`counted`);
        await publish(LAPTOP, id);
        const views = async () => (await sandbox(LAPTOP).list([id])).shares[0]?.views;
        await blob(id, `manifest-1`, { ip: `198.51.100.1` });
        await blob(id, `manifest-1`, { ip: `198.51.100.1` });
        await blob(id, `f1-0`, { ip: `198.51.100.2` });
        expect(await views()).toBe(1);
        await blob(id, `manifest-1`, { ip: `198.51.100.2` });
        expect(await views()).toBe(2);
        advance(HOUR + MINUTE);
        await blob(id, `manifest-1`, { ip: `198.51.100.1` });
        expect(await views()).toBe(3);
    });

    it(`mails the owner when a new visitor opens it, at most once an hour`, async () => {
        const { publish, blob, advance, mails, settle } = harness();
        const id = idOf(`notify`);
        await publish(LAPTOP, id, LINK, { notifyLabel: `Q4 report` });
        await blob(id, `manifest-1`, { ip: `198.51.100.1` });
        await blob(id, `manifest-1`, { ip: `198.51.100.2` });
        await settle();
        expect(mails.map((mail) => [mail.to, mail.subject])).toEqual([[`ada@example.com`, `Q4 report was opened`]]);
        advance(HOUR + MINUTE);
        await blob(id, `manifest-1`, { ip: `198.51.100.1` });
        await settle();
        expect(mails).toHaveLength(1);
        await blob(id, `manifest-1`, { ip: `198.51.100.3` });
        await settle();
        expect(mails).toHaveLength(2);
    });
});

describe(`shared links: the password gate`, () => {
    const unlock = (viewer: ReturnType<typeof harness>[`viewer`], id: string, check: Uint8Array, ip?: string) =>
        viewer(`/v1/shares/${id}/unlock`, { json: { check: Buffer.from(check).toString(`base64url`) }, ip });

    it(`trades the right check for a pass the blobs take, and nothing else`, async () => {
        const { publish, viewer, blob, advance } = harness();
        const id = idOf(`locked`);
        await publish(LAPTOP, id, passwordAccess(CHECK));
        const wrong = await unlock(viewer, id, new Uint8Array(32).fill(1));
        expect(wrong.status).toBe(403);
        expect(await wrong.json()).toEqual({ error: `wrong-password` });
        // The stored digest itself is no check.
        expect((await unlock(viewer, id, isharePasswordCheckDigest(CHECK))).status).toBe(403);
        expect((await blob(id, `manifest-1`)).status).toBe(401);
        expect(await errorOf(await blob(id, `manifest-1`, { pass: `isp1.forged.pass` }))).toBe(`pass-required`);

        const right = await unlock(viewer, id, CHECK);
        expect(right.status).toBe(200);
        const pass = SharePassSchema.parse(await right.json());
        expect(pass.manifest).toBe(`manifest-1`);
        expect(pass.expiresAt).toBe(START.getTime() + 12 * HOUR);
        const fetched = await blob(id, `manifest-1`, { pass: pass.pass });
        expect(fetched.status).toBe(200);
        expect(fetched.headers.get(`cache-control`)).toBe(`private, no-store`);
        expect((await blob(idOf(`elsewhere`), `manifest-1`, { pass: pass.pass })).status).toBe(404);

        advance(12 * HOUR + MINUTE);
        expect((await blob(id, `manifest-1`, { pass: pass.pass })).status).toBe(401);
    });

    it(`ends every pass when a commit changes the password`, async () => {
        const { publish, viewer, blob, sandbox } = harness();
        const id = idOf(`rekeyed`);
        await publish(LAPTOP, id, passwordAccess(CHECK));
        const pass = await passOf(await unlock(viewer, id, CHECK));
        const side = sandbox(LAPTOP);
        await side.upload(id, `f2-0`, bytesOf(100, 2));
        await side.upload(id, `manifest-2`, bytesOf(10, 2));
        const next = new Uint8Array(32).fill(9);
        expect((await side.commit(id, 2, [`f2-0`], passwordAccess(next))).status).toBe(200);
        expect((await blob(id, `manifest-2`, { pass })).status).toBe(401);
        expect((await unlock(viewer, id, CHECK)).status).toBe(403);
        expect((await unlock(viewer, id, next)).status).toBe(200);
    });

    it(`takes ten tries from one address in a quarter hour, then says when to try again`, async () => {
        const { publish, viewer } = harness();
        const id = idOf(`guessed`);
        await publish(LAPTOP, id, passwordAccess(CHECK));
        for (let attempt = 0; attempt < 10; attempt += 1) {
            expect((await unlock(viewer, id, new Uint8Array(32).fill(attempt + 20), `192.0.2.1`)).status).toBe(403);
        }
        const limited = await unlock(viewer, id, CHECK, `192.0.2.1`);
        expect(limited.status).toBe(429);
        const body = ShareViewerErrorSchema.parse(await limited.json());
        expect(body.error).toBe(`too-many-attempts`);
        expect(body.retryAfter).toBeGreaterThan(0);
        expect(limited.headers.get(`retry-after`)).toBe(String(body.retryAfter));
        expect((await unlock(viewer, id, CHECK, `192.0.2.2`)).status).toBe(200);
    });

    it(`counts simultaneous attempts against the client and the whole share`, async () => {
        const { publish, viewer } = harness();
        const id = idOf(`simultaneous`);
        await publish(LAPTOP, id, passwordAccess(CHECK));
        const sameClient = await Promise.all(Array.from({ length: 15 }, () => unlock(viewer, id, CHECK)));
        expect(sameClient.filter((response) => response.status === 200)).toHaveLength(10);
        const manyClients = await Promise.all(Array.from({ length: 100 }, (_, i) => unlock(viewer, id, CHECK, `192.0.2.${i + 1}`)));
        expect(manyClients.filter((response) => response.status === 200)).toHaveLength(90);
    });

    it(`refuses an unlock on a share without a password`, async () => {
        const { publish, viewer } = harness();
        await publish(LAPTOP, idOf(`open`));
        expect((await unlock(viewer, idOf(`open`), CHECK)).status).toBe(400);
        expect((await viewer(`/v1/shares/${idOf(`open`)}/unlock`, { json: { nope: 1 } })).status).toBe(400);
    });
});

describe(`shared links: the invite gate`, () => {
    const askCode = (viewer: ReturnType<typeof harness>[`viewer`], id: string, email: string) => viewer(`/v1/shares/${id}/email-code`, { json: { email } });
    const verify = (viewer: ReturnType<typeof harness>[`viewer`], id: string, email: string, code: string, ip?: string) =>
        viewer(`/v1/shares/${id}/email-verify`, { json: { email, code }, ip });
    const codeIn = (mail: Mail | undefined): string => /> *(\d{6}) *</u.exec(mail?.html ?? ``)?.[1] ?? ``;

    it(`answers the same for an address not invited, and mails a code only to an invited one`, async () => {
        const { publish, viewer, mails, settle } = harness();
        const id = idOf(`invited`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        const stranger = await askCode(viewer, id, `eve@example.com`);
        const guest = await askCode(viewer, id, `Bo@Example.com`);
        expect([stranger.status, guest.status]).toEqual([200, 200]);
        expect(await stranger.json()).toEqual(await guest.json());
        await settle();
        expect(mails.map((mail) => mail.to)).toEqual([`bo@example.com`]);
        expect(mails[0]?.link).toBe(`https://share.test/s/${id}`);
        expect(codeIn(mails[0])).toMatch(/^\d{6}$/u);
    });

    it(`trades the mailed code once for a pass bound to the address`, async () => {
        const { publish, viewer, mails, settle, blob, sandbox } = harness();
        const id = idOf(`signin`);
        await publish(LAPTOP, id, inviting(`bo@example.com`, `cy@example.com`));
        await askCode(viewer, id, `bo@example.com`);
        await settle();
        const code = codeIn(mails[0]);
        const wrongCode = code === `000000` ? `111111` : `000000`;
        const wrong = await verify(viewer, id, `bo@example.com`, wrongCode);
        expect(wrong.status).toBe(403);
        expect(await wrong.json()).toEqual({ error: `wrong-code` });
        const right = await verify(viewer, id, `bo@example.com`, code);
        expect(right.status).toBe(200);
        const pass = await passOf(right);
        expect((await verify(viewer, id, `bo@example.com`, code)).status).toBe(403);

        expect((await blob(id, `manifest-1`, { pass })).status).toBe(200);
        const listed = (await sandbox(LAPTOP).list([id])).shares[0];
        expect(listed?.viewers).toEqual([{ email: `bo@example.com`, views: 1, firstAt: START.getTime(), lastAt: START.getTime() }]);

        // Bo no longer invited: the pass opens nothing.
        expect((await sandbox(LAPTOP).settings(id, { access: inviting(`cy@example.com`) })).status).toBe(200);
        expect((await blob(id, `manifest-1`, { pass })).status).toBe(401);
    });

    it(`lets a code go after ten minutes or five wrong tries`, async () => {
        const { publish, viewer, mails, settle, advance } = harness();
        const id = idOf(`stale`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        await askCode(viewer, id, `bo@example.com`);
        await settle();
        advance(10 * MINUTE + 1);
        expect((await verify(viewer, id, `bo@example.com`, codeIn(mails[0]))).status).toBe(403);

        await askCode(viewer, id, `bo@example.com`);
        await settle();
        const code = codeIn(mails[1]);
        const wrongCode = code === `000000` ? `111111` : `000000`;
        for (let attempt = 0; attempt < 5; attempt += 1) {
            expect((await verify(viewer, id, `bo@example.com`, wrongCode, `192.0.2.${attempt + 10}`)).status).toBe(403);
        }
        expect((await verify(viewer, id, `bo@example.com`, code, `192.0.2.99`)).status).toBe(403);
    });

    it(`charges concurrent guesses once per attempt up to the five-try limit`, async () => {
        const { publish, viewer, mails, settle, db } = harness();
        const id = idOf(`concurrent`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        await askCode(viewer, id, `bo@example.com`);
        await settle();
        const code = codeIn(mails[0]);
        const wrong = code === `000000` ? `111111` : `000000`;
        await Promise.all(Array.from({ length: 10 }, (_, i) => verify(viewer, id, `bo@example.com`, wrong, `192.0.2.${i + 1}`)));
        expect(db.codes[0]).toMatchObject({ attempts: 5 });
        expect((await verify(viewer, id, `bo@example.com`, code)).status).toBe(403);
    });

    it(`mails an address one code a minute, invited or not`, async () => {
        const { publish, viewer, mails, settle, advance } = harness();
        const id = idOf(`limited`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        expect((await askCode(viewer, id, `bo@example.com`)).status).toBe(200);
        expect((await askCode(viewer, id, `eve@example.com`)).status).toBe(200);
        expect((await askCode(viewer, id, `bo@example.com`)).status).toBe(429);
        expect((await askCode(viewer, id, `eve@example.com`)).status).toBe(429);
        advance(MINUTE + 1);
        expect((await askCode(viewer, id, `bo@example.com`)).status).toBe(200);
        await settle();
        expect(mails).toHaveLength(2);
    });

    it(`signs in with a Google ID token for a verified, invited address`, async () => {
        const google = new Map<string, GoogleIdentity>([
            [`token-bo`, { email: `bo@example.com`, emailVerified: true }],
            [`token-eve`, { email: `eve@example.com`, emailVerified: true }],
            [`token-unverified`, { email: `bo@example.com`, emailVerified: false }],
        ]);
        const { publish, viewer, blob } = harness({ google });
        const id = idOf(`google`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        const signIn = (credential: string) => viewer(`/v1/shares/${id}/google`, { json: { credential } });
        const bo = await signIn(`token-bo`);
        expect(bo.status).toBe(200);
        expect((await blob(id, `manifest-1`, { pass: await passOf(bo) })).status).toBe(200);
        const eve = await signIn(`token-eve`);
        expect(eve.status).toBe(403);
        expect(await eve.json()).toEqual({ error: `not-invited` });
        expect((await signIn(`token-unverified`)).status).toBe(400);
        expect((await signIn(`token-forged`)).status).toBe(400);
    });

    it(`names the invited visitor in the opened mail`, async () => {
        const google = new Map<string, GoogleIdentity>([[`token-bo`, { email: `bo@example.com`, emailVerified: true }]]);
        const { publish, viewer, blob, mails, settle } = harness({ google });
        const id = idOf(`named`);
        await publish(LAPTOP, id, inviting(`bo@example.com`), { notifyLabel: `Plans` });
        const pass = await passOf(await viewer(`/v1/shares/${id}/google`, { json: { credential: `token-bo` } }));
        await blob(id, `manifest-1`, { pass });
        await settle();
        expect(mails).toHaveLength(1);
        expect(mails[0]?.subject).toBe(`Plans was opened`);
        expect(mails[0]?.html).toContain(`bo@example.com`);
    });
});

describe(`shared links: reports and holds`, () => {
    it(`keeps a report, mails the operators, lists it for them, and a hold closes the share until it is released`, async () => {
        const { publish, viewer, mails, settle, db, config, status, blob, sandbox, now } = harness();
        const id = idOf(`reported`);
        await publish(LAPTOP, id);
        const reported = await viewer(`/v1/shares/${id}/report`, {
            json: { reason: `phishing`, details: `asks for a bank login`, secret: `theLinkSecret`, email: `reporter@example.com` },
        });
        expect(reported.status).toBe(200);
        expect(db.reports).toEqual([expect.objectContaining({ shareId: id, reason: `phishing`, secret: `theLinkSecret`, email: `reporter@example.com` })]);
        await settle();
        const operatorMail = mails.find((mail) => mail.to.includes(`ops@example.com`));
        expect(operatorMail?.html).toContain(`https://share.test/s/${id}#theLinkSecret`);
        expect(operatorMail?.link).toBe(`https://share.test/s/${id}`);

        const listed = await adminShares(db.prisma, config, { state: `all`, limit: 10 }, now());
        expect(listed.total).toBe(1);
        expect(listed.shares[0]).toMatchObject({ shareId: id, sandboxName: `laptop`, ownerEmail: `ada@example.com`, state: `live`, reportCount: 1 });

        await setShareHeld(db.prisma, id, { reason: `looking` }, now());
        expect(await status(id)).toEqual({ state: `held` });
        expect((await blob(id, `manifest-1`)).status).toBe(410);
        expect((await sandbox(LAPTOP).list()).shares[0]?.state).toBe(`held`);
        const commit = await sandbox(LAPTOP).commit(id, 2, [`f1-0`]);
        expect(commit.status).toBe(409);
        expect(await errorOf(commit)).toBe(`held`);
        expect((await adminShares(db.prisma, config, { state: `held`, limit: 10 }, now())).total).toBe(1);
        expect((await adminShares(db.prisma, config, { state: `open`, limit: 10 }, now())).total).toBe(0);

        await setShareHeld(db.prisma, id, undefined, now());
        expect(await status(id)).toMatchObject({ state: `live` });
        expect((await blob(id, `manifest-1`)).status).toBe(200);
    });

    it(`takes no report for a share that never opened`, async () => {
        const { viewer } = harness();
        expect((await viewer(`/v1/shares/${idOf(`never`)}/report`, { json: { reason: `other` } })).status).toBe(404);
    });
});
