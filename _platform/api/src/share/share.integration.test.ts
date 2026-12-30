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
import type { Share, ShareBlob, SharePurge, ShareReport, ShareSignInCode, ShareViewer } from "@intentic/prisma";
import { ishareBlobSize, isharePasswordCheckDigest } from "@intentic/sandbox-contract/crypto";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import { pino } from "pino";
import { z } from "zod";
import { adminShares, setShareHeld } from "../admin/admin-shares.js";
import type { Config } from "../config.js";
import { operatorTables } from "../admin/operator-problems.testing.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import type { Mail } from "../mail.js";
import { testConfig } from "../testing.js";
import type { GoogleIdentity, ShareDeps } from "./share-context.js";
import { serveBlob } from "./share-blob.js";
import { blobGate } from "./share-viewer.js";
import { endShare, runSharePurges, sweepShares } from "./share-lifecycle.js";
import { mountShares } from "./share-mount.js";
import { shareOriginRefusal } from "./share-rules.js";
import { changeSettings } from "./share-sandbox.js";
import type { ShareStore } from "./share-store.js";

/* SHARED LINKS, END TO END THROUGH THEIR ROUTES: the sandbox's (share-sandbox.routes.ts) and the share origin's
 * (share-host.ts), mounted as app.ts mounts them (share-mount.ts), over rows (memory-db.testing.ts) and a store in
 * memory, with the trigger that records a purge for a deleted share. */

const OWNERS: Record<string, { name: string; email: string }> = {
    "u-ada": { name: `Ada`, email: `ada@example.com` },
    "u-bo": { name: `Bo`, email: `bo.owner@example.com` },
};
// Ada has two sandboxes, Bo one.
const LAPTOP = `token-laptop`;
const DESK = `token-desk`;
const OTHER = `token-other`;
const SANDBOXES = [
    { id: `sb-laptop`, ownerId: `u-ada`, name: `laptop`, tokenDigest: sha256Hex(LAPTOP) },
    { id: `sb-desk`, ownerId: `u-ada`, name: `desk`, tokenDigest: sha256Hex(DESK) },
    { id: `sb-other`, ownerId: `u-bo`, name: `other`, tokenDigest: sha256Hex(OTHER) },
];

const shareRows = (now: () => Date) => {
    const [purges, blobs, viewers, reports, codes]: [SharePurge[], ShareBlob[], ShareViewer[], ShareReport[], ShareSignInCode[]] = [[], [], [], [], []];
    const shares: Share[] = [];
    const share = (row: { shareId: string }) => shares.find(({ id }) => id === row.shareId);
    const created = () => ({ id: crypto.randomUUID(), createdAt: now() });
    const purge = () => ({ id: crypto.randomUUID(), key: null, at: now() });
    const { prisma } = memoryDb({
        ...operatorTables(),
        signInCodeAllowance: memoryTable<{ key: string }>([], { uniques: [[`key`]] }),
        sandbox: memoryTable(SANDBOXES),
        share: memoryTable(shares, {
            now,
            touch: true,
            uniques: [[`id`]],
            defaults: () => ({
                state: `draft`,
                passwordSalt: null,
                passwordDigest: null,
                expiresAt: null,
                notifiedAt: null,
                version: 0,
                manifestBlobId: null,
                bytes: 0n,
                views: 0,
                lastViewedAt: null,
                heldAt: null,
                heldReason: null,
                endedAt: null,
                createdAt: now(),
            }),
            relations: {
                owner: (row) => OWNERS[row.ownerId],
                sandbox: (row) => SANDBOXES.find(({ id }) => id === row.sandboxId),
                reports: (row) => reports.filter((report) => report.shareId === row.id),
            },
            // The migration's trigger: every deleted share leaves a purge of everything under it, and takes its children.
            onDelete: ({ id }) => {
                purges.push({ ...purge(), shareId: id });
                for (const children of [blobs, viewers, reports, codes]) {
                    children.splice(0, children.length, ...(children.filter((child) => child.shareId !== id) as never[]));
                }
            },
        }),
        shareBlob: memoryTable(blobs, { uniques: [[`shareId`, `blobId`]], defaults: () => ({ complete: false, live: false, createdAt: now() }), relations: { share } }),
        shareViewer: memoryTable(viewers, { uniques: [[`shareId`, `visitorKey`]], defaults: () => ({ id: crypto.randomUUID(), views: 1 }) }),
        shareVisitorSalt: memoryTable<{ day: string }>([], { uniques: [[`day`]] }),
        shareReport: memoryTable(reports, { defaults: created, relations: { share: (row) => ({ ...share(row), reports }) } }),
        shareSignInCode: memoryTable(codes, { uniques: [[`shareId`, `email`]] }),
        sharePurge: memoryTable(purges, { defaults: purge }),
    });
    return { prisma, shares, blobs, reports, codes, purges };
};

/* The store in memory: what was written, under which key. */
const memoryShareStore = () => {
    const objects = new Map<string, Uint8Array>();
    const store: ShareStore = {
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

const shareTestConfig = (share: Partial<Config[`share`]> = {}): Config =>
    testConfig({
        api: { url: `https://api.test`, trustedIpHeader: `cf-connecting-ip` },
        admin: { emails: `ops@example.com` },
        share: { origin: `https://share.test`, googleClientId: `google-client`, ...share },
    });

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

// Google's verdict on the tokens it signed.
const GOOGLE: Record<string, GoogleIdentity> = {
    "token-bo": { email: `bo@example.com`, emailVerified: true },
    "token-eve": { email: `eve@example.com`, emailVerified: true },
    "token-unverified": { email: `bo@example.com`, emailVerified: false },
};

const harness = (options: { share?: Partial<Config[`share`]>; viewerDist?: string } = {}) => {
    let now = START;
    const clock = () => now;
    const db = shareRows(clock);
    const { store, objects } = memoryShareStore();
    const config = shareTestConfig({ ...LIMITS, ...options.share });
    const mails: Mail[] = [];
    // The work left for after an answer, which `settle` waits for.
    const pending: Promise<void>[] = [];
    const deps: ShareDeps = {
        prisma: db.prisma,
        config,
        logger: pino({ level: `silent` }),
        store,
        now: clock,
        mail: async (mail) => {
            mails.push(mail);
            return `sent`;
        },
        verifyGoogle: async (token) => GOOGLE[token] ?? null,
        viewerDist: () => options.viewerDist,
        later: (_what, work) => void pending.push(work()),
    };
    const settle = async () => {
        while (pending.length > 0) {
            await Promise.all(pending.splice(0));
        }
    };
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
    it(`serves neither origin without a SHARE_ORIGIN`, async () => {
        const { app, sandbox } = harness({ share: { origin: `` } });
        expect((await sandbox(LAPTOP).create(idOf(`none`))).status).toBe(503);
        expect((await app.request(`https://share.test/v1/shares/${idOf(`none`)}`)).status).toBe(404);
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
        expect((await side.upload(id, `f3-0`, bytesOf(30))).status).toBe(200);
        expect((await side.upload(id, `f2-0`, bytesOf(70))).status).toBe(200);
        expect((await side.upload(id, `manifest-2`, bytesOf(10))).status).toBe(200);
        const committed = await side.commit(id, 2, [`f1-0`, `f2-0`]);
        expect(committed.status).toBe(200);
        const status = ShareStatusSchema.parse(await committed.json());
        expect(status).toMatchObject({ state: `live`, version: 2, bytes: 180 });
        await settle();
        expect(held(id)).toEqual([`f1-0`, `f2-0`, `f3-0`, `manifest-2`].map((blobId) => `shares/${id}/${blobId}`));
        expect(db.blobs.map((row) => row.blobId).toSorted()).toEqual([`f1-0`, `f2-0`, `f3-0`, `manifest-2`]);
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
        const own = await other.list([]);
        expect(own).toMatchObject({ origin: `https://share.test`, limits: { usedBytes: 900 }, shares: [] });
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
    it(`lets go what a failed update left behind as soon as the next version is sent, not a day later`, async () => {
        const { publish, sandbox, held, settle, blob, db } = harness();
        const id = idOf(`retried`);
        await publish(LAPTOP, id);
        const side = sandbox(LAPTOP);
        for (const index of [0, 1, 2]) {
            expect((await side.upload(id, `f2-${index}`, bytesOf(900))).status).toBe(200);
        }
        // Version 2 failed on its last blob. The sandbox's retry is version 3, of the same size.
        for (const index of [0, 1, 2]) {
            expect((await side.upload(id, `f3-${index}`, bytesOf(900))).status).toBe(200);
        }
        expect((await side.list([])).limits.usedBytes).toBe(110 + 2700);
        // The copy the link opens is untouched until the retry commits.
        expect((await blob(id, `f1-0`)).status).toBe(200);
        expect((await side.upload(id, `manifest-3`, bytesOf(10))).status).toBe(200);
        expect((await side.commit(id, 3, [`f3-0`, `f3-1`, `f3-2`])).status).toBe(200);
        await settle();
        expect(held(id)).toEqual([`f3-0`, `f3-1`, `f3-2`, `manifest-3`].map((blobId) => `shares/${id}/${blobId}`));
        expect(db.purges).toEqual([]);
    });

    it(`recovers the space of an abandoned update nobody retries without removing the live copy`, async () => {
        const { deps, publish, sandbox, held, advance, now } = harness();
        const id = idOf(`abandoned`);
        await publish(LAPTOP, id);
        const side = sandbox(LAPTOP);
        for (const index of [0, 1, 2]) {
            expect((await side.upload(id, `f2-${index}`, bytesOf(900))).status).toBe(200);
        }
        expect((await side.upload(id, `f2-3`, bytesOf(900))).status).toBe(413);
        advance(DAY + HOUR);
        await sweepShares(deps.prisma, deps.store, deps.logger, now());
        expect(held(id)).toEqual([`shares/${id}/f1-0`, `shares/${id}/manifest-1`]);
        expect((await side.list([])).limits.usedBytes).toBe(110);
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

    it(`serves the page, the frame and the assets with their headers, and nothing outside the build's assets`, async () => {
        expect((await harness().viewer(`/s/${idOf(`page`)}`)).status).toBe(503);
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
        const { sandbox, status, blob, viewer } = harness();
        expect(await status(idOf(`never`))).toEqual({ state: `unknown` });
        await sandbox(LAPTOP).create(idOf(`draft`));
        expect(await status(idOf(`draft`))).toEqual({ state: `unknown` });
        expect((await blob(idOf(`draft`), `manifest-1`)).status).toBe(404);
        expect((await viewer(`/v1/shares/${idOf(`draft`)}/report`, { json: { reason: `other` } })).status).toBe(404);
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

    it(`takes ten tries from one address and a hundred from all in a quarter hour, simultaneous ones included`, async () => {
        const { publish, viewer } = harness();
        const id = idOf(`guessed`);
        await publish(LAPTOP, id, passwordAccess(CHECK));
        const opened = async (tries: (Response | Promise<Response>)[]) => (await Promise.all(tries)).filter((response) => response.status === 200).length;
        expect(await opened(Array.from({ length: 15 }, () => unlock(viewer, id, CHECK)))).toBe(10);
        const limited = await unlock(viewer, id, CHECK);
        expect(limited.status).toBe(429);
        const body = ShareViewerErrorSchema.parse(await limited.json());
        expect(body).toEqual({ error: `too-many-attempts`, retryAfter: 15 * 60 });
        expect(limited.headers.get(`retry-after`)).toBe(String(body.retryAfter));
        expect(await opened(Array.from({ length: 100 }, (_, i) => unlock(viewer, id, CHECK, `192.0.2.${i + 1}`)))).toBe(90);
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

    it(`lets a code go after ten minutes`, async () => {
        const { publish, viewer, mails, settle, advance } = harness();
        const id = idOf(`stale`);
        await publish(LAPTOP, id, inviting(`bo@example.com`));
        await askCode(viewer, id, `bo@example.com`);
        await settle();
        advance(10 * MINUTE + 1);
        expect((await verify(viewer, id, `bo@example.com`, codeIn(mails[0]))).status).toBe(403);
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
        const { publish, viewer, blob } = harness();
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
        // Its content waits for the operators; who may open it and until when stay its owner's to change.
        const narrowed = await sandbox(LAPTOP).settings(id, { access: inviting(`bo@example.com`), expiresAt: now().getTime() + DAY });
        expect(narrowed.status).toBe(200);
        expect(await narrowed.json()).toMatchObject({ state: `held`, access: { kind: `invite`, emails: [`bo@example.com`] }, expiresAt: now().getTime() + DAY });
        expect(await status(id)).toEqual({ state: `held` });
        expect((await sandbox(LAPTOP).settings(id, { access: LINK, expiresAt: null })).status).toBe(200);
        expect((await adminShares(db.prisma, config, { state: `held`, limit: 10 }, now())).total).toBe(1);
        expect((await adminShares(db.prisma, config, { state: `open`, limit: 10 }, now())).total).toBe(0);

        await setShareHeld(db.prisma, id, undefined, now());
        expect(await status(id)).toMatchObject({ state: `live` });
        expect((await blob(id, `manifest-1`)).status).toBe(200);
    });

});
