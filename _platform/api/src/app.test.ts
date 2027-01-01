import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import type { HostReportInput } from "@intentic/api-contract";
import { Prisma, type PrismaClient } from "@intentic/prisma";
import { mintReachabilityGrant } from "@intentic/sandbox-contract/ingress-contract";
import { hybridPublicKeyText, hybridSigningKeyOf, newHybridSigningKey } from "@intentic/sandbox-contract/policy/platform-tokens/hybrid-token";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals, waitFor } from "@intentic/testing/bun";
import { call as callProcedure } from "@orpc/server";
import type { Logger } from "pino";
import { createApp } from "./app.js";
import { type Config, configSchema } from "./config.js";
import type { OrpcContext } from "./context.js";
import { reporterOf } from "./sandbox/host-report.js";
import { localWakeSignals, type WakeSignals } from "./sandbox/local-wake/wake-signals.js";
import { mintAdoptionTicket } from "./sandbox/recovery.js";
import { sandboxRoutes } from "./sandbox/sandbox.routes.js";
import { INGRESS_TEST_PRIVATE_KEY, testIngressConfig } from "./testing.js";

/* THE ROUTES MACHINES CALL, on the app as it is mounted, over a fake prisma: what each takes as proof, what it writes and
 * what it refuses. The rules behind them (which copy is active, which report is a repeat) have their own suites. */

// secrets.key is empty: encrypt/decrypt pass through as plaintext (payload and tokens stay plain strings).
const config = configSchema.parse({
    database: { url: `postgres://x`, poolMax: 10 },
    betterAuth: { secret: `s` },
    secrets: { key: `` },
    webOrigin: `https://app.test`,
    google: { clientId: ``, clientSecret: `` },
    email: { apiKey: ``, from: `` },
    intenticCloudflare: { apiToken: `cf-api`, zone: `intentic.dev`, reapDryRun: `true` },
    ingress: testIngressConfig,
    api: { url: `http://localhost:6480`, port: 6480, host: `127.0.0.1`, httpsKey: ``, httpsCert: `` },
    log: { level: `silent`, pretty: `false` },
});
const logger = { child: () => logger, info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } as unknown as Logger;

const TOKEN_DIGEST = createHash(`sha256`).update(`tok`).digest(`hex`);
const TUNNEL_ID = TOKEN_DIGEST.slice(0, 12);
const HOSTNAME = `sandbox-${TUNNEL_ID}.sbx.test`;
// The label is a literal on purpose: `ic` derives the same key on the machine from the same bytes.
const reportKeyOf = (token: string): string => createHmac(`sha256`, token).update(`intentic/host-report/v1`).digest(`hex`);
const REPORT_KEY = reportKeyOf(`tok`);
const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60_000);

type Tables = Record<string, Record<string, unknown>>;
// The sandbox table holding `row` for every lookup, its writes recorded; `more` adds to or replaces what it answers.
const registry = (row: object | null, more: Tables = {}) => {
    const sandbox = {
        findUnique: jest.fn().mockResolvedValue(row),
        findMany: jest.fn().mockResolvedValue(row === null ? [] : [row]),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: row === null ? 0 : 1 }),
        ...more[`sandbox`],
    };
    const nothing = { findUnique: jest.fn().mockResolvedValue(null), deleteMany: jest.fn().mockResolvedValue({ count: 0 }) };
    // SAFETY: these routes read and write the tables named here and no other; one that did would fail on the missing delegate.
    const prisma = { sleepWatch: nothing, sandboxTombstone: nothing, platformIdentity: nothing, ...more, sandbox } as unknown as PrismaClient;
    return { prisma, sandbox, written: () => sandbox.updateMany.mock.calls.at(-1)?.[0].data };
};
type Registry = ReturnType<typeof registry>;

interface Ask {
    readonly token?: string;
    readonly key?: string | undefined;
    readonly config?: Config;
    readonly hub?: WakeSignals;
    readonly signal?: AbortSignal;
}
const post = ({ prisma }: Pick<Registry, "prisma">, path: string, body: unknown, ask: Ask = {}) =>
    createApp(ask.config ?? config, prisma, logger, ask.hub).app.request(path, {
        method: `POST`,
        headers: {
            "content-type": `application/json`,
            ...(ask.token === undefined ? {} : { "x-intentic-connect": ask.token }),
            ...(ask.key === undefined ? {} : { authorization: `Bearer ${ask.key}` }),
        },
        body: JSON.stringify(body),
        ...(ask.signal === undefined ? {} : { signal: ask.signal }),
    });

afterEach(() => {
    jest.useRealTimers();
    unstubAllGlobals();
});

/* What every one of these routes does with a request that proves nothing: 400 before the database is read, and the same
 * 404 for a token no sandbox holds. */
describe.each<[string, object]>([
    [`/sandbox/announce`, { daemonUrl: `https://${HOSTNAME}` }],
    [`/sandbox/boot-report`, { reach: `reachable` }],
    [`/sandbox/farewell`, {}],
    [`/sandbox/presentation`, {}],
    [`/sandbox/local-dns/confirm`, { challenge: `digest` }],
])(`POST %s`, (path, body) => {
    it(`refuses a missing token unread and an unknown one with no oracle`, async () => {
        const table = registry(null);
        expect((await post(table, path, body)).status).toBe(400);
        expect(table.sandbox.findUnique).not.toHaveBeenCalled();
        expect(table.sandbox.updateMany).not.toHaveBeenCalled();
        const unknown = await post(table, path, body, { token: `nope` });
        expect(unknown.status).toBe(404);
        expect(await unknown.json()).toEqual({ error: `unknown sandbox` });
    });
});

it.each<[string, object]>([
    [`/sandbox/announce`, { daemonUrl: `http://insecure.example.com` }],
    [`/sandbox/boot-report`, { reach: `probably` }],
    [`/sandbox/local-dns/confirm`, {}],
    [`/setup/report`, { code: `abc`, stage: `not-a-stage` }],
    [`/host-report/claim`, { code: `` }],
    [`/host-report/wakes`, { asks: [] }],
    [`/host-report`, { sandbox: TUNNEL_ID, report: { stage: `resting` } }],
])(`POST %s refuses a malformed body before touching the database`, async (path, body) => {
    const table = registry({ id: `s1` });
    expect((await post(table, path, body, { token: `tok`, key: REPORT_KEY })).status).toBe(400);
    expect(table.sandbox.findUnique).not.toHaveBeenCalled();
    expect(table.sandbox.findMany).not.toHaveBeenCalled();
});

describe(`a setup code`, () => {
    // The reachability grant was signed at mint and stored in the payload, so the claim is a pure read.
    const minted = (over: object = {}) => ({
        id: `s1`,
        token: `tok`,
        setupCodeExpiresAt: new Date(Date.now() + 60_000),
        setupCodeClaimedAt: null,
        setupClaimedBy: null,
        removedAt: null,
        setupPayload: JSON.stringify({ SANDBOX_GRANT: `ig1.stored-grant`, INGRESS_URL: `https://ingress.sbx.test`, OWNER_EMAIL: `owner@example.com` }),
        ...over,
    });
    const claim = ({ prisma }: Registry, fields = ``) =>
        createApp(config, prisma, logger).app.request(`/setup/claim`, {
            method: `POST`,
            headers: { "content-type": `application/x-www-form-urlencoded` },
            body: `code=abc${fields}`,
        });

    it(`redeems to the grant minted with it and one pairing for the computer, and clears the last run's report`, async () => {
        const table = registry(minted());
        const res = await claim(table);
        expect(res.status).toBe(200);
        const values = Object.fromEntries((await res.text()).split(`\n`).map((line) => line.split(/=(.*)/su).slice(0, 2)));
        expect(values).toMatchObject({
            CONNECT_TOKEN: `tok`,
            SANDBOX_GRANT: `ig1.stored-grant`,
            INGRESS_URL: `https://ingress.sbx.test`,
            // The editor this platform serves, which the sandbox's CORS allowlist must name.
            WEB_ORIGIN: `https://app.test`,
            SYNC_PAIR_TOKEN: expect.stringMatching(/^[\w-]{20,}$/u),
            HOST_PAIR_TOKEN: values[`SYNC_PAIR_TOKEN`],
        });
        expect(table.sandbox.update.mock.calls[0]?.[0].data).toEqual({ setupCodeClaimedAt: expect.any(Date), setupReport: Prisma.DbNull });
    });

    it(`answers 404 once expired, to a claim and to a report, and writes nothing`, async () => {
        const table = registry(minted({ setupCodeExpiresAt: new Date(Date.now() - 1) }));
        expect((await claim(table)).status).toBe(404);
        expect((await post(table, `/setup/report`, { code: `abc`, stage: `preflight` })).status).toBe(404);
        expect(table.sandbox.update).not.toHaveBeenCalled();
    });

    it(`takes the run's report, stamped by the platform's own clock`, async () => {
        const table = registry(minted());
        const failed = [{ check: `Docker`, problem: `the docker daemon is not running.`, remedy: `start Docker, then re-run.` }];
        expect((await post(table, `/setup/report`, { code: `abc`, stage: `preflight`, failed, at: `1999-01-01` })).status).toBe(200);
        expect(table.sandbox.update).toHaveBeenLastCalledWith({
            where: { id: `s1` },
            data: { setupReport: { stage: `preflight`, failed, at: expect.stringMatching(/^20\d{2}-/u) } },
        });
        await post(table, `/setup/report`, { code: `abc`, stage: `pulling-image` });
        expect(table.sandbox.update.mock.calls[1]?.[0].data.setupReport.failed).toEqual([]);
    });

    /* ONE PASTED COMMAND, ONE COPY (2026-10-05): run in PowerShell and in WSL it used to start two containers on one token. */
    it(`is held to the first machine that names itself`, async () => {
        const first = registry(minted());
        expect((await claim(first, `&host=ROG&os=windows&instance=run-1`)).status).toBe(200);
        const held = first.sandbox.update.mock.calls[0]?.[0].data.setupClaimedBy;
        expect(held).toEqual({ host: `ROG`, os: `windows`, instance: `run-1`, at: expect.any(String) });

        const claimed = minted({ setupCodeClaimedAt: minutesAgo(5), setupClaimedBy: held });
        const second = registry(claimed);
        const refused = await claim(second, `&host=rog&os=linux`);
        expect(refused.status).toBe(409);
        const sentence = await refused.text();
        expect(sentence).toContain(`already used on ROG (windows) 5 minutes ago`);
        expect(sentence).not.toContain(`CONNECT_TOKEN`);
        expect(second.sandbox.update).not.toHaveBeenCalled();

        // The same machine runs it again, whatever case it spells its name in, and stays the one on record.
        expect((await claim(second, `&host=rog&os=windows`)).status).toBe(200);
        expect(second.sandbox.update.mock.calls[0]?.[0].data).not.toHaveProperty(`setupClaimedBy`);
        // An `ic` too old to name its machine cannot be compared; a copy that reported its removal holds nothing.
        expect((await claim(second)).status).toBe(200);
        expect((await claim(registry({ ...claimed, removedAt: new Date() }), `&host=omen&os=windows`)).status).toBe(200);
    });
});

describe(`the machine's own report`, () => {
    const fixing: HostReportInput = {
        source: `agent`,
        machine: `rog`,
        os: `windows`,
        stage: `fixing`,
        doing: `Starting Docker Desktop`,
        checks: [{ id: `docker-app`, label: `Docker Desktop`, state: `fixing`, problem: `Docker Desktop is not running.`, fix: `auto` }],
    };
    const row = (over: object = {}) => ({ id: `s1`, token: `tok`, tokenDigest: TOKEN_DIGEST, hostReport: null, hosted: null, ...over });
    const report = (table: Registry, key: string | undefined, body = fixing) => post(table, `/host-report`, { sandbox: TUNNEL_ID, report: body }, { key });

    it(`redeems a live fix code for the key it is signed with, as often as it is run`, async () => {
        const table = registry({ id: `s1`, tunnelId: TUNNEL_ID, token: `tok`, fixCodeExpiresAt: new Date(Date.now() + 60_000), removedAt: null, hosted: null });
        for (let run = 0; run < 2; run += 1) {
            expect(await (await post(table, `/host-report/claim`, { code: `Fix0Code123` })).json()).toEqual({ sandbox: TUNNEL_ID, key: REPORT_KEY });
        }
        expect(table.sandbox.update).not.toHaveBeenCalled();
    });

    it.each<[string, object | null]>([
        [`unknown`, null],
        [`expired`, { fixCodeExpiresAt: new Date(Date.now() - 1) }],
        [`never minted`, { fixCodeExpiresAt: null }],
        [`on a removed sandbox`, { removedAt: new Date() }],
        [`on a hosted sandbox`, { hosted: { id: `h1` } }],
    ])(`404s a fix code that is %s, with the same words`, async (_case, over) => {
        const live = { id: `s1`, tunnelId: TUNNEL_ID, token: `tok`, fixCodeExpiresAt: new Date(Date.now() + 60_000), removedAt: null, hosted: null };
        const res = await post(registry(over === null ? null : { ...live, ...over }), `/host-report/claim`, { code: `Fix0Code123` });
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: `fix code invalid or expired` });
    });

    it(`lands in its reporter's slot beside the other environment's, pinned to the token its key was checked against`, async () => {
        const windows = { ...fixing, at: new Date().toISOString() };
        const wsl: HostReportInput = { ...fixing, os: `wsl`, env: `Ubuntu` };
        const table = registry(row({ hostReport: windows }));
        expect((await report(table, REPORT_KEY, wsl)).status).toBe(204);
        expect(table.sandbox.updateMany).toHaveBeenCalledWith({
            where: { id: `s1`, tokenDigest: TOKEN_DIGEST },
            data: { hostReport: { reporters: { [reporterOf(wsl)]: { ...wsl, at: expect.stringMatching(/^20\d{2}-/u) }, [reporterOf(fixing)]: windows } } },
        });
        // Its own repeat inside the interval is answered the same and not stored, so `ic` never retries it.
        expect((await report(registry(row({ hostReport: windows }), { sandbox: { updateMany: jest.fn().mockRejectedValue(new Error(`written`)) } }), REPORT_KEY)).status).toBe(204);
        // The token rotated between the read and the write.
        expect((await report(registry(row(), { sandbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } }), REPORT_KEY)).status).toBe(401);
    });

    it.each<[string, string | undefined, object | null, number]>([
        [`another sandbox's key`, reportKeyOf(`other`), row(), 401],
        [`a prefix of the key`, REPORT_KEY.slice(0, 32), row(), 401],
        [`the connect token itself`, `tok`, row(), 401],
        [`no key`, undefined, row(), 401],
        [`the key of a sandbox nobody knows`, REPORT_KEY, null, 401],
        [`the right key of a hosted sandbox`, REPORT_KEY, row({ hosted: { id: `h1` } }), 404],
    ])(`is refused under %s, and writes nothing`, async (_case, key, held, status) => {
        const table = registry(held);
        expect((await report(table, key)).status).toBe(status);
        expect(table.sandbox.updateMany).not.toHaveBeenCalled();
    });
});

describe(`POST /host-report/wakes`, () => {
    const asks = [{ sandbox: TUNNEL_ID, key: REPORT_KEY }];
    const foreign = [{ sandbox: TUNNEL_ID, key: reportKeyOf(`other`) }];
    // A sleeper's row, its wake asked for `at`, its machine's check-in stamped `checkedAt`.
    const sleeper = (at: Date | null, checkedAt: Date | null = new Date()) => ({ id: `s1`, tunnelId: TUNNEL_ID, token: `tok`, wakeRequestedAt: at, sleepCheckedAt: checkedAt });

    it(`hands out a recent request once, clearing exactly the stamp it read`, async () => {
        const row = sleeper(minutesAgo(0.1));
        const table = registry(row);
        expect(await (await post(table, `/host-report/wakes`, { asks })).json()).toEqual({ wake: [TUNNEL_ID] });
        expect(table.sandbox.updateMany).toHaveBeenCalledWith({ where: { id: `s1`, wakeRequestedAt: row.wakeRequestedAt }, data: { wakeRequestedAt: null } });
        // A newer ask took it first.
        table.sandbox.updateMany.mockResolvedValue({ count: 0 });
        expect(await (await post(table, `/host-report/wakes`, { asks })).json()).toEqual({ wake: [] });
        // Nobody waits any longer for one past its lifetime.
        expect(await (await post(registry(sleeper(minutesAgo(11))), `/host-report/wakes`, { asks })).json()).toEqual({ wake: [] });
    });

    it(`hands nothing to a key that does not match, and neither clears nor stamps anything for it`, async () => {
        const table = registry(sleeper(minutesAgo(0.1), null));
        const hub = localWakeSignals();
        expect(await (await post(table, `/host-report/wakes`, { asks: foreign, waitMs: 5000 }, { hub })).json()).toEqual({ wake: [] });
        expect(table.sandbox.updateMany).not.toHaveBeenCalled();
        expect(hub.waiting()).toBe(0);
    });

    it(`stamps a proved sleeper's check-in at most once a minute, and hands out its wake even when the stamp fails`, async () => {
        const due = registry(sleeper(null, minutesAgo(1.1)));
        await post(due, `/host-report/wakes`, { asks });
        expect(due.sandbox.updateMany.mock.calls).toEqual([[{ where: { id: { in: [`s1`] } }, data: { sleepCheckedAt: expect.any(Date) } }]]);
        const fresh = registry(sleeper(null));
        await post(fresh, `/host-report/wakes`, { asks });
        expect(fresh.sandbox.updateMany).not.toHaveBeenCalled();
        const failing = registry(sleeper(minutesAgo(0.1), minutesAgo(1.1)), {
            sandbox: { updateMany: jest.fn(({ data }) => (`sleepCheckedAt` in data ? Promise.reject(new Error(`deadlock`)) : Promise.resolve({ count: 1 }))) },
        });
        expect(await (await post(failing, `/host-report/wakes`, { asks })).json()).toEqual({ wake: [TUNNEL_ID] });
    });

    /* A HELD ASK (2026-10-19) is answered the moment somebody asks for one of its sandboxes, or with nothing once its time
     * is up. One row stands in for the table, so the wake route's stamp and the held ask's reads and clear meet. */
    describe(`held`, () => {
        const sleeping = () => {
            let stamp: Date | null = null;
            const table = registry(null, {
                sandbox: {
                    findFirst: jest.fn().mockResolvedValue({ id: `s1`, tunnelId: TUNNEL_ID, ownerId: `u1`, removedAt: null, hosted: null }),
                    update: jest.fn(async ({ data }: { data: { wakeRequestedAt: Date } }) => {
                        stamp = data.wakeRequestedAt;
                        return {};
                    }),
                    findMany: jest.fn(async () => [sleeper(stamp)]),
                    updateMany: jest.fn(async ({ where }: { where: { wakeRequestedAt: Date } }) => {
                        const mine = stamp !== null && where.wakeRequestedAt.getTime() === stamp.getTime();
                        stamp = mine ? null : stamp;
                        return { count: mine ? 1 : 0 };
                    }),
                },
            });
            const hub = localWakeSignals();
            const context = {
                prisma: table.prisma,
                config,
                logger,
                user: { id: `u1`, email: `owner@example.com`, name: `o`, image: null, emailVerified: true },
                wakeSignals: hub,
            } as OrpcContext; // SAFETY: sandbox.wake on an own-machine sandbox reads these and nothing else.
            const gone = new AbortController();
            return {
                table,
                hub,
                gone,
                requested: () => stamp,
                // The browser's wake, through the oRPC route itself, on the hub the held ask waits on.
                wake: () => callProcedure(sandboxRoutes.wake, { sandboxId: `s1` }, { context }),
                ask: (waitMs: number) => Promise.resolve(post(table, `/host-report/wakes`, { asks, waitMs }, { hub, signal: gone.signal })),
            };
        };

        it(`answers a wake requested meanwhile, well before its deadline`, async () => {
            const { hub, ask, wake, requested } = sleeping();
            jest.useFakeTimers();
            const asked = ask(5000);
            await waitFor(() => expect(hub.waiting()).toBe(1));
            await wake();
            // No timer has moved: the signal alone ended the hold.
            expect(await (await asked).json()).toEqual({ wake: [TUNNEL_ID], held: true });
            expect(requested()).toBeNull();
            expect(hub.waiting()).toBe(0);
        });

        it(`answers nothing once its wait is up, and at once when it names none`, async () => {
            const { table, hub, ask } = sleeping();
            expect(await (await ask(0)).json()).toEqual({ wake: [] });
            jest.useFakeTimers();
            let answered = false;
            const asked = ask(150).then((res) => {
                answered = true;
                return res;
            });
            await advanceTimersByTimeAsync(149);
            expect(answered).toBe(false);
            await advanceTimersByTimeAsync(1);
            expect(await (await asked).json()).toEqual({ wake: [], held: true });
            expect(table.sandbox.updateMany).not.toHaveBeenCalled();
            expect(hub.waiting()).toBe(0);
        });

        it(`lets go of a machine that went away, and leaves the request it was reading for the next ask`, async () => {
            const { table, hub, gone, ask, wake, requested } = sleeping();
            jest.useFakeTimers();
            const asked = ask(5000);
            await waitFor(() => expect(hub.waiting()).toBe(1));
            // The connection drops while the look the wake set off is reading.
            table.sandbox.findMany.mockImplementationOnce(async () => {
                gone.abort();
                return [sleeper(requested())];
            });
            await wake();
            await asked;
            expect(requested()).not.toBeNull();
            expect(hub.waiting()).toBe(0);

            const idle = sleeping();
            const left = idle.ask(5000);
            await waitFor(() => expect(idle.hub.waiting()).toBe(1));
            idle.gone.abort();
            await left;
            expect(idle.hub.waiting()).toBe(0);
        });
    });
});

it(`answers a sandbox's name and logo with the digest an announce carries for the pair`, async () => {
    const named = await post(registry({ name: `radarsu-intentic`, image: `data:image/webp;base64,AA==` }), `/sandbox/presentation`, {}, { token: `tok` });
    expect(await named.json()).toEqual({ name: `radarsu-intentic`, image: `data:image/webp;base64,AA==`, digest: `02b432befa9d920e3ee21b6ef5d0a5e6` });
    const bare = await post(registry({ name: `workspace`, image: null }), `/sandbox/presentation`, {}, { token: `tok` });
    expect(await bare.json()).toEqual({ name: `workspace`, digest: `d2e9f563419699d12f7be092973f94a2` });
});

it(`a farewell stamps the removal, drops the address and what the platform held while the sandbox slept`, async () => {
    const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
    const table = registry({ id: `s1` }, { sleepWatch: { deleteMany } });
    expect((await post(table, `/sandbox/farewell`, { removedBy: `radarsu-rog` }, { token: `tok` })).status).toBe(200);
    expect(table.sandbox.updateMany).toHaveBeenCalledWith({
        where: { tokenDigest: TOKEN_DIGEST },
        data: { removedAt: expect.any(Date), removedBy: `radarsu-rog`, daemonUrl: null },
    });
    expect(deleteMany).toHaveBeenCalledWith({ where: { sandbox: { tokenDigest: TOKEN_DIGEST } } });
    await post(table, `/sandbox/farewell`, {}, { token: `tok` });
    expect(table.written()).toMatchObject({ removedBy: null });
});

describe(`POST /sandbox/announce`, () => {
    const daemonUrl = `https://sandbox-abc.intentic.dev`;
    const row = (over: object = {}) => ({
        id: `s1`,
        name: `workspace`,
        image: null,
        setupPayload: null,
        daemonUrl: null,
        hosted: null,
        firstAnnouncedAt: new Date(0),
        firstTurnAt: null,
        firstModelAt: null,
        firstMessageAt: null,
        seenInstances: null,
        duplicateSince: null,
        secondHost: null,
        secondDroppedAt: null,
        ...over,
    });
    const announce = (table: Registry, body: object = {}, ask: Ask = {}) => post(table, `/sandbox/announce`, { daemonUrl, ...body }, { token: `tok`, ...ask });

    it(`writes where the daemon answers and what it is, pinned to its token, and clears what an earlier one left`, async () => {
        const deleteMany = jest.fn().mockResolvedValue({ count: 1 });
        const table = registry(row(), { sleepWatch: { deleteMany } });
        expect((await announce(table, { version: `1.62.0-rc.1+build.7`, tokens: [`sp2`, `pa2`, `xx9`] })).status).toBe(200);
        const written = {
            daemonUrl,
            daemonVersion: `1.62.0-rc.1+build.7`,
            // Only the version-2 tokens this platform knows.
            daemonTokens: [`pa2`, `sp2`],
            answersOwnDomains: false,
            saysSteps: false,
            lastSeenAt: expect.any(Date),
            announceRefusal: Prisma.DbNull,
            removedAt: null,
            removedBy: null,
        };
        expect(table.sandbox.updateMany).toHaveBeenCalledWith({ where: { id: `s1`, tokenDigest: TOKEN_DIGEST }, data: written });
        // Awake again: nothing it let the platform hold while it slept is held any longer.
        expect(deleteMany).toHaveBeenCalledWith({ where: { sandboxId: `s1` } });
        // A daemon rolled back to one that names neither keeps neither; a version that is not one costs it nothing.
        for (const version of [undefined, `latest`, `1.2.3 ; drop table`, 42]) {
            expect((await announce(table, { version })).status).toBe(200);
            expect(table.written()).toMatchObject({ daemonVersion: null, daemonTokens: [] });
        }
    });

    it(`refuses a token revoked after its lookup, and says for good that a sandbox was deleted`, async () => {
        const revoked = registry(row(), { sandbox: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) } });
        expect((await announce(revoked)).status).toBe(404);
        // A registry that forgot the sandbox says 404 and the daemon keeps asking; 410 is final.
        const deleted = registry(null, { sandboxTombstone: { findUnique: jest.fn().mockResolvedValue({ tunnelId: TUNNEL_ID }) } });
        expect((await announce(deleted)).status).toBe(410);
    });

    it(`names the owner's domain to a daemon that answers at one, and stops showing it live for an older one`, async () => {
        const ownDomain = { domain: `dev.acme.test`, certificate: `held`, readyAt: new Date(0), servedAt: new Date(0) };
        const served = jest.fn().mockResolvedValue({ count: 1 });
        const table = registry(row({ ownDomain }), { sandboxDomain: { updateMany: served } });
        expect(await (await announce(table, { ownDomains: true })).json()).toMatchObject({ ownDomain: `dev.acme.test` });
        expect(table.written()).toMatchObject({ answersOwnDomains: true });
        expect(await (await announce(table)).json()).not.toHaveProperty(`ownDomain`);
        expect(served.mock.calls).toEqual([[{ where: { sandboxId: `s1`, domain: `dev.acme.test` }, data: { servedAt: null } }]]);
    });

    it(`writes the first finished turn once, and never later than the announce that brought it`, async () => {
        const finished = Date.parse(`2026-11-21T14:30:00Z`);
        const turnWritten = async (stored: Date | null, firstTurnAt: unknown) => {
            const table = registry(row({ firstTurnAt: stored }));
            expect((await announce(table, { firstTurnAt })).status).toBe(200);
            return table.written();
        };
        expect((await turnWritten(null, finished)).firstTurnAt).toEqual(new Date(finished));
        const ahead = await turnWritten(null, Date.now() + 3 * 60 * 60_000);
        expect(ahead.firstTurnAt).toEqual(ahead.lastSeenAt);
        expect(await turnWritten(new Date(finished), finished - 60_000)).not.toHaveProperty(`firstTurnAt`);
        expect(await turnWritten(null, `yesterday`)).not.toHaveProperty(`firstTurnAt`);
    });

    it(`writes the steps before it the same way, and whether the daemon is new enough to name them`, async () => {
        const [firstModelAt, firstMessageAt] = [Date.parse(`2027-01-01T10:00:00Z`), Date.parse(`2027-01-01T10:05:00Z`)];
        const table = registry(row());
        await announce(table, { saysSteps: true, firstModelAt, firstMessageAt });
        expect(table.written()).toMatchObject({ saysSteps: true, firstModelAt: new Date(firstModelAt), firstMessageAt: new Date(firstMessageAt) });
        const older = registry(row({ firstModelAt: new Date(0) }));
        await announce(older, { firstModelAt });
        expect(older.written()).toMatchObject({ saysSteps: false });
        expect(older.written()).not.toHaveProperty(`firstModelAt`);
    });

    it(`marks two copies running side by side on one token`, async () => {
        const seenInstances = [
            { instance: `pwsh`, host: `ROG`, os: `windows`, firstAt: minutesAgo(70).toISOString(), at: minutesAgo(5).toISOString() },
            { instance: `wsl`, host: `rog`, os: `linux`, firstAt: minutesAgo(65).toISOString(), at: minutesAgo(62).toISOString() },
        ];
        const table = registry(row({ seenInstances }));
        await announce(table, { instance: `wsl`, host: `rog`, os: `linux` });
        const written = table.sandbox.updateMany.mock.calls[0]?.[0].data;
        expect(written.seenInstances.map((copy: { instance: string }) => copy.instance)).toEqual([`wsl`, `pwsh`]);
        expect(written.duplicateSince).toEqual(written.lastSeenAt);
    });

    it(`tells a copy whether it is the active one, and moves the active host only on a newer takeover`, async () => {
        const activeHost = { host: `RADARSU-ROG`, os: `archlinux`, manager: `ic`, since: minutesAgo(60).toISOString() };
        const table = registry(row({ activeHost, activeEpoch: 4 }));
        const copy = { instance: `z`, host: `z440`, os: `linux`, manager: `compose` };
        expect(await (await announce(table, copy)).json()).toMatchObject({ active: false, activeHost, activeEpoch: 4 });
        expect(table.sandbox.updateMany).toHaveBeenCalledTimes(1);

        const at = minutesAgo(1).getTime();
        const answer = await (await announce(table, { ...copy, takeover: { v: 1, at, by: `claim`, machineId: `m-z440`, host: `z440` } })).json();
        const moved = { machineId: `m-z440`, host: `z440`, os: `linux`, manager: `compose`, since: new Date(at).toISOString() };
        expect(answer).toMatchObject({ active: true, activeHost: moved, activeEpoch: 5 });
        // Guarded by the epoch it was read at. A person's word ends what an earlier takeover by a named computer left.
        expect(table.sandbox.updateMany).toHaveBeenLastCalledWith({
            where: { id: `s1`, activeEpoch: 4 },
            data: { activeHost: moved, activeEpoch: 5, takenOver: Prisma.DbNull },
        });
    });

    // Every sandbox learns the keys that verify the platform's assertions here, so a rotation reaches it within the hour.
    it(`answers with the database's identity, the row's id and the public halves of the configured keys`, async () => {
        const keys = generateKeyPairSync(`ed25519`, { publicKeyEncoding: { type: `spki`, format: `pem` }, privateKeyEncoding: { type: `pkcs8`, format: `pem` } });
        const seed = newHybridSigningKey();
        const signing = { config: { ...config, identity: { signingKey: keys.privateKey, signingKeyPq: seed } } };
        const answer = {
            ok: true,
            platformId: `s1`,
            identityKey: keys.publicKey,
            identityKeyPq: hybridPublicKeyText(hybridSigningKeyOf(seed).public),
            presentationDigest: `d2e9f563419699d12f7be092973f94a2`,
            // No second computer named, and said so.
            second: {},
        };
        const known = registry(row(), { platformIdentity: { findUnique: jest.fn().mockResolvedValue({ id: 1, identity: `id-1`, createdAt: new Date(0) }) } });
        expect(await (await announce(known, {}, signing)).json()).toEqual({ ...answer, identity: `id-1` });
        // A database that cannot say which it is costs the announce that one field.
        const unsure = registry(row(), { platformIdentity: { findUnique: jest.fn().mockRejectedValue(new Error(`no such relation`)) } });
        expect(await (await announce(unsure, {}, signing)).json()).toEqual(answer);
    });

    const fabricless = { ...config, ingress: { ...config.ingress, signingKey: `` } };
    it.each<[string, object, string, number, Config]>([
        [`the address its token derives, once the platform handed it a grant`, { setupPayload: `{}` }, `https://${HOSTNAME}`, 200, config],
        [`any other address then`, { setupPayload: `{}` }, `https://evil.example`, 409, config],
        [`any other address for a hosted machine`, { hosted: { id: `h1` } }, `https://evil.example`, 409, config],
        [`anywhere at first, where nothing predicts it`, {}, `https://self-hosted.example`, 200, config],
        [`another address than the first`, { daemonUrl: `https://self-hosted.example` }, `https://evil.example`, 409, config],
        [`anywhere on a platform with no reachability fabric`, { setupPayload: `{}` }, `https://self-hosted.example`, 200, fabricless],
    ])(`answers an announce at %s`, async (_case, held, url, status, platform) => {
        const table = registry(row(held));
        expect((await announce(table, { daemonUrl: url }, { config: platform })).status).toBe(status);
        // A refusal is recorded and moves nothing else.
        expect(Object.keys(table.written()).includes(`daemonUrl`)).toBe(status === 200);
        expect(table.sandbox.updateMany).toHaveBeenCalledTimes(1);
    });
});

// The whole body is read through the contract's schema: a hand-kept list of fields once dropped `retrying` and `drift`.
it(`a boot report stores every field the daemon sends under the platform's own clock, and nothing the contract does not state`, async () => {
    const sent = {
        reach: `unreachable`,
        detail: `no tunnel`,
        retrying: false,
        boot: { ready: false, step: `Opening the tunnel`, done: 3, total: 9 },
        cpu: { throttledMs: 1200, throttledPeriods: 4 },
        drift: [{ key: `ingress`, missing: [`INGRESS_URL`], enables: `its address`, lost: `reach`, repair: `run setup again` }],
    };
    const table = registry({ id: `s1` });
    expect((await post(table, `/sandbox/boot-report`, { ...sent, at: `1999-01-01T00:00:00.000Z`, secret: `not stored` }, { token: `tok` })).status).toBe(200);
    expect(table.sandbox.updateMany).toHaveBeenCalledWith({
        where: { tokenDigest: TOKEN_DIGEST },
        data: { bootReport: { ...sent, at: expect.stringMatching(/^20\d{2}-/u) } },
    });
});

// The one thing a unit test can usefully hold about Google sign-in: a 404 is the plugin missing.
it(`one-tap sign-in is mounted, and refuses a token Google did not sign`, async () => {
    const google = { ...config, google: { ...config.google, clientId: `client-id.apps.googleusercontent.com`, clientSecret: `s` } };
    const { status } = await post(registry(null), `/api/auth/one-tap/callback`, { idToken: `not-a-google-token` }, { config: google });
    expect(status).not.toBe(404);
    expect(status).toBeGreaterThanOrEqual(400);
});

/* The edge's one question back. The 404 body is the only answer it refuses a tunnel on, and absence is not deletion: a
 * restored database knows nothing of a sandbox still holding this platform's grant. */
it.each<[string, string, object | null, boolean, number, object]>([
    [`a sandbox on its owner's machine`, TUNNEL_ID, { id: `s1`, hosted: null }, false, 200, { ok: true, lane: `tunnel` }],
    [`a hosted one`, TUNNEL_ID, { id: `s1`, hosted: { id: `h1` } }, false, 200, { ok: true, lane: `hosted` }],
    [`a deleted one`, TUNNEL_ID, null, true, 404, { error: `deleted sandbox`, deleted: true }],
    [`one it never knew`, TUNNEL_ID, null, false, 200, { ok: true, lane: `tunnel`, known: false }],
    [`what is no sandbox id`, `ABCDEF012345`, { id: `s1`, hosted: null }, false, 404, { error: `not a sandbox id` }],
])(`GET /api/reachability of %s, with no credential`, async (_case, id, row, tombstoned, status, body) => {
    const { prisma } = registry(row, { sandboxTombstone: { findUnique: jest.fn().mockResolvedValue(tombstoned ? { tunnelId: id } : null) } });
    const res = await createApp(config, prisma, logger).app.request(`/api/reachability/${id}`);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual(body);
});

it(`GET /api/identity answers which database this is, and 503 when it cannot say, never an identity made up for it`, async () => {
    const ask = (findUnique: unknown) =>
        createApp(config, registry(null, { platformIdentity: { findUnique } }).prisma, logger).app.request(`/api/identity`);
    const known = await ask(jest.fn().mockResolvedValue({ id: 1, identity: `id-1`, createdAt: new Date(`2026-10-01T22:42:40.466Z`) }));
    expect(await known.json()).toEqual({ identity: `id-1`, since: `2026-10-01T22:42:40.466Z` });
    expect((await ask(jest.fn().mockRejectedValue(new Error(`connection refused`)))).status).toBe(503);
});

// recovery.ts decides; this pins what the route reads and how it answers.
it(`POST /sandbox/adopt makes the row again, and answers a refusal with its status`, async () => {
    const body = {
        ticket: mintAdoptionTicket(INGRESS_TEST_PRIVATE_KEY, { sandboxId: TUNNEL_ID, userId: `u1`, issuedAtMs: Date.now() }),
        grant: mintReachabilityGrant(INGRESS_TEST_PRIVATE_KEY, TUNNEL_ID, Date.now()),
        daemonUrl: `https://${HOSTNAME}`,
        owner: `owner@example.com`,
        name: `intentic`,
        version: `1.2.3`,
    };
    const forgotten = (tombstone: object | null) =>
        registry(null, {
            user: { findUnique: jest.fn().mockResolvedValue({ email: `owner@example.com` }) },
            sandbox: { create: jest.fn().mockResolvedValue({ id: `adopted` }) },
            sandboxTombstone: { findUnique: jest.fn().mockResolvedValue(tombstone) },
        });
    const adopted = await post(forgotten(null), `/sandbox/adopt`, body, { token: `tok` });
    expect(await adopted.json()).toEqual({ ok: true, sandboxId: `adopted` });
    expect((await post(forgotten({ tunnelId: TUNNEL_ID }), `/sandbox/adopt`, body, { token: `tok` })).status).toBe(410);
    expect((await post(forgotten(null), `/sandbox/adopt`, body)).status).toBe(400);
    expect((await post(forgotten(null), `/sandbox/adopt`, { ...body, daemonUrl: `http://${HOSTNAME}` }, { token: `tok` })).status).toBe(400);
});

// Bun closes a request that sends nothing for its idle timeout (10s) with no response; a restart waits minutes.
it.each([
    [`/rpc/sandbox/hosted-restart`, [[expect.any(Request), 0]]],
    [`/rpc/hosted-plan/tier`, [[expect.any(Request), 0]]],
    [`/rpc/sandbox/list`, []],
])(`the idle timeout on %s`, async (path, lifted) => {
    const timeout = jest.fn();
    await createApp(config, registry(null).prisma, logger).app.request(path, { method: `POST`, body: `{}` }, { timeout });
    expect(timeout.mock.calls).toEqual(lifted);
});

it(`413s an oversized body before the route runs`, async () => {
    const table = registry(null);
    expect((await post(table, `/sandbox/announce`, { daemonUrl: `https://x.dev`, padding: `x`.repeat(1024 * 1024) }, { token: `tok` })).status).toBe(413);
    expect(table.sandbox.findUnique).not.toHaveBeenCalled();
});

// The loopback order's fallback proof, for a sandbox whose network cannot see Cloudflare's nameservers.
it(`confirms a sandbox's own challenge record by Cloudflare's word, and writes nothing`, async () => {
    const calls: string[] = [];
    stubGlobal(`fetch`, async (url: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? `GET`} ${url}`);
        return Response.json({ success: true, errors: [], result: url.includes(`/zones?name=`) ? [{ id: `zone-1` }] : [{ content: `digest` }] });
    });
    const confirm = async (challenge: string) => (await post(registry({ id: `s1` }), `/sandbox/local-dns/confirm`, { challenge }, { token: `tok` })).json();
    expect(await confirm(`digest`)).toEqual({ confirmed: true });
    expect(await confirm(`another`)).toEqual({ confirmed: false });
    expect(calls.every((call) => call.startsWith(`GET `))).toBe(true);
    expect(calls.at(-1)).toContain(encodeURIComponent(`_acme-challenge.${TUNNEL_ID}.local.intentic.dev`));
});
