import type { SandboxConfiguration, SandboxUsage } from "@intentic/api-contract/ingress";
import { utcDayOf } from "@intentic/sandbox-contract/time/zone";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { DAY_MS } from "../durations.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { machineClient, testConfig } from "../testing.js";
import { sendPlatformDaily } from "./platform-daily.js";
import { sandboxUsageHttpRoutes } from "./sandbox-usage.routes.js";

/* What sandboxes and the platform itself send to PostHog: under an id that names nobody, stamped `internal` for the team's
 * own accounts, never with an address, and nothing at all from a platform without a key. */

const day = (ago: number) => utcDayOf(Date.now() - ago * DAY_MS);
const YESTERDAY = day(1);

const user = (email: string, createdAt: Date, lastSession: Date) => ({ email, createdAt, sessions: [{ createdAt: new Date(0), updatedAt: lastSession }] });
const USERS = [
    user(`owner@intentic.test`, new Date(`${YESTERDAY}T08:00:00Z`), new Date()),
    user(`alice@customer.test`, new Date(`${YESTERDAY}T12:00:00Z`), new Date(Date.now() - 3 * DAY_MS)),
    user(`bob@customer.test`, new Date(0), new Date(0)),
];
const BOXES = [
    { id: `sbx-team`, tokenDigest: sha256Hex(`tok-team`), owner: USERS[0], hosted: { id: `m-1` }, daemonVersion: `1.400.0`, lastSeenAt: new Date() },
    { id: `sbx-alice`, tokenDigest: sha256Hex(`tok-alice`), owner: USERS[1], hosted: null, daemonVersion: null, lastSeenAt: new Date() },
    { id: `sbx-gone`, tokenDigest: sha256Hex(`tok-gone`), owner: USERS[2], hosted: null, daemonVersion: null, lastSeenAt: new Date(0) },
];
const { prisma } = memoryDb({
    user: memoryTable(USERS, { relations: { sessions: (row) => row.sessions } }),
    sandbox: memoryTable(BOXES, { relations: { owner: (row) => row.owner, hosted: (row) => row.hosted } }),
});

interface Sent {
    readonly event: string;
    readonly distinct_id: string;
    readonly timestamp: string;
    readonly uuid: string;
    readonly properties: Record<string, unknown>;
}

// `takes`: whether PostHog accepts what it is sent.
const world = ({ key = `phc_test`, takes = true } = {}) => {
    const events: Sent[] = [];
    stubGlobal(`fetch`, async (_url: string, init: RequestInit) => {
        const { batch } = JSON.parse(String(init.body)) as { batch: Sent[] };
        events.push(...batch);
        return new Response(`{}`, { status: takes ? 200 : 503 });
    });
    const config = testConfig({ admin: { emails: `owner@intentic.test` }, posthog: { key } });
    return { events, config, call: machineClient(``, sandboxUsageHttpRoutes({ config, prisma })) };
};
afterEach(unstubAllGlobals);

const summary = (of: string, version = ``): SandboxUsage => ({
    day: of,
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
const setup: SandboxConfiguration = {
    version: `1.470.0`,
    machine: { os: `windows`, engine: `intentic`, cores: 8, memoryGb: 16, kernelMemoryGb: 16, pcMemoryGb: 32, gpu: true },
    guardrails: { posture: `secure`, useCases: { "sandbox.commands": `allow` }, items: 2 },
    privacyShield: `on`,
    settings: { mode: `hands-off`, sleepWhenUnused: true, "gpu.shells": `all` },
    changed: [`mode`, `gpu.shells`],
};

it(`forwards a sandbox's day and setup under one id that names nobody, with no address, person or location`, async () => {
    const { events, call } = world();
    await call(`/sandbox/usage`, `tok-team`, summary(YESTERDAY));
    await call(`/sandbox/usage`, `tok-alice`, summary(YESTERDAY, `1.401.0`));
    await call(`/sandbox/configuration`, `tok-alice`, setup);
    const [team, alice, aliceSetup] = events;
    expect(team).toMatchObject({
        event: `sandbox_usage_daily`,
        timestamp: `${YESTERDAY}T23:59:59.000Z`,
        properties: { internal: true, hosted: true, version: `1.400.0`, $ip: `0.0.0.0`, $geoip_disable: true, $process_person_profile: false },
    });
    expect(team?.properties).toMatchObject({
        "turns.runtime.codex": 2,
        // The lists and totals a dashboard breaks a day down by.
        extensions_called: [`intentic.approvals`],
        "extension_calls.intentic.approvals": 3,
        skills_loaded: [`approvals`],
    });
    expect(alice?.properties).toMatchObject({ hosted: false, version: `1.401.0` });
    // Not set rather than false: the project's test-account filter keeps only events whose `internal` is not set.
    expect(alice?.properties).not.toHaveProperty(`internal`);
    expect(aliceSetup).toMatchObject({
        event: `sandbox_configuration`,
        distinct_id: alice?.distinct_id,
        properties: { "machine.os": `windows`, "settings.gpu.shells": `all`, settings_changed: [`mode`, `gpu.shells`], guardrails_changed: [`sandbox.commands`], version: `1.470.0` },
    });
    expect(alice?.distinct_id).toMatch(/^sandbox_[0-9a-f]{32}$/u);
    expect(alice?.distinct_id).not.toBe(team?.distinct_id);
    expect(JSON.stringify(events)).not.toMatch(/@|sbx-/u);
});

it(`answers 502 when PostHog does not take it, so the sandbox sends it again, and forwards a repeated day once`, async () => {
    const refused = world({ takes: false });
    expect((await refused.call(`/sandbox/usage`, `tok-alice`, summary(YESTERDAY))).status).toBe(502);
    expect((await refused.call(`/sandbox/configuration`, `tok-alice`, setup)).status).toBe(502);
    const { events, call } = world();
    await call(`/sandbox/usage`, `tok-alice`, summary(YESTERDAY));
    await call(`/sandbox/usage`, `tok-alice`, summary(YESTERDAY));
    // The same uuid whichever replica forwards it, so PostHog keeps one.
    expect(events.map((event) => event.uuid)).toEqual([refused.events[0]?.uuid ?? ``]);
    // Two setups on one day are two events: a change and a change back both stand.
    await call(`/sandbox/configuration`, `tok-alice`, setup);
    await call(`/sandbox/configuration`, `tok-alice`, setup);
    expect(new Set(events.map((event) => event.uuid)).size).toBe(3);
});

it.each([
    [`an unknown sandbox`, `/sandbox/usage`, `tok-nobody`, summary(YESTERDAY), 404],
    [`no token`, `/sandbox/configuration`, undefined, setup, 400],
    [`a summary with a name of the owner's`, `/sandbox/usage`, `tok-alice`, { ...summary(YESTERDAY), automationNames: [`Invoices`] }, 400],
    [`a setup with a word of the owner's`, `/sandbox/configuration`, `tok-alice`, { ...setup, settings: { systemPrompt: `Answer as our lawyer` } }, 400],
    [`a day long past`, `/sandbox/usage`, `tok-alice`, summary(day(30)), 400],
    [`a day to come`, `/sandbox/usage`, `tok-alice`, summary(day(-1)), 400],
])(`refuses %s, forwarding nothing`, async (_what, path, token, body, status) => {
    const { events, call } = world();
    expect((await call(path, token, body)).status).toBe(status);
    expect(events).toEqual([]);
});

it(`sends nothing without a PostHog key, and still answers the sandbox ok`, async () => {
    const { events, config, call } = world({ key: `` });
    expect((await call(`/sandbox/usage`, `tok-alice`, summary(YESTERDAY))).status).toBe(200);
    expect((await call(`/sandbox/configuration`, `tok-alice`, setup)).status).toBe(200);
    expect(await sendPlatformDaily(prisma, config, YESTERDAY)).toMatchObject({ sent: false });
    expect(events).toEqual([]);
});

it(`counts the platform's day with and without the team's own, naming nobody`, async () => {
    const { events, config } = world();
    expect(await sendPlatformDaily(prisma, config, YESTERDAY)).toEqual({ sent: true });
    expect(events).toMatchObject([
        {
            event: `platform_daily`,
            timestamp: `${YESTERDAY}T23:59:59.000Z`,
            properties: {
                accounts_active_24h: 1,
                accounts_active_24h_external: 0,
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
            },
        },
    ]);
    expect(JSON.stringify(events)).not.toContain(`@`);
});
