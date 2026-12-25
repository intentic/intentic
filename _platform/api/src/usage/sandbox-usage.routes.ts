import { randomUUID } from "node:crypto";
import type { SandboxConfiguration, SandboxUsage } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";
import { ingressServer } from "../ingress.js";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import { type Capture, capturePosthog, type EventProperties, flatProperties, type PlatformEvent, posthogConfigured, sandboxAnalyticsId, stableUuid } from "./posthog.js";

/* A SANDBOX'S DAY, FORWARDED (`POST /sandbox/usage`, 2026-12-15). A sandbox whose owner leaves `productAnalytics` on sends
 * yesterday's usage once a day (api-contract usage-schemas.ts: counts only, keyed by names Intentic defines); this turns
 * it into one `sandbox_usage_daily` event in the platform's PostHog project, under the sandbox's analytics id, never its
 * owner's address. It stamps what only the platform knows: whether the owner is one of the team's accounts
 * (`internal`, me/internal-accounts.ts, so the team's own sandboxes filter out), whether Intentic hosts it, and the
 * version its last announce named where the summary does not say.
 *
 * Without a PostHog key (a self-hosted platform's default) the summary is answered ok and dropped, so the sandbox does
 * not ask again. A capture PostHog did not take is answered 502, and the sandbox asks again at its next pass.
 *
 * HOW IT IS SET UP, FORWARDED THE SAME WAY (`POST /sandbox/configuration`, 2026-12-25; api-contract
 * configuration-schemas.ts): one `sandbox_configuration` event at a sandbox's first registration and one per change since,
 * under the same analytics id and with the same stamps, so the newest of a sandbox is how it stands and its days join to
 * it. The platform keeps none of it. */

type UsageEnv = { Variables: { logger: Logger } };

export interface SandboxUsageDeps {
    readonly config: Config;
    readonly prisma: PrismaClient;
    readonly capture?: Capture;
    readonly now?: () => Date;
}

// How far back a day may be: a sandbox keeps a week of counts to send, and a day of slack covers its clock.
const OLDEST_DAY_MS = 8 * DAY_MS;
// The days already forwarded by this replica, so a sandbox that repeats one is not captured again; PostHog also keeps
// one event per uuid, which covers a repeat that reaches another replica or outlives a restart.
const FORWARDED_KEPT = 20_000;

// What a dashboard breaks a day down by: the flat counts' keys hold routes and names PostHog's queries cannot list, so the
// first-party extensions called, the skills loaded and the approval kinds filed that day also go as lists, and each
// extension's calls as one total (`extension_calls.intentic.approvals`).
const usedLists = (summary: SandboxUsage): Record<string, readonly string[] | number> => {
    const calls = Object.entries(summary.extensions.calls).map(([id, routes]) => [id, Object.values(routes).reduce((sum, count) => sum + count, 0)] as const);
    return {
        extensions_called: calls.filter(([, total]) => total > 0).map(([id]) => id),
        skills_loaded: Object.entries(summary.skills.loads)
            .filter(([, count]) => count > 0)
            .map(([name]) => name),
        ...Object.fromEntries(calls.map(([id, total]) => [`extension_calls.${id}`, total])),
    };
};

// The sandbox a report came from, and what the platform says of it on every event.
interface Reporter {
    readonly id: string;
    readonly hosted: boolean;
    readonly internal: boolean;
    readonly daemonVersion: string | null;
}

const stampsOf = (sandbox: Reporter, version: string): EventProperties => ({
    version: version === `` ? (sandbox.daemonVersion ?? ``) : version,
    hosted: sandbox.hosted,
    // Only when true, as the editor tags the team's events: the project's test-account filter keeps an event
    // whose `internal` is not set, so a `false` would filter every customer's sandbox out with the team's.
    ...(sandbox.internal ? { internal: true } : {}),
});

/** The event a day's summary becomes. */
const sandboxUsageEvent = (config: Pick<Config, "betterAuth">, sandbox: Reporter, summary: SandboxUsage): PlatformEvent => {
    const { day, version, ...counts } = summary;
    return {
        event: `sandbox_usage_daily`,
        distinctId: sandboxAnalyticsId(config, sandbox.id),
        timestamp: `${day}T23:59:59.000Z`,
        uuid: stableUuid(`sandbox_usage_daily`, sandbox.id, day),
        properties: { ...flatProperties(counts), ...usedLists(summary), day, ...stampsOf(sandbox, version) },
    };
};

/** The event a sandbox's setup becomes, with the names it changed as lists a dashboard breaks down by. */
const sandboxConfigurationEvent = (config: Pick<Config, "betterAuth">, sandbox: Reporter, configuration: SandboxConfiguration, at: Date): PlatformEvent => {
    const { version, changed, ...parts } = configuration;
    return {
        event: `sandbox_configuration`,
        distinctId: sandboxAnalyticsId(config, sandbox.id),
        timestamp: at.toISOString(),
        uuid: randomUUID(),
        properties: {
            ...flatProperties(parts),
            settings_changed: changed,
            guardrails_changed: Object.keys(configuration.guardrails.useCases),
            ...stampsOf(sandbox, version),
        },
    };
};

export const sandboxUsageHttpRoutes = ({ config, prisma, capture = capturePosthog, now = () => new Date() }: SandboxUsageDeps) => {
    const app = new Hono<UsageEnv>();
    const ingress = ingressServer(app);
    const internal = internalAccountMatcher(config);
    const forwarded = new Set<string>();

    const reporterOf = async (token: string): Promise<Reporter | undefined> => {
        const sandbox = await prisma.sandbox.findUnique({
            where: { tokenDigest: sha256Hex(token) },
            select: { id: true, daemonVersion: true, owner: { select: { email: true } }, hosted: { select: { id: true } } },
        });
        return sandbox === null
            ? undefined
            : { id: sandbox.id, hosted: sandbox.hosted !== null, internal: internal(sandbox.owner.email), daemonVersion: sandbox.daemonVersion };
    };

    ingress(`sandboxUsage`, async (c, kit) => {
        const token = kit.connectToken;
        if (token === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const sandbox = await reporterOf(token);
        if (sandbox === undefined) {
            return kit.refuse(404, `unknown sandbox`);
        }
        const summary = await kit.body();
        if (summary === undefined) {
            return kit.refuse(400, `a usage summary names its day and counts what was used, by the names Intentic defines`);
        }
        const at = now().getTime();
        const dayStart = Date.parse(`${summary.day}T00:00:00Z`);
        if (!(dayStart > at - OLDEST_DAY_MS && dayStart <= at)) {
            return kit.refuse(400, `a usage summary covers one of the last seven finished days`);
        }
        const key = `${sandbox.id}:${summary.day}`;
        if (!posthogConfigured(config) || forwarded.has(key)) {
            return kit.answer({ ok: true });
        }
        if (!(await capture(config, [sandboxUsageEvent(config, sandbox, summary)]))) {
            c.get(`logger`).warn({ sandboxId: sandbox.id, day: summary.day }, `sandbox usage: PostHog did not take the day's event`);
            return kit.refuse(502, `the usage summary could not be forwarded; send it again later`);
        }
        if (forwarded.size >= FORWARDED_KEPT) {
            forwarded.clear();
        }
        forwarded.add(key);
        return kit.answer({ ok: true });
    });

    ingress(`sandboxConfiguration`, async (c, kit) => {
        const token = kit.connectToken;
        if (token === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const sandbox = await reporterOf(token);
        if (sandbox === undefined) {
            return kit.refuse(404, `unknown sandbox`);
        }
        const configuration = await kit.body();
        if (configuration === undefined) {
            return kit.refuse(400, `a configuration holds the words, switches and rounded sizes Intentic defines, and nothing else`);
        }
        if (posthogConfigured(config) && !(await capture(config, [sandboxConfigurationEvent(config, sandbox, configuration, now())]))) {
            c.get(`logger`).warn({ sandboxId: sandbox.id }, `sandbox configuration: PostHog did not take the event`);
            return kit.refuse(502, `the configuration could not be forwarded; send it again later`);
        }
        return kit.answer({ ok: true });
    });

    return app;
};
