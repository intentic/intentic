import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { CONNECT_TOKEN_HEADER, ShareListAnswerSchema, SharePassSchema } from "@intentic/api-contract/ingress";
import { repoRoot } from "@intentic/constants/node";
import { PrismaClient } from "@intentic/prisma";
import { e2eTier } from "@intentic/testing/e2e";
import { PrismaPg } from "@prisma/adapter-pg";
import { Hono } from "hono";
import { pino } from "pino";
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import { adminShares, setShareHeld } from "../admin/admin-shares.js";
import { configSchema } from "../config.js";
import type { Mail } from "../mail.js";
import { shareDepsOf, type ShareDeps } from "../share/share-context.js";
import { runSharePurges, sweepShares } from "../share/share-lifecycle.js";
import { mountShares } from "../share/share-mount.js";
import { fileShareStore } from "../share/share-store.js";

/* SHARED LINKS ON REAL POSTGRES: the migration replayed as a deployment replays it, then a share's whole life through
 * the routes (share.integration.test.ts drives the same routes over rows held in memory), so every query they make meets the real
 * schema: the relation filters, the sums and the grouping, the array of invitees, the conditional updates that count
 * an open once and latch the owner's mail. And what only the database does: a deleted sandbox or account takes its
 * shares with it, and the trigger records a purge for each, which empties the store. Hermetic (Docker only). */
const tier = e2eTier(`shared links on real Postgres: the migration, its trigger and cascades, every query the routes make`, {
    enabledBy: `INTENTIC_E2E_HERMETIC`,
});

const exec = promisify(execFile);

// The pin the platform's own compose file runs.
const POSTGRES_IMAGE = `postgres:18.6-alpine3.24`;
const DB_PASSWORD = `app`;
const SHARE_ORIGIN = `https://share.test`;
const HOUR = 60 * 60 * 1000;

const digestOf = (token: string): string => createHash(`sha256`).update(token).digest(`hex`);
const idOf = (name: string): string => name.padEnd(22, `x`);
const bytesOf = (size: number, seed = 1): Uint8Array<ArrayBuffer> => new Uint8Array(Array.from({ length: size }, (_, index) => (index * seed + seed) % 256));

describe.skipIf(!tier.runs)(tier.title, () => {
    let container: StartedTestContainer | undefined;
    let prisma: PrismaClient;
    let deps: ShareDeps;
    let app: Hono;
    let storeRoot = ``;
    let now = new Date();
    const mails: Mail[] = [];
    const pending: Promise<void>[] = [];
    const settle = async () => {
        while (pending.length > 0) {
            await Promise.all(pending.splice(0));
        }
    };

    const seedPerson = async (id: string, email: string, sandboxes: readonly string[]) => {
        await prisma.user.create({ data: { id, email, name: id, emailVerified: true } });
        for (const token of sandboxes) {
            const digest = digestOf(token);
            await prisma.sandbox.create({ data: { name: token, ownerId: id, token, tokenDigest: digest, tunnelId: digest.slice(0, 12), lastSeenAt: now } });
        }
    };

    const sandboxCall = (token: string, path: string, body?: unknown) => {
        const headers = new Headers({ [CONNECT_TOKEN_HEADER]: token });
        if (body !== undefined) {
            headers.set(`content-type`, `application/json`);
        }
        return app.request(`https://api.test/sandbox/shares${path}`, { method: `POST`, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    };
    const upload = (token: string, id: string, blobId: string, bytes: Uint8Array<ArrayBuffer>) =>
        app.request(`https://api.test/sandbox/shares/${id}/blobs/${blobId}`, { method: `POST`, headers: { [CONNECT_TOKEN_HEADER]: token }, body: bytes });
    const viewer = (path: string, json?: unknown, headers: Record<string, string> = {}) =>
        app.request(`${SHARE_ORIGIN}${path}`, {
            method: json === undefined ? `GET` : `POST`,
            headers: { "cf-connecting-ip": `203.0.113.7`, "user-agent": `e2e`, "content-type": `application/json`, ...headers },
            body: json === undefined ? undefined : JSON.stringify(json),
        });
    const list = async (token: string) => ShareListAnswerSchema.parse(await (await sandboxCall(token, `/list`, {})).json());
    const storedUnder = (id: string) => existsSync(join(storeRoot, `shares`, id));

    // A share committed at version 1: one file and its manifest.
    const publish = async (token: string, id: string, notifyLabel: string | null = null) => {
        expect((await sandboxCall(token, ``, { id, access: { kind: `link` }, expiresAt: null, notifyLabel })).status).toBe(200);
        expect((await upload(token, id, `f1-0`, bytesOf(100))).status).toBe(200);
        expect((await upload(token, id, `manifest-1`, bytesOf(10, 3))).status).toBe(200);
        expect((await sandboxCall(token, `/${id}/commit`, { version: 1, manifest: `manifest-1`, blobs: [`f1-0`] })).status).toBe(200);
    };

    beforeAll(async () => {
        container = await new GenericContainer(POSTGRES_IMAGE)
            .withEnvironment({ POSTGRES_USER: `app`, POSTGRES_PASSWORD: DB_PASSWORD, POSTGRES_DB: `app`, POSTGRES_INITDB_ARGS: `--no-sync` })
            .withExposedPorts(5432)
            .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
            .start();
        const databaseUrl = `postgresql://app:${DB_PASSWORD}@${container.getHost()}:${container.getMappedPort(5432)}/app`;
        await exec(`pnpm`, [`--filter`, `@intentic/prisma`, `migrate:deploy`], { cwd: repoRoot(import.meta.url), env: { ...process.env, DATABASE_URL: databaseUrl } });
        prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, max: 4 }) });
        const config = configSchema.parse({
            database: { url: databaseUrl },
            betterAuth: { secret: `e2e-secret` },
            webOrigin: `https://app.test`,
            api: { url: `https://api.test`, trustedIpHeader: `cf-connecting-ip` },
            admin: { emails: `ops@example.com` },
            log: { level: `silent`, pretty: `false` },
            share: { origin: SHARE_ORIGIN },
        });
        storeRoot = mkdtempSync(join(tmpdir(), `shared-links-e2e-`));
        deps = {
            ...shareDepsOf(config, prisma, pino({ level: `silent` }), fileShareStore(storeRoot)),
            now: () => now,
            mail: async (mail) => {
                mails.push(mail);
                return `sent`;
            },
            later: (_what, work) => void pending.push(work()),
        };
        app = new Hono();
        mountShares(app, deps);
        await seedPerson(`ada`, `ada@example.com`, [`token-laptop`]);
        await seedPerson(`bo`, `bo@example.com`, [`token-other`]);
    }, 240_000);

    afterAll(async () => {
        await prisma?.$disconnect();
        await container?.stop();
    });

    it(`lives a share's whole life through its routes`, async () => {
        const id = idOf(`life`);
        await publish(`token-laptop`, id, `Q4 report`);
        expect((await list(`token-laptop`)).limits.usedBytes).toBe(110);
        expect(await (await viewer(`/v1/shares/${id}`)).json()).toMatchObject({ state: `live`, gate: `none`, manifest: `manifest-1`, sender: { name: `ada` } });

        // An open, counted once, the owner mailed once.
        expect((await viewer(`/v1/shares/${id}/blobs/manifest-1`)).status).toBe(200);
        expect((await viewer(`/v1/shares/${id}/blobs/manifest-1`)).status).toBe(200);
        await settle();
        expect(mails.map((mail) => mail.subject)).toEqual([`Q4 report was opened`]);
        expect((await list(`token-laptop`)).shares[0]).toMatchObject({ views: 1 });

        // Version 2 swaps in; version 1's blobs go from the rows and the store.
        expect((await upload(`token-laptop`, id, `f2-0`, bytesOf(50))).status).toBe(200);
        expect((await upload(`token-laptop`, id, `manifest-2`, bytesOf(10))).status).toBe(200);
        expect((await sandboxCall(`token-laptop`, `/${id}/commit`, { version: 2, manifest: `manifest-2`, blobs: [`f2-0`] })).status).toBe(200);
        await settle();
        expect((await prisma.shareBlob.findMany({ where: { shareId: id }, orderBy: { blobId: `asc` } })).map((blob) => blob.blobId)).toEqual([`f2-0`, `manifest-2`]);
        expect(readdirSync(join(storeRoot, `shares`, id)).filter((name) => name.startsWith(`f1-0`))).toEqual([]);
        expect(await prisma.sharePurge.count()).toBe(0);

        // A report, the operators' list, a hold and its release.
        expect((await viewer(`/v1/shares/${id}/report`, { reason: `abuse`, secret: `k` })).status).toBe(200);
        const reported = await adminShares(prisma, deps.config, { state: `all`, limit: 10 }, now);
        expect(reported.shares.map((share) => [share.shareId, share.reportCount, share.sandboxName])).toEqual([[id, 1, `token-laptop`]]);
        await setShareHeld(prisma, id, { reason: `looking` }, now);
        expect(await (await viewer(`/v1/shares/${id}`)).json()).toEqual({ state: `held` });
        await setShareHeld(prisma, id, undefined, now);

        // Invite access, a mailed code traded for a pass, the blob fetched with it.
        expect((await sandboxCall(`token-laptop`, `/${id}/settings`, { access: { kind: `invite`, emails: [`cy@example.com`] } })).status).toBe(200);
        expect((await viewer(`/v1/shares/${id}/email-code`, { email: `cy@example.com` })).status).toBe(200);
        await settle();
        const code = /> *(\d{6}) *</u.exec(mails.at(-1)?.html ?? ``)?.[1] ?? ``;
        const verified = await viewer(`/v1/shares/${id}/email-verify`, { email: `cy@example.com`, code });
        expect(verified.status).toBe(200);
        const pass = SharePassSchema.parse(await verified.json());
        expect((await viewer(`/v1/shares/${id}/blobs/manifest-2`, undefined, { authorization: `Bearer ${pass.pass}` })).status).toBe(200);
        expect((await list(`token-laptop`)).shares[0]?.viewers.map((seen) => seen.email)).toEqual([`cy@example.com`]);

        // Taken down: the store emptied; 91 days on, the row goes too.
        expect((await sandboxCall(`token-laptop`, `/${id}/remove`)).status).toBe(200);
        await settle();
        expect(storedUnder(id)).toBe(false);
        expect(await (await viewer(`/v1/shares/${id}`)).json()).toEqual({ state: `removed` });
        now = new Date(now.getTime() + 91 * 24 * HOUR);
        expect(await sweepShares(prisma, deps.store, deps.logger, now)).toMatchObject({ dropped: 1 });
        expect(await prisma.share.count({ where: { id } })).toBe(0);
        expect(await prisma.sharePurge.count()).toBe(0);
    });

    it(`expires a share at its moment, its blobs let go by the sweep`, async () => {
        const id = idOf(`expiring`);
        expect((await sandboxCall(`token-laptop`, ``, { id, access: { kind: `link` }, expiresAt: now.getTime() + HOUR, notifyLabel: null })).status).toBe(200);
        expect((await upload(`token-laptop`, id, `manifest-1`, bytesOf(10))).status).toBe(200);
        expect((await sandboxCall(`token-laptop`, `/${id}/commit`, { version: 1, manifest: `manifest-1`, blobs: [] })).status).toBe(200);
        now = new Date(now.getTime() + 2 * HOUR);
        expect(await sweepShares(prisma, deps.store, deps.logger, now)).toMatchObject({ expired: 1 });
        expect(storedUnder(id)).toBe(false);
        expect(await (await viewer(`/v1/shares/${id}`)).json()).toEqual({ state: `expired` });
    });

    it(`takes a deleted sandbox's shares with it, and the trigger's purge empties the store`, async () => {
        const id = idOf(`orphan`);
        await publish(`token-other`, id);
        expect(storedUnder(id)).toBe(true);
        await prisma.sandbox.delete({ where: { tokenDigest: digestOf(`token-other`) } });
        expect(await prisma.share.count({ where: { id } })).toBe(0);
        expect(await prisma.shareBlob.count({ where: { shareId: id } })).toBe(0);
        expect(await prisma.sharePurge.findMany({ select: { shareId: true, key: true } })).toEqual([{ shareId: id, key: null }]);
        expect(await runSharePurges(prisma, deps.store, deps.logger)).toBe(1);
        expect(storedUnder(id)).toBe(false);
        expect(await prisma.sharePurge.count()).toBe(0);
    });

    it(`takes a deleted account's shares with it`, async () => {
        const id = idOf(`account`);
        await publish(`token-laptop`, id);
        await prisma.user.delete({ where: { id: `ada` } });
        expect(await prisma.share.count({ where: { id } })).toBe(0);
        expect(await prisma.sharePurge.count({ where: { shareId: id } })).toBe(1);
        await runSharePurges(prisma, deps.store, deps.logger);
        expect(storedUnder(id)).toBe(false);
    });
});
