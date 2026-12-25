import { createHash } from "node:crypto";
import type { SandboxConfiguration, SandboxUsage } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { Hono } from "hono";
import { type Logger, pino } from "pino";
import { z } from "zod";
import { type Config, configSchema } from "../config.js";
import { platformDailyEvent, sendPlatformDaily } from "./platform-daily.js";
import { type Capture, capturePosthog, type PlatformEvent } from "./posthog.js";
import { sandboxUsageHttpRoutes } from "./sandbox-usage.routes.js";

// A sandbox's daily usage summary reaches PostHog as one event under an id that names nobody, stamped `internal` when its
// owner is one of the team's accounts, and nothing at all is forwarded by a platform without a PostHog key.

const logger: Logger = pino({ level: `silent` });
const NOW = new Date(`2026-12-15T09:00:00Z`);
const digestOf = (token: string) => createHash(`sha256`).update(token).digest(`hex`);

const configWith = (key: string): Config =>
    configSchema.parse({
        database: { url: `postgres://test` },
        betterAuth: { secret: `test-secret` },
        webOrigin: `https://app.test`,
        admin: { emails: `owner@intentic.test` },
        posthog: { key },
    });

const BOXES = [
    { id: `sbx-team`, token: `tok-team`, email: `owner@intentic.test`, hosted: true, daemonVersion: `1.400.0` },
    { id: `sbx-alice`, token: `tok-alice`, email: `alice@customer.test`, hosted: false, daemonVersion: null },
];

// SAFETY: only the one delegate the route calls, answering in the shape its `select` asks for.
const fakePrisma = (): PrismaClient =>
    ({
        sandbox: {
            findUnique: jest.fn(async ({ where }: { where: { tokenDigest: string } }) => {
                const box = BOXES.find((row) => digestOf(row.token) === where.tokenDigest);
                return box === undefined
                    ? null
                    : { id: box.id, daemonVersion: box.daemonVersion, owner: { email: box.email }, hosted: box.hosted ? { id: `m-1` } : null };
            }),
        },
    }) as never;

const summary = (day: string, version = ``): SandboxUsage => ({
    day,
    version,
    turns: { runtime: { codex: 2 }, harness: { native: 2 }, provider: { codex: 2 }, outcome: { ok: 2 }, startedBy: { person: 2 }, extension: {}, otherExtension: 0 },
    extensions: { calls: { "intentic.approvals": { "POST /approvals": 3 } }, otherCalls: 1, enabled: [`intentic.approvals`], otherEnabled: 0 },
    skills: { loads: { approvals: 1 }, otherLoads: 0 },
    automations: { runs: {}, enabled: {} },
    approvals: {
        filed: { post: 0, action: 1 },
        approved: { post: 0, action: 1 },
        rejected: { post: 0, action: 0 },
        done: { post: 0, action: 0 },
        failed: { post: 0, action: 0 },
        waiting: { post: 0, action: 0 },
    },
    hookSets: { approved: 0, dismissed: 0 },
    heldWakes: { approved: 0, rejected: 0, countdown: 0 },
    connections: {},
});

const AnswerSchema = z.record(z.string(), z.unknown());

const client = (config: Config, capture: Capture) => {
    const host = new Hono<{ Variables: { logger: Logger } }>();
    host.use(async (c, next) => {
        c.set(`logger`, logger);
        await next();
    });
    host.route(`/`, sandboxUsageHttpRoutes({ config, prisma: fakePrisma(), capture, now: () => NOW }));
    return async (token: string | undefined, body: unknown, path = `/sandbox/usage`) => {
        const headers = new Headers({ "content-type": `application/json` });
        if (token !== undefined) {
            headers.set(`x-intentic-connect`, token);
        }
        const response = await host.request(path, { method: `POST`, headers, body: JSON.stringify(body) });
        return { status: response.status, body: AnswerSchema.parse(await response.json()) };
    };
};

// A capture that keeps what it was handed and answers as told.
const recorder = (takes = true) => {
    const events: PlatformEvent[] = [];
    const capture: Capture = async (_config, batch) => {
        events.push(...batch);
        return takes;
    };
    return { events, capture };
};

describe(`sandbox usage`, () => {
    it(`forwards a day as one event, stamping internal, hosted and the version, under an id that names nobody`, async () => {
        const { events, capture } = recorder();
        const call = client(configWith(`phc_test`), capture);
        expect(await call(`tok-team`, summary(`2026-12-14`))).toEqual({ status: 200, body: { ok: true } });
        expect(await call(`tok-alice`, summary(`2026-12-14`, `1.401.0`))).toEqual({ status: 200, body: { ok: true } });

        expect(events.map((event) => [event.event, event.properties[`internal`], event.properties[`hosted`], event.properties[`version`]])).toEqual([
            [`sandbox_usage_daily`, true, true, `1.400.0`],
            // Not set rather than false: the project's test-account filter keeps only events whose `internal` is not set.
            [`sandbox_usage_daily`, undefined, false, `1.401.0`],
        ]);
        const [team, alice] = events;
        expect(team?.properties).toMatchObject({
            day: `2026-12-14`,
            "turns.runtime.codex": 2,
            "extensions.calls.intentic.approvals.POST /approvals": 3,
            "extensions.enabled": [`intentic.approvals`],
            "approvals.approved.action": 1,
            // The lists and totals a dashboard breaks a day down by.
            extensions_called: [`intentic.approvals`],
            "extension_calls.intentic.approvals": 3,
            skills_loaded: [`approvals`],
        });
        expect(team?.timestamp).toBe(`2026-12-14T23:59:59.000Z`);
        // One id per sandbox, the same every day, and neither the owner's address nor the row's id.
        expect(team?.distinctId).toMatch(/^sandbox_[0-9a-f]{32}$/u);
        expect(team?.distinctId).not.toBe(alice?.distinctId);
        for (const event of events) {
            const text = JSON.stringify(event);
            expect(text).not.toContain(`@`);
            expect(text).not.toContain(`sbx-`);
        }
    });

    it(`forwards nothing without a PostHog key, and still answers the sandbox ok`, async () => {
        const { events, capture } = recorder();
        const call = client(configWith(``), capture);
        expect(await call(`tok-alice`, summary(`2026-12-14`))).toEqual({ status: 200, body: { ok: true } });
        expect(events).toEqual([]);
        // The real capture sends nothing either: no request leaves without a key.
        const fetched = jest.spyOn(globalThis, `fetch`);
        expect(await capturePosthog(configWith(``), events)).toBe(false);
        expect(fetched).not.toHaveBeenCalled();
        fetched.mockRestore();
    });

    // The batch came from the platform server, whose address the project's test-account filter may hold (production runs
    // on the team's own line): every event names no address of its own, makes no person and looks nothing up.
    it(`sends each event with no address, no person and no location lookup`, async () => {
        const fetched = jest.spyOn(globalThis, `fetch`).mockResolvedValue(new Response(`{}`, { status: 200 }));
        const event: PlatformEvent = { event: `platform_daily`, distinctId: `intentic-platform`, timestamp: `2026-12-14T23:59:59.000Z`, uuid: `u-1`, properties: { day: `2026-12-14` } };
        expect(await capturePosthog(configWith(`phc_test`), [event])).toBe(true);
        const init = fetched.mock.calls[0]?.[1];
        const sent = z.object({ batch: z.array(z.object({ properties: z.record(z.string(), z.unknown()) })) }).parse(JSON.parse(String(init?.body)));
        expect(sent.batch[0]?.properties).toMatchObject({ day: `2026-12-14`, $ip: `0.0.0.0`, $geoip_disable: true, $process_person_profile: false });
        fetched.mockRestore();
    });

    it(`refuses an unknown sandbox, a body that is not a summary, and a day outside the week`, async () => {
        const { events, capture } = recorder();
        const call = client(configWith(`phc_test`), capture);
        expect((await call(`tok-nobody`, summary(`2026-12-14`))).status).toBe(404);
        expect((await call(undefined, summary(`2026-12-14`))).status).toBe(400);
        expect((await call(`tok-alice`, { ...summary(`2026-12-14`), automationNames: [`Invoices`] })).status).toBe(400);
        expect((await call(`tok-alice`, summary(`2026-11-01`))).status).toBe(400);
        expect((await call(`tok-alice`, summary(`2026-12-16`))).status).toBe(400);
        expect(events).toEqual([]);
    });

    it(`answers 502 when PostHog does not take the event, so the sandbox sends it again, and forwards a repeated day once`, async () => {
        const refused = recorder(false);
        expect((await client(configWith(`phc_test`), refused.capture)(`tok-alice`, summary(`2026-12-14`))).status).toBe(502);
        const taken = recorder();
        const call = client(configWith(`phc_test`), taken.capture);
        await call(`tok-alice`, summary(`2026-12-14`));
        await call(`tok-alice`, summary(`2026-12-14`));
        expect(taken.events).toHaveLength(1);
        // The same uuid whichever replica forwards it, so PostHog keeps one.
        expect(taken.events[0]?.uuid).toBe(refused.events[0]?.uuid);
    });
});

describe(`sandbox configuration`, () => {
    const PATH = `/sandbox/configuration`;
    const setup: SandboxConfiguration = {
        version: `1.470.0`,
        machine: { os: `windows`, engine: `intentic`, cores: 8, memoryGb: 16, kernelMemoryGb: 16, pcMemoryGb: 32, gpu: true },
        guardrails: { posture: `secure`, useCases: { "sandbox.commands": `allow` }, items: 2 },
        privacyShield: `on`,
        settings: { mode: `hands-off`, sleepWhenUnused: true, "gpu.shells": `all` },
        changed: [`mode`, `gpu.shells`],
    };

    it(`forwards a setup as one event under the id its days have, flat enough to break down by`, async () => {
        const { events, capture } = recorder();
        const call = client(configWith(`phc_test`), capture);
        await call(`tok-alice`, summary(`2026-12-14`));
        expect(await call(`tok-alice`, setup, PATH)).toEqual({ status: 200, body: { ok: true } });
        expect(await call(`tok-team`, setup, PATH)).toEqual({ status: 200, body: { ok: true } });
        const [day, alice, team] = events;
        expect(alice).toMatchObject({ event: `sandbox_configuration`, distinctId: day?.distinctId, timestamp: NOW.toISOString() });
        expect(alice?.properties).toEqual({
            "machine.os": `windows`,
            "machine.engine": `intentic`,
            "machine.cores": 8,
            "machine.memoryGb": 16,
            "machine.kernelMemoryGb": 16,
            "machine.pcMemoryGb": 32,
            "machine.gpu": true,
            "guardrails.posture": `secure`,
            "guardrails.useCases.sandbox.commands": `allow`,
            "guardrails.items": 2,
            privacyShield: `on`,
            "settings.mode": `hands-off`,
            "settings.sleepWhenUnused": true,
            "settings.gpu.shells": `all`,
            settings_changed: [`mode`, `gpu.shells`],
            guardrails_changed: [`sandbox.commands`],
            version: `1.470.0`,
            hosted: false,
        });
        expect(team?.properties).toMatchObject({ internal: true, hosted: true });
        // Two setups on one day are two events: a change and a change back both stand.
        await call(`tok-alice`, setup, PATH);
        expect(events.at(-1)?.uuid).not.toBe(alice?.uuid);
    });

    it(`refuses an unknown sandbox and anything but a setup, and forwards nothing without a key`, async () => {
        const { events, capture } = recorder();
        const call = client(configWith(`phc_test`), capture);
        expect((await call(`tok-nobody`, setup, PATH)).status).toBe(404);
        expect((await call(undefined, setup, PATH)).status).toBe(400);
        expect((await call(`tok-alice`, { ...setup, settings: { systemPrompt: `Answer as our lawyer` } }, PATH)).status).toBe(400);
        expect(await client(configWith(``), capture)(`tok-alice`, setup, PATH)).toEqual({ status: 200, body: { ok: true } });
        expect(events).toEqual([]);
    });

    it(`answers 502 when PostHog does not take it, so the sandbox sends it again`, async () => {
        expect((await client(configWith(`phc_test`), recorder(false).capture)(`tok-alice`, setup, PATH)).status).toBe(502);
    });
});

describe(`platform daily`, () => {
    const users = [
        { email: `owner@intentic.test`, createdAt: new Date(`2026-12-14T08:00:00Z`) },
        { email: `alice@customer.test`, createdAt: new Date(`2026-12-14T12:00:00Z`) },
        { email: `bob@customer.test`, createdAt: new Date(`2026-11-01T12:00:00Z`) },
    ];
    // SAFETY: the delegates platform-daily.ts calls, each filtering the way its `where` asks.
    const prisma: PrismaClient = {
        user: {
            findMany: jest.fn(async ({ where }: { where?: { createdAt?: { gte: Date; lt: Date }; sessions?: unknown } }) => {
                if (where?.createdAt !== undefined) {
                    const { gte, lt } = where.createdAt;
                    return users.filter((user) => user.createdAt >= gte && user.createdAt < lt);
                }
                // Active: the team's owner and Alice.
                return where?.sessions === undefined ? users : users.slice(0, 2);
            }),
        },
        sandbox: {
            findMany: jest.fn(async () => [
                { owner: { email: `owner@intentic.test` }, hosted: { id: `m-1` } },
                { owner: { email: `alice@customer.test` }, hosted: null },
            ]),
        },
    } as never;

    it(`counts accounts and sandboxes with and without the team's own, naming nobody`, async () => {
        const event = await platformDailyEvent(prisma, configWith(`phc_test`), `2026-12-14`, NOW);
        expect(event).toMatchObject({ event: `platform_daily`, timestamp: `2026-12-14T23:59:59.000Z` });
        expect(event.properties).toEqual({
            day: `2026-12-14`,
            accounts_active_24h: 2,
            accounts_active_24h_external: 1,
            accounts_active_7d: 2,
            accounts_active_7d_external: 1,
            accounts_new: 2,
            accounts_new_external: 1,
            accounts_total: 3,
            accounts_total_external: 2,
            sandboxes_checked_in_24h: 2,
            sandboxes_checked_in_24h_external: 1,
            sandboxes_checked_in_24h_hosted: 1,
            sandboxes_checked_in_24h_hosted_external: 0,
        });
        expect(JSON.stringify(event)).not.toContain(`@`);
    });

    it(`sends nothing without a PostHog key`, async () => {
        const { events, capture } = recorder();
        expect(await sendPlatformDaily(prisma, configWith(``), `2026-12-14`, NOW, capture)).toEqual({ sent: false, skipped: `no PostHog key` });
        expect(events).toEqual([]);
        expect(await sendPlatformDaily(prisma, configWith(`phc_test`), `2026-12-14`, NOW, capture)).toEqual({ sent: true });
        expect(events.map((event) => event.event)).toEqual([`platform_daily`]);
    });
});
