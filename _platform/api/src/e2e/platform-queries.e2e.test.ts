import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { CompatSummarySchema } from "@intentic/api-contract/ingress";
import { FREE_TIER } from "@intentic/constants";
import { repoRoot } from "@intentic/constants/node";
import { PrismaClient } from "@intentic/prisma";
import { e2eTier } from "@intentic/testing/e2e";
import { PrismaPg } from "@prisma/adapter-pg";
import { pino } from "pino";
import { GenericContainer, type StartedTestContainer, Wait } from "testcontainers";
import { compatHttpRoutes, compatSummaryOf } from "../compat/compat.routes.js";
import { configSchema } from "../config.js";
import { DAY_MS, MINUTE_MS } from "../durations.js";
import { runRetention } from "../retention.js";
import { mailUnwatchedSetupFailures } from "../sandbox/setup-failure-email.js";
import { prismaCodeAllowances, takeCodeAllowance } from "../sign-in.js";

/* WHAT ONLY POSTGRES DECIDES, on real Postgres: the queries written so the database picks the rows and this process is
 * never handed the whole table. The retention sweep's unclaimed invites and old rows, the compat summary's latest
 * reports, the setup failures owed a mail, who of many at once takes the last of an allowance, and the indexes the
 * frequent lookups go by. Hermetic (Docker only). */
const tier = e2eTier(`the platform's own SQL on real Postgres: retention, the compat summary, the setup-failure mail, the lookups' indexes`, {
    enabledBy: `INTENTIC_E2E_HERMETIC`,
});

const exec = promisify(execFile);

// The pin the platform's own compose file runs.
const POSTGRES_IMAGE = `postgres:18.6-alpine3.24`;
const DB_USER = `app`;

const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY_MS);

describe.skipIf(!tier.runs)(tier.title, () => {
    let container: StartedTestContainer | undefined;
    let prisma: PrismaClient;

    beforeAll(async () => {
        container = await new GenericContainer(POSTGRES_IMAGE)
            .withEnvironment({ POSTGRES_USER: DB_USER, POSTGRES_PASSWORD: DB_USER, POSTGRES_DB: DB_USER, POSTGRES_INITDB_ARGS: `--no-sync` })
            // A server whose own zone is not UTC: the columns hold UTC without saying so, and every cutoff is a moment.
            .withCommand([`postgres`, `-c`, `timezone=Asia/Tokyo`])
            .withExposedPorts(5432)
            .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
            .start();
        const address = new URL(`postgresql://${container.getHost()}:${container.getMappedPort(5432)}/${DB_USER}`);
        address.username = DB_USER;
        address.password = DB_USER;
        const databaseUrl = address.href;
        await exec(`pnpm`, [`--filter`, `@intentic/prisma`, `migrate:deploy`], {
            cwd: repoRoot(import.meta.url),
            env: { ...process.env, DATABASE_URL: databaseUrl },
        });
        prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl, max: 4 }) });
    }, 240_000);

    afterAll(async () => {
        await prisma?.$disconnect();
        await container?.stop();
    });

    it(`drops an old invite whose address never got an account, and out-of-memory kills past the strikes' window`, async () => {
        for (const id of [`owner`, `member`]) {
            await prisma.user.create({ data: { id, email: `${id}@example.test`, name: id, emailVerified: true } });
        }
        const digest = createHash(`sha256`).update(`token`).digest(`hex`);
        const sandbox = await prisma.sandbox.create({
            data: { name: `box`, ownerId: `owner`, token: `token`, tokenDigest: digest, tunnelId: digest.slice(0, 12) },
        });
        await prisma.sandboxMember.createMany({
            data: [
                { sandboxId: sandbox.id, email: `member@example.test`, createdAt: daysAgo(400) },
                { sandboxId: sandbox.id, email: `nobody@example.test`, createdAt: daysAgo(91) },
                // A few hours inside the window, which a cutoff read in the server's own zone would miss.
                { sandboxId: sandbox.id, email: `recent@example.test`, createdAt: new Date(daysAgo(90).getTime() + 3 * 3_600_000) },
            ],
        });
        const machine = await prisma.hostedMachine.create({
            data: {
                sandboxId: sandbox.id,
                tier: FREE_TIER.id,
                cpuKind: FREE_TIER.cpuKind,
                cpus: FREE_TIER.cpus,
                memoryMb: FREE_TIER.memoryMb,
                volumeGb: FREE_TIER.volumeGb,
                appName: `app`,
                machineId: `m`,
                volumeId: `v`,
                region: `iad`,
            },
        });
        const killed = { hostedMachineId: machine.id, sandboxId: sandbox.id, tier: FREE_TIER.id, memoryMb: FREE_TIER.memoryMb };
        await prisma.hostedOom.createMany({
            data: [
                { ...killed, at: daysAgo(397) },
                { ...killed, at: daysAgo(395) },
            ],
        });

        expect(await runRetention(prisma)).toMatchObject({ invites: 1, ooms: 1 });
        const left = await prisma.sandboxMember.findMany({ orderBy: { email: `asc` }, select: { email: true } });
        expect(left.map((row) => row.email)).toEqual([`member@example.test`, `recent@example.test`]);
        expect(await prisma.hostedOom.count()).toBe(1);
    });

    it(`summarises compat reports from the latest of each sandbox as from all of them`, async () => {
        const now = new Date();
        // Every mix of run, install and rating, many a sandbox and entry, some sharing one instant and some too old.
        const reports = Array.from({ length: 4_000 }, (_, index) => {
            const roll = (salt: number, sides: number): number => createHash(`sha256`).update(`${index}:${salt}`).digest().readUInt32BE(0) % sides;
            return {
                sandboxHash: `sandbox-${roll(1, 25)}`,
                catalogId: `entry-${roll(2, 12)}`,
                op: [`run`, `run`, `install`][roll(3, 3)] ?? `run`,
                tier: `wine`,
                host: `linux`,
                ok: roll(4, 3) !== 0,
                rating: [null, null, `up`, `down`][roll(5, 4)] ?? null,
                createdAt: new Date(now.getTime() - roll(6, 190) * DAY_MS),
            };
        });
        await prisma.compatReport.createMany({ data: reports });
        const served = await compatHttpRoutes({ prisma, now: () => now }).request(`/summary`);
        const all = compatSummaryOf(await prisma.compatReport.findMany(), now);
        expect(Object.keys(all.entries)).toHaveLength(12);
        expect(CompatSummarySchema.parse(await served.json())).toEqual(all);
    });

    it(`mails a setup failure of the last day once, found by when its code ran out`, async () => {
        await prisma.user.create({ data: { id: `setter`, email: `setter@example.test`, name: `setter`, emailVerified: true } });
        const ago = (minutes: number): Date => new Date(Date.now() - minutes * MINUTE_MS);
        const setUp = async (name: string, minutesAgo: number, more: { lastSeenAt?: Date } = {}) => {
            const digest = createHash(`sha256`).update(name).digest(`hex`);
            // Claimed five minutes into its code's thirty, failed ten minutes later; made long before, as an owner's other sandboxes are.
            const failed = [{ check: `docker`, problem: `Docker is not running.`, remedy: `` }];
            await prisma.sandbox.create({
                data: {
                    name,
                    ownerId: `setter`,
                    token: name,
                    tokenDigest: digest,
                    tunnelId: digest.slice(0, 12),
                    createdAt: daysAgo(10),
                    setupCodeClaimedAt: ago(minutesAgo + 10),
                    setupCodeExpiresAt: ago(minutesAgo - 15),
                    setupReport: { stage: `preflight`, failed, at: ago(minutesAgo).toISOString() },
                    ...more,
                },
            });
        };
        await setUp(`failed`, 23 * 60);
        await setUp(`failed-long-ago`, 25 * 60);
        await setUp(`connected-since`, 60, { lastSeenAt: ago(30) });
        const config = configSchema.parse({ database: { url: `postgres://x` }, betterAuth: { secret: `s` }, webOrigin: `https://app.test` });
        const logger = pino({ level: `silent` });
        expect(await mailUnwatchedSetupFailures(prisma, config, logger)).toEqual({ mailed: 1 });
        expect(await prisma.sandbox.findMany({ where: { setupFailureEmailedAt: { not: null } }, select: { name: true } })).toEqual([{ name: `failed` }]);
        expect(await mailUnwatchedSetupFailures(prisma, config, logger)).toEqual({ mailed: 0 });
    });

    it(`gives an allowance's last to one of the many who ask for it at once, in a window new, open or ended`, async () => {
        const allowances = prismaCodeAllowances(prisma);
        const window = { max: 5, ms: 60 * MINUTE_MS };
        const start = new Date();
        const askedAtOnce = async (key: string, now: Date): Promise<number> =>
            (await Promise.all(Array.from({ length: 40 }, () => allowances.take(key, window, now)))).filter((answer) => answer.allowed).length;
        expect(await askedAtOnce(`race:new`, start)).toBe(5);
        expect(await askedAtOnce(`race:new`, new Date(start.getTime() + 59 * MINUTE_MS))).toBe(0);
        expect(await allowances.take(`race:new`, window, start)).toEqual({ allowed: false, retryAt: new Date(start.getTime() + window.ms) });
        expect(await askedAtOnce(`race:new`, new Date(start.getTime() + 60 * MINUTE_MS))).toBe(5);
        // Forty presses for one address in one moment mail one code, and leave the hour the other four.
        const presses = await Promise.all(Array.from({ length: 40 }, () => takeCodeAllowance(allowances, `ada@e2e.intentic.dev`, start)));
        expect(presses.filter(Boolean)).toHaveLength(1);
        // A minute at a time: asked at once, a later minute that lands first has its window open when an earlier one asks.
        const later: boolean[] = [];
        for (const minute of [1, 2, 3, 4, 5]) {
            later.push(await takeCodeAllowance(allowances, `ada@e2e.intentic.dev`, new Date(start.getTime() + minute * MINUTE_MS)));
        }
        expect(later).toEqual([true, true, true, true, false]);
    });

    it(`holds the indexes the frequent lookups go by, and none that no query reads`, async () => {
        const columnsOf = async (table: string): Promise<string[]> => {
            const indexes = await prisma.$queryRaw<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE tablename = ${table}`;
            return indexes.map((row) => row.indexdef.slice(row.indexdef.indexOf(`(`)));
        };
        // Every sign-in's account, the setup-failure sweep every two minutes, every upload's sum of the account's blobs.
        expect(await columnsOf(`account`)).toContain(`("providerId", "accountId")`);
        expect(await columnsOf(`sandbox`)).toContain(`("setupCodeExpiresAt")`);
        expect(await columnsOf(`share_blob`)).toContain(`("shareId", size)`);
        expect(await columnsOf(`share_purge`)).toEqual([`(id)`]);
    });
});
