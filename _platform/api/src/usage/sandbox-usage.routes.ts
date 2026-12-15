import type { SandboxUsage } from "@intentic/api-contract/ingress";
import type { PrismaClient } from "@intentic/prisma";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { Hono } from "hono";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";
import { ingressServer } from "../ingress.js";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import { type Capture, capturePosthog, flatProperties, type PlatformEvent, posthogConfigured, sandboxAnalyticsId, stableUuid } from "./posthog.js";

/* A SANDBOX'S DAY, FORWARDED (`POST /sandbox/usage`, 2026-12-15). A sandbox whose owner leaves `productAnalytics` on sends
 * yesterday's usage once a day (api-contract usage-schemas.ts: counts only, keyed by names Intentic defines); this turns
 * it into one `sandbox_usage_daily` event in the platform's PostHog project, under the sandbox's analytics id, never its
 * owner's address. It stamps what only the platform knows: whether the owner is one of the team's accounts
 * (`internal`, me/internal-accounts.ts, so the team's own sandboxes filter out), whether Intentic hosts it, and the
 * version its last announce named where the summary does not say.
 *
 * Without a PostHog key (a self-hosted platform's default) the summary is answered ok and dropped, so the sandbox does
 * not ask again. A capture PostHog did not take is answered 502, and the sandbox asks again at its next pass. */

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

/** The event a day's summary becomes. */
const sandboxUsageEvent = (
    config: Pick<Config, "betterAuth">,
    sandbox: { readonly id: string; readonly hosted: boolean; readonly internal: boolean; readonly daemonVersion: string | null },
    summary: SandboxUsage,
): PlatformEvent => {
    const { day, version, ...counts } = summary;
    return {
        event: `sandbox_usage_daily`,
        distinctId: sandboxAnalyticsId(config, sandbox.id),
        timestamp: `${day}T23:59:59.000Z`,
        uuid: stableUuid(`sandbox_usage_daily`, sandbox.id, day),
        properties: {
            ...flatProperties(counts),
            ...usedLists(summary),
            day,
            version: version === `` ? (sandbox.daemonVersion ?? ``) : version,
            hosted: sandbox.hosted,
            // Only when true, as the editor tags the team's events: the project's test-account filter keeps an event
            // whose `internal` is not set, so a `false` would filter every customer's sandbox out with the team's.
            ...(sandbox.internal ? { internal: true } : {}),
        },
    };
};

export const sandboxUsageHttpRoutes = ({ config, prisma, capture = capturePosthog, now = () => new Date() }: SandboxUsageDeps) => {
    const app = new Hono<UsageEnv>();
    const ingress = ingressServer(app);
    const internal = internalAccountMatcher(config);
    const forwarded = new Set<string>();

    ingress(`sandboxUsage`, async (c, kit) => {
        const token = kit.connectToken;
        if (token === undefined) {
            return kit.refuse(400, `missing token`);
        }
        const sandbox = await prisma.sandbox.findUnique({
            where: { tokenDigest: sha256Hex(token) },
            select: { id: true, daemonVersion: true, owner: { select: { email: true } }, hosted: { select: { id: true } } },
        });
        if (sandbox === null) {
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
        const event = sandboxUsageEvent(
            config,
            { id: sandbox.id, hosted: sandbox.hosted !== null, internal: internal(sandbox.owner.email), daemonVersion: sandbox.daemonVersion },
            summary,
        );
        if (!(await capture(config, [event]))) {
            c.get(`logger`).warn({ sandboxId: sandbox.id, day: summary.day }, `sandbox usage: PostHog did not take the day's event`);
            return kit.refuse(502, `the usage summary could not be forwarded; send it again later`);
        }
        if (forwarded.size >= FORWARDED_KEPT) {
            forwarded.clear();
        }
        forwarded.add(key);
        return kit.answer({ ok: true });
    });

    return app;
};
