import type { PrismaClient } from "@intentic/prisma";
import type { Config } from "../config.js";
import { DAY_MS } from "../durations.js";
import { internalAccountMatcher } from "../me/internal-accounts.js";
import { type Capture, capturePosthog, type EventProperties, type PlatformEvent, posthogConfigured, stableUuid } from "./posthog.js";

/* THE PLATFORM'S DAY, IN COUNTS (`platform_daily`, 2026-12-15). One event a day with no person in it: how many accounts
 * were active, how many are new, how many sandboxes checked in, each with and without the team's own accounts
 * (`_external`, me/internal-accounts.ts). It is the denominator the browser analytics cannot give: a browser in the EEA
 * records nothing until its person answers, and one that says no sends nothing, so how many active people those
 * analytics never see is this count less theirs.
 *
 * Active means a sign-in session that was created or refreshed in the window: the app open, signed in, in some browser
 * or the desktop app (an open tab is a session in use). A session is refreshed at most once a day, so the 24-hour figure
 * is a lower bound and the 7-day one the steadier read. Sent by the daily sweep (retention.ts) once per rolled-up day,
 * with the admin rollup's latch; nothing without a PostHog key. */

const WEEK_MS = 7 * DAY_MS;

// Each account counted once, by its address; `_external` leaves the team's own out.
const both = (name: string, emails: readonly string[], internal: (email: string) => boolean): EventProperties => ({
    [name]: emails.length,
    [`${name}_external`]: emails.filter((email) => !internal(email)).length,
});

/** The platform's counts for the UTC day `day` (new accounts), and for the 24 hours and 7 days before `now`. */
export const platformDailyEvent = async (prisma: PrismaClient, config: Config, day: string, now: Date): Promise<PlatformEvent> => {
    const internal = internalAccountMatcher(config);
    const dayStart = new Date(`${day}T00:00:00.000Z`);
    const dayEnd = new Date(dayStart.getTime() + DAY_MS);
    const since = (ms: number) => new Date(now.getTime() - ms);
    const activeSince = (ms: number) =>
        prisma.user.findMany({
            where: { sessions: { some: { OR: [{ updatedAt: { gte: since(ms) } }, { createdAt: { gte: since(ms) } }] } } },
            select: { email: true },
        });
    const [active24h, active7d, created, total, checkedIn] = await Promise.all([
        activeSince(DAY_MS),
        activeSince(WEEK_MS),
        prisma.user.findMany({ where: { createdAt: { gte: dayStart, lt: dayEnd } }, select: { email: true } }),
        prisma.user.findMany({ select: { email: true } }),
        prisma.sandbox.findMany({ where: { lastSeenAt: { gte: since(DAY_MS) } }, select: { owner: { select: { email: true } }, hosted: { select: { id: true } } } }),
    ]);
    const emails = (rows: readonly { email: string }[]) => rows.map((row) => row.email);
    const owners = (rows: typeof checkedIn) => rows.map((row) => row.owner.email);
    return {
        event: `platform_daily`,
        distinctId: `intentic-platform`,
        timestamp: `${day}T23:59:59.000Z`,
        uuid: stableUuid(`platform_daily`, config.api.url, day),
        properties: {
            day,
            ...both(`accounts_active_24h`, emails(active24h), internal),
            ...both(`accounts_active_7d`, emails(active7d), internal),
            ...both(`accounts_new`, emails(created), internal),
            ...both(`accounts_total`, emails(total), internal),
            ...both(`sandboxes_checked_in_24h`, owners(checkedIn), internal),
            ...both(`sandboxes_checked_in_24h_hosted`, owners(checkedIn.filter((row) => row.hosted !== null)), internal),
        },
    };
};

/** Sends the day's event; answers what happened, for the sweep's log line. */
export const sendPlatformDaily = async (
    prisma: PrismaClient,
    config: Config,
    day: string,
    now: Date = new Date(),
    capture: Capture = capturePosthog,
): Promise<{ readonly sent: boolean; readonly skipped?: string }> => {
    if (!posthogConfigured(config)) {
        return { sent: false, skipped: `no PostHog key` };
    }
    return { sent: await capture(config, [await platformDailyEvent(prisma, config, day, now)]) };
};
