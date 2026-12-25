import { generateKeyPairSync } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { CONNECT_TOKEN_HEADER } from "@intentic/api-contract";
import type { Prisma } from "@intentic/prisma";
import { CLEAR_STATE_PLAN, type FakeFlyExecAnswer, type FakeFlyMachine } from "@intentic/testing/fly-fake";
import { Hono } from "hono";
import { type Logger, pino } from "pino";
import { z } from "zod";
import { type Config, configSchema } from "./config.js";
import { DAEMON_HEALTH_COMMAND, DAEMON_VITALS_COMMAND, DAEMON_VITALS_FILE_COMMAND } from "./sandbox/hosted/gate/daemon-health.js";
import type { HostedGateRecord } from "./sandbox/hosted/gate/gate-row.js";
import type { withHostedAppLock } from "./sandbox/hosted/hosted-app-lock.js";
import type { CodeAllowances } from "./sign-in.js";

const hostedAppLocks = new Map<string, Promise<void>>();

// Queues behind whoever holds the app's lock, then holds it for `work`.
const takeHostedAppLock = async <T>(appName: string, work: () => Promise<T>): Promise<T> => {
    const held = hostedAppLocks.get(appName);
    const done = Promise.withResolvers<void>();
    const queued = (held ?? Promise.resolve()).then(() => done.promise);
    hostedAppLocks.set(appName, queued);
    await held;
    try {
        return await work();
    } finally {
        done.resolve();
        if (hostedAppLocks.get(appName) === queued) {
            hostedAppLocks.delete(appName);
        }
    }
};

export const fakeHostedAppLock: typeof withHostedAppLock = async (_config, appName, wait, work) => {
    const held = hostedAppLocks.get(appName);
    if (held && !wait) {
        return undefined;
    }
    // A bounded wait: the holder letting go wins over the timer, which a suite may stub to fire at once or never.
    if (held && typeof wait === `object`) {
        const freed = await Promise.race([held.then(() => true), delay(wait.withinMs).then(() => false)]);
        if (!freed) {
            return undefined;
        }
    }
    return takeHostedAppLock(appName, work);
};

// Shared fixtures for the platform api's suites, one per seam. The ingress keypair is real, not faked: a grant is
// Ed25519 over a canonical payload, so tests sign and verify with it directly, with nothing to stub. Generated once per
// process rather than a literal PEM, which would be a secret shape checked into the repo.
const { privateKey, publicKey } = generateKeyPairSync("ed25519");

export const INGRESS_TEST_PRIVATE_KEY = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
export const INGRESS_TEST_PUBLIC_KEY = publicKey.export({ type: "spki", format: "pem" }).toString();

// Ingress config for a reachable-sandboxes platform; `sbx.test` keeps hostnames in a zone nobody real owns.
export const testIngressConfig = {
    zone: `sbx.test`,
    url: `https://ingress.sbx.test`,
    signingKey: INGRESS_TEST_PRIVATE_KEY,
};

/* A SANDBOX CALLING THE ROUTES MACHINES CALL, mounted behind the request logger as app.ts mounts them: one POST under its
 * connect token (none, when undefined), answered as the status and the JSON body. */
export const machineClient = <E extends { Variables: { logger: Logger } }>(mount: string, routes: Hono<E>) => {
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(async (c, next) => {
        c.set(`logger`, pino({ level: `silent` }));
        await next();
    });
    host.route(mount, routes);
    return async (path: string, token: string | undefined, body: unknown = {}) => {
        const headers = new Headers({ "content-type": `application/json` });
        if (token !== undefined) {
            headers.set(CONNECT_TOKEN_HEADER, token);
        }
        const response = await host.request(`${mount}${path}`, { method: `POST`, headers, body: JSON.stringify(body) });
        return { status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) };
    };
};

// The platform's config as a deployment that set only what it must reads it, with the parts a suite is about over it.
export const testConfig = (over: Partial<z.input<typeof configSchema>> = {}): Config =>
    configSchema.parse({ database: { url: `postgres://x` }, betterAuth: { secret: `s` }, webOrigin: `https://app.test`, log: { level: `silent` }, ...over });

/* A SANDBOX WHOSE DAEMON CHECKS IN AFTER EVERY START: each read of its row answers a later `lastSeenAt` than the one
 * before, so the state gate's wait for a check-in (sandbox/hosted/gate/gate-row.ts) is met at its first look. `row` is
 * what else the read answers, for a suite whose other reads of the sandbox row need their own fields. */
export const checkingIn = (row: { readonly tokenDigest?: string } = {}) => {
    let checkIns = 0;
    return jest.fn(async () => {
        checkIns += 1;
        return { ...row, lastSeenAt: new Date(checkIns * 60_000) };
    });
};

// The machine row's columns the state gate reads and writes.
export interface FakeGateRow {
    image: string | null;
    environmentHash: string | null;
    baseImage: string | null;
    baseDigest: string | null;
    previousImage: string | null;
    previousEnvironmentHash: string | null;
    unprovenImage: string | null;
    skippedDigest: string | null;
    probationSince: Date | null;
    probationStrikes: number;
}

/* THE ROWS THE STATE GATE READS AND WRITES, in memory: `row` starts as given and takes every update, which `updates`
 * lists in order; the sandbox checks in after every start unless `checksIn` is false (a daemon that never announces). */
export const fakeGateRecord = (row: Partial<FakeGateRow> = {}, checksIn = true) => {
    const held: FakeGateRow = {
        image: null,
        environmentHash: null,
        baseImage: null,
        baseDigest: null,
        previousImage: null,
        previousEnvironmentHash: null,
        unprovenImage: null,
        skippedDigest: null,
        probationSince: null,
        probationStrikes: 0,
        ...row,
    };
    const updates: Prisma.HostedMachineUpdateInput[] = [];
    const prisma = {
        hostedMachine: {
            findUnique: jest.fn(async () => ({ ...held })),
            update: jest.fn(async ({ data }: { data: Prisma.HostedMachineUpdateInput }) => {
                updates.push(data);
                Object.assign(held, data);
                return held;
            }),
        },
        sandbox: { findUnique: checksIn ? checkingIn() : jest.fn(async () => ({ lastSeenAt: null })) },
        // Where a wake says why a rebuild on trial was not kept (hosted.ts).
        hostedBuild: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    // SAFETY: the gate reads and writes only these methods (gate-row.ts, state-gate.ts's stranding stamp, hosted.ts's wake).
    const record: HostedGateRecord = { prisma: prisma as never, hostedMachineId: `h1`, sandboxId: `s1` };
    return { record, row: held, updates, prisma };
};

// A `/health` body as a daemon answers it, as much of it as the gate reads.
export interface FakeHealthBody {
    readonly ready?: boolean;
    readonly boot?: { readonly ready: boolean };
    readonly state?: { readonly journal: string };
}
export const healthAnswer = (body: FakeHealthBody): FakeFlyExecAnswer => ({ exit_code: 0, stdout: `${JSON.stringify(body)}\n`, stderr: `` });
// What `curl -sf` answers when nothing listens, or netd says 503.
export const NO_HEALTH: FakeFlyExecAnswer = { exit_code: 7, stdout: ``, stderr: `curl: (7) Failed to connect to localhost port 8787` };
// What `cat` answers for a vitals file a netd from before it never wrote.
const NO_VITALS_FILE: FakeFlyExecAnswer = { exit_code: 1, stdout: ``, stderr: `cat: /run/intentic/vitals.json: No such file or directory` };
const CLEAR_PLAN: FakeFlyExecAnswer = { exit_code: 0, stdout: `${JSON.stringify(CLEAR_STATE_PLAN)}\n`, stderr: `` };
// How many times each machine's `/health` was asked; per machine, since a suite's fake holds one object for a test's life.
const healthAsks = new WeakMap<FakeFlyMachine, number>();

/* WHAT A HOSTED MACHINE ANSWERS THE COMMANDS THE PLATFORM RUNS IN IT (Fly's exec, the shared fake's `commands.answer`):
 * the state planner, clear unless `plan` says otherwise, the daemon's `/health`, ready with its journal committed
 * unless `health` says otherwise, and netd's vitals, which nothing answers on the address unless `vitals` does, nor in
 * netd's file unless `vitalsFile` does. `health` gets how many times it was asked before, and the machine, so a test can play a
 * boot that converges, or one that exits under it. */
export const machineAnswers =
    (options: {
        readonly plan?: () => FakeFlyExecAnswer;
        readonly health?: (asked: number, machine: FakeFlyMachine) => FakeFlyExecAnswer;
        readonly vitals?: () => FakeFlyExecAnswer;
        readonly vitalsFile?: () => FakeFlyExecAnswer;
    }) =>
    (machine: FakeFlyMachine, command: readonly string[]): FakeFlyExecAnswer => {
        if (command.join(` `) === DAEMON_VITALS_COMMAND.join(` `)) {
            return (options.vitals ?? (() => NO_HEALTH))();
        }
        if (command.join(` `) === DAEMON_VITALS_FILE_COMMAND.join(` `)) {
            return (options.vitalsFile ?? (() => NO_VITALS_FILE))();
        }
        if (command.join(` `) !== DAEMON_HEALTH_COMMAND.join(` `)) {
            return (options.plan ?? (() => CLEAR_PLAN))();
        }
        const asked = healthAsks.get(machine) ?? 0;
        healthAsks.set(machine, asked + 1);
        return (options.health ?? (() => healthAnswer({ boot: { ready: true }, state: { journal: `none` } })))(asked, machine);
    };

// The sign-in code allowance table in memory, the one seam the per-address limit reads and writes.
export const memoryAllowances = (): CodeAllowances => {
    const rows = new Map<string, { readonly count: number; readonly windowStart: Date }>();
    return {
        take: async (key, { ms, max }, now) => {
            const held = rows.get(key);
            if (held === undefined || now.getTime() - held.windowStart.getTime() >= ms) {
                rows.set(key, { count: 1, windowStart: now });
                return { allowed: true };
            }
            if (held.count >= max) {
                return { allowed: false, retryAt: new Date(held.windowStart.getTime() + ms) };
            }
            rows.set(key, { ...held, count: held.count + 1 });
            return { allowed: true };
        },
        giveBack: async (key) => {
            const held = rows.get(key);
            if (held !== undefined && held.count > 0) {
                rows.set(key, { ...held, count: held.count - 1 });
            }
        },
    };
};
