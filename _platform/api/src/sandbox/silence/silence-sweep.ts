import { randomUUID } from "node:crypto";
import { type HostReport, SILENCE_PREFERENCE } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { DAY_MS, MINUTE_MS } from "../../durations.js";
import { JOB_SILENCE, runExclusive } from "../../jobs-lock.js";
import { storedPreferences } from "../../me/preferences.js";
import { hostReportsOf, sleepOf } from "../host-report.js";
import { getMachine, isFlyGone, LIVE_STATES } from "../hosted/fly/fly.js";
import { secondHostOf, takenOverOf } from "../second/second-host.js";
import { type EdgesNow, edgesNow } from "./edge-watch.js";
import { goingOf } from "./going.js";
import { realSenders, teller, type Tell, type ToldOn } from "./silence-tell.js";
import { ABSENCE_MS, hostKey, hostOf, isOurOutage, outageIsOver, type Quiet, RECORD_MS, type SilenceVerdict, silenceVerdict } from "./silence-verdict.js";
import { pushOf, returnMail, type ReturnNews, returnWords, silenceMail, type SilenceNews, silenceWords } from "./silence-words.js";

/* THE LOOK, once a minute, one replica at a time (2026-12-31): which sandboxes held a tunnel at the last look and hold none
 * now, whether that is news to their owner (silence-verdict.ts), and which of those told of are back. Everything it needs
 * is in the database, so a restart of the api forgets nothing. A message goes first and is stamped after: a stamp before a
 * send that failed would be the one message lost. */

const LOOK_EVERY_MS = MINUTE_MS;
// Back for this long before its owner is told so: a tunnel that dials and drops is not back.
const BACK_FOR_MS = 3 * MINUTE_MS;
// Those lost together come back one after another; the message of their return waits this long for the last of them.
const TOGETHER_MS = 15 * MINUTE_MS;
// Drops this close together are one event, when it is asked whether they are ours.
const AT_ONCE_MS = 3 * MINUTE_MS;
// A sandbox nobody was told of and that has not come back by now is not looked at any more; its return begins anew.
const GIVEN_UP_MS = 14 * DAY_MS;
const KEPT_MS = 31 * DAY_MS;
const EDGES = `edges`;

const ROW = {
    id: true,
    name: true,
    tunnelId: true,
    ownerId: true,
    lastSeenAt: true,
    firstAnnouncedAt: true,
    hostReport: true,
    sleepCheckedAt: true,
    goingAt: true,
    goingWhy: true,
    activeHost: true,
    secondHost: true,
    takenOver: true,
    removedAt: true,
    owner: { select: { id: true, email: true, preferences: true } },
    hosted: { select: { appName: true, machineId: true, wokeAt: true } },
} as const;

export interface SweepDeps {
    readonly prisma: PrismaClient;
    readonly logger: Pick<Logger, `info` | `warn` | `error`>;
    readonly config: Config;
    readonly tell: Tell;
    // Whether a machine of ours runs, as its provider says: a stretch stays open for a while after it slept.
    readonly machineRuns: (machine: { readonly appName: string; readonly machineId: string }) => Promise<boolean>;
}

const openSilences = (prisma: PrismaClient) =>
    prisma.sandboxSilence.findMany({ where: { backAt: null }, include: { sandbox: { select: ROW } }, orderBy: { since: `asc` } });
type OpenSilence = Awaited<ReturnType<typeof openSilences>>[number];

const wants = (stored: OpenSilence[`sandbox`][`owner`][`preferences`]): boolean => storedPreferences(stored)[SILENCE_PREFERENCE] !== `off`;

// Its newest report from the computer that runs it: one from a computer it was moved away from says nothing of this one.
const reportOf = (sandbox: OpenSilence[`sandbox`]): HostReport | null => {
    const host = hostOf(sandbox.activeHost)?.host;
    return hostReportsOf(sandbox.hostReport).find((report) => host === undefined || hostKey(report.machine) === hostKey(host)) ?? null;
};

/* THE OWNERS A DROP TOOK, against the owners there were: what tells an outage of ours from people's own computers. */
const ownersOf = async (prisma: PrismaClient, tunnelIds: readonly string[]): Promise<number> => {
    const rows = await prisma.sandbox.findMany({ where: { tunnelId: { in: [...tunnelIds] }, removedAt: null }, select: { ownerId: true }, distinct: [`ownerId`] });
    return new Set(rows.map((row) => row.ownerId)).size;
};

interface Watch {
    readonly since: Date;
    readonly at: Date;
    readonly held: readonly string[];
    readonly outageAt: Date | null;
    readonly outage: readonly string[];
}

// Opens a silence for each sandbox that held a tunnel at the last look and holds none now, and judges whether the drop is
// ours. Answers the outage as it stands after.
const openNew = async (deps: SweepDeps, watch: Watch, edges: EdgesNow, open: readonly OpenSilence[], now: Date): Promise<Pick<Watch, `outageAt` | `outage`>> => {
    const { prisma, logger } = deps;
    const lost = watch.held.filter((id) => !edges.held.has(id));
    const outage = new Set(watch.outage);
    let { outageAt } = watch;
    if (lost.length > 0) {
        const lately = open.filter((silence) => !silence.ours && silence.toldAt === null && now.getTime() - silence.since.getTime() < AT_ONCE_MS + LOOK_EVERY_MS);
        const together = [...new Set([...lost, ...lately.map((silence) => silence.sandbox.tunnelId)])].filter((id) => !edges.held.has(id));
        if (outageAt !== null || (together.length > 1 && isOurOutage(await ownersOf(prisma, together), await ownersOf(prisma, [...watch.held, ...together])))) {
            if (outageAt === null) {
                logger.warn({ sandboxes: together.length, held: watch.held.length }, `silence: many owners' tunnels dropped at once; taken for an outage of ours, nobody is told`);
            }
            outageAt ??= now;
            for (const id of together) {
                outage.add(id);
            }
            await prisma.sandboxSilence.updateMany({ where: { id: { in: lately.map((silence) => silence.id) } }, data: { ours: true } });
        }
        const rows = await prisma.sandbox.findMany({
            where: { tunnelId: { in: lost }, removedAt: null },
            select: { id: true, tunnelId: true },
        });
        const known = new Set(open.map((silence) => silence.sandboxId));
        // One told of as back, whose return nobody has heard of yet, never came back: the same silence goes on.
        const again = await prisma.sandboxSilence.findMany({
            where: { sandboxId: { in: rows.map((row) => row.id) }, toldAt: { not: null }, backAt: { not: null }, backToldAt: null },
            select: { id: true, sandboxId: true },
        });
        await prisma.sandboxSilence.updateMany({ where: { id: { in: again.map((silence) => silence.id) } }, data: { backAt: null } });
        for (const silence of again) {
            known.add(silence.sandboxId);
        }
        await prisma.sandboxSilence.createMany({
            data: rows
                .filter((row) => !known.has(row.id))
                .map((row) => ({ sandboxId: row.id, since: watch.at, clockFrom: now, ours: outageAt !== null && outage.has(row.tunnelId) })),
        });
    }
    if (outageAt === null) {
        return { outageAt: null, outage: [] };
    }
    const missing = [...outage].filter((id) => !edges.held.has(id));
    if (!outageIsOver(outage.size, missing.length, outageAt, now)) {
        return { outageAt, outage: [...outage] };
    }
    logger.info({ sandboxes: outage.size, missing: missing.length }, `silence: the outage of ours is over`);
    await prisma.sandboxSilence.updateMany({ where: { ours: true, backAt: null }, data: { ours: false, clockFrom: now } });
    return { outageAt: null, outage: [] };
};

// Silences that explained themselves: they say nothing of whether the computer is one that is switched off at times, since
// one that says so each time is heard when it is lost.
const EXPLAINED: ReadonlySet<string> = new Set<Quiet>([`asleep`, `on-purpose`, `returning`, `ours`]);

// What came back: a silence nobody was told of that lasted minutes or explained itself goes, and a longer one stays as this
// computer's record.
const closeReturned = async (prisma: PrismaClient, returned: readonly OpenSilence[], now: Date): Promise<void> => {
    const passing = returned.filter(
        (silence) =>
            silence.toldAt === null &&
            (silence.ours || EXPLAINED.has(silence.quiet ?? ``) || now.getTime() - silence.since.getTime() < ABSENCE_MS),
    );
    const kept = returned.filter((silence) => !passing.includes(silence));
    await prisma.sandboxSilence.deleteMany({ where: { id: { in: passing.map((silence) => silence.id) } } });
    await prisma.sandboxSilence.updateMany({ where: { id: { in: kept.map((silence) => silence.id) } }, data: { backAt: now } });
};

interface Due {
    readonly silence: OpenSilence;
    readonly verdict: SilenceVerdict & { readonly tell: true };
    readonly report: HostReport | null;
}

const judge = async (deps: SweepDeps, watch: Watch, edges: EdgesNow, silent: readonly OpenSilence[], now: Date): Promise<Due[]> => {
    const { prisma } = deps;
    const waiting = silent.filter((silence) => silence.toldAt === null);
    if (waiting.length === 0) {
        return [];
    }
    const records = await prisma.sandboxSilence.findMany({
        where: { sandboxId: { in: waiting.map((silence) => silence.sandboxId) }, backAt: { gte: new Date(now.getTime() - RECORD_MS) } },
        select: { sandboxId: true, since: true, backAt: true, toldAt: true },
    });
    // The same owner's other sandboxes: one of them reachable on the same computer is that computer answering.
    const others = await prisma.sandbox.findMany({
        where: { ownerId: { in: [...new Set(waiting.map((silence) => silence.sandbox.ownerId))] }, removedAt: null },
        select: { ownerId: true, tunnelId: true, activeHost: true },
    });
    const up = new Set(
        others.flatMap((other) => {
            const host = hostOf(other.activeHost)?.host;
            return host !== undefined && edges.held.has(other.tunnelId) ? [`${other.ownerId} ${hostKey(host)}`] : [];
        }),
    );
    const due: Due[] = [];
    for (const silence of waiting) {
        const { sandbox } = silence;
        // Every tunnel an edge held dropped as it restarted, so the time to dial back counts from there.
        const clockFrom = new Date(Math.max(silence.clockFrom.getTime(), edges.newestStart > silence.since ? edges.newestStart.getTime() : 0));
        const active = hostOf(sandbox.activeHost);
        const activeSince = Date.parse(active?.since ?? ``) || 0;
        const report = reportOf(sandbox);
        const spokeAt = [report === null ? 0 : Date.parse(report.at), sandbox.sleepCheckedAt?.getTime() ?? 0].filter((at) => at > silence.since.getTime());
        const siblingUp = active !== undefined && up.has(`${sandbox.ownerId} ${hostKey(active.host)}`);
        const hosted = sandbox.hosted;
        const verdict = silenceVerdict(
            {
                since: silence.since,
                clockFrom,
                ours: silence.ours,
                wanted: wants(sandbox.owner.preferences),
                asleep: hosted === null ? sleepOf({ reports: hostReportsOf(sandbox.hostReport), sleepCheckedAt: sandbox.sleepCheckedAt, lastSeenAt: sandbox.lastSeenAt }, now.getTime()) !== null : hosted.wokeAt === null,
                hosted: hosted !== null,
                going: goingOf(sandbox),
                answeredAt: siblingUp ? now : spokeAt.length === 0 ? null : new Date(Math.max(...spokeAt)),
                report: report !== null && Date.parse(report.at) > silence.since.getTime() ? report : null,
                watchedSince: new Date(Math.max(watch.since.getTime(), sandbox.firstAnnouncedAt?.getTime() ?? now.getTime(), activeSince)),
                absences: records.filter((record) => record.sandboxId === sandbox.id && record.since.getTime() >= activeSince),
            },
            now,
        );
        if (!verdict.tell) {
            if (silence.quiet !== verdict.why) {
                await prisma.sandboxSilence.update({ where: { id: silence.id }, data: { quiet: verdict.why } });
            }
            continue;
        }
        if (hosted !== null && !(await deps.machineRuns(hosted))) {
            await prisma.sandboxSilence.update({ where: { id: silence.id }, data: { quiet: `asleep` } });
            continue;
        }
        due.push({ silence, verdict, report });
    }
    return due;
};

const groupBy = <T>(items: readonly T[], key: (item: T) => string): T[][] => [...Map.groupBy(items, key).values()];

// One message for what was lost together: an owner's sandboxes on one computer, all with the same said of it.
const tellLost = async (deps: SweepDeps, due: readonly Due[], now: Date): Promise<void> => {
    const groups = groupBy(due, ({ silence, verdict }) => {
        const host = hostOf(silence.sandbox.activeHost)?.host;
        return `${silence.sandbox.ownerId} ${verdict.computer} ${host === undefined ? silence.sandboxId : hostKey(host)}`;
    });
    for (const group of groups) {
        const [first] = group;
        if (first === undefined) {
            continue;
        }
        const { sandbox } = first.silence;
        const tellId = randomUUID();
        const seconds = new Set(group.map(({ silence }) => secondHostOf(silence.sandbox.secondHost)?.host));
        const [second] = seconds;
        const news: SilenceNews = {
            tellId,
            sandboxes: group.map(({ silence }) => ({ id: silence.sandboxId, name: silence.sandbox.name })),
            host: sandbox.hosted === null ? hostOf(sandbox.activeHost)?.host : undefined,
            computer: first.verdict.computer,
            forMs: now.getTime() - Math.min(...group.map(({ silence }) => silence.since.getTime())),
            ...(group.length === 1 && first.verdict.was !== undefined ? { was: first.verdict.was } : {}),
            ...(seconds.size === 1 && second !== undefined ? { second } : {}),
            ...(first.report === null ? {} : { report: first.report }),
        };
        try {
            const words = silenceWords(news);
            // Before the push, since an app that gets one asks for its words at once.
            await deps.prisma.sandboxSilence.updateMany({
                where: { id: { in: group.map(({ silence }) => silence.id) } },
                data: { tellId, words: { ...words, quiet: false } },
            });
            const toldOn = await deps.tell(sandbox.owner, { sandboxId: sandbox.id, push: pushOf(words, tellId, false), mail: silenceMail(deps.config, news) });
            await stampTold(deps, group, toldOn, now);
        } catch (error) {
            deps.logger.error({ err: error, sandboxId: sandbox.id }, `silence: telling the owner failed; tried again at the next look`);
        }
    }
};

const stampTold = async (deps: SweepDeps, group: readonly Due[], toldOn: ToldOn, now: Date): Promise<void> => {
    for (const { silence, verdict } of group) {
        await deps.prisma.sandboxSilence.update({
            where: { id: silence.id },
            data: { toldAt: now, toldOn, computer: verdict.computer, quiet: null },
        });
        deps.logger.info({ sandboxId: silence.sandboxId, computer: verdict.computer, was: verdict.was, toldOn }, `silence: a sandbox cannot be reached, its owner was told`);
    }
};

const nowOn = (host: string, stored: unknown, since: Date): NonNullable<ReturnNews[`nowOn`]> => {
    const backupAt = Date.parse(takenOverOf(stored)?.backupAt ?? ``);
    return Number.isNaN(backupAt) ? { host } : { host, backupAgeMs: Math.max(0, since.getTime() - backupAt) };
};

// Those told of that are back, once that has held: one message for what was told in one.
const tellBack = async (deps: SweepDeps, edges: EdgesNow, now: Date): Promise<void> => {
    const back = await deps.prisma.sandboxSilence.findMany({
        where: { toldAt: { not: null }, backAt: { not: null }, backToldAt: null },
        include: { sandbox: { select: ROW } },
        orderBy: { backAt: `asc` },
    });
    const stable = back.filter((silence) => edges.held.has(silence.sandbox.tunnelId) && silence.backAt !== null && now.getTime() - silence.backAt.getTime() >= BACK_FOR_MS);
    for (const group of groupBy(stable, (silence) => silence.tellId ?? silence.id)) {
        const [first] = group;
        if (first?.backAt == null) {
            continue;
        }
        const missing = first.tellId === null ? 0 : await deps.prisma.sandboxSilence.count({ where: { tellId: first.tellId, OR: [{ backAt: null }, { backAt: { gt: new Date(now.getTime() - BACK_FOR_MS) } }] } });
        if (missing > 0 && now.getTime() - first.backAt.getTime() < TOGETHER_MS) {
            continue;
        }
        const { sandbox } = first;
        const active = hostOf(sandbox.activeHost);
        const tellId = first.tellId ?? first.id;
        const news: ReturnNews = {
            tellId,
            sandboxes: group.map((silence) => ({ id: silence.sandboxId, name: silence.sandbox.name })),
            awayMs: Math.max(...group.map((silence) => (silence.backAt ?? now).getTime() - silence.since.getTime())),
            // Taken over since: the row names another computer than the one it was lost on.
            ...(active !== undefined && Date.parse(active.since) > first.since.getTime() ? { nowOn: nowOn(active.host, sandbox.takenOver, first.since) } : {}),
        };
        try {
            const words = returnWords(news);
            const ids = group.map((silence) => silence.id);
            // Before the push, since an app that gets one asks for its words at once.
            await deps.prisma.sandboxSilence.updateMany({ where: { id: { in: ids } }, data: { words: { ...words, quiet: true } } });
            const toldOn = wants(sandbox.owner.preferences)
                ? await deps.tell(sandbox.owner, { sandboxId: sandbox.id, push: pushOf(words, tellId, true), mail: returnMail(deps.config, news) })
                : `nothing`;
            await deps.prisma.sandboxSilence.updateMany({ where: { id: { in: ids } }, data: { backToldAt: now } });
            deps.logger.info({ sandboxId: sandbox.id, awayMs: news.awayMs, toldOn }, `silence: a sandbox is back`);
        } catch (error) {
            deps.logger.error({ err: error, sandboxId: sandbox.id }, `silence: telling the owner of its return failed; tried again at the next look`);
        }
    }
};

const tidy = async (prisma: PrismaClient, open: readonly OpenSilence[], now: Date): Promise<void> => {
    const removed = open.filter((silence) => silence.sandbox.removedAt !== null);
    await prisma.sandboxSilence.deleteMany({ where: { id: { in: removed.map((silence) => silence.id) } } });
    const old = open.filter((silence) => silence.toldAt === null && now.getTime() - silence.since.getTime() > GIVEN_UP_MS);
    await prisma.sandboxSilence.updateMany({ where: { id: { in: old.map((silence) => silence.id) } }, data: { backAt: now } });
    await prisma.sandboxSilence.deleteMany({ where: { backAt: { lt: new Date(now.getTime() - KEPT_MS) } } });
};

/** One look. `blind` when no edge was heard lately, and then nothing is judged or changed. */
export const lookForSilence = async (deps: SweepDeps, now: Date = new Date()): Promise<{ readonly blind: boolean; readonly told: number }> => {
    const { prisma } = deps;
    const edges = await edgesNow(prisma, now);
    if (edges === undefined) {
        return { blind: true, told: 0 };
    }
    const held = [...edges.held].toSorted();
    const watch = await prisma.edgeWatch.findUnique({ where: { id: EDGES } });
    if (watch === null) {
        await prisma.edgeWatch.create({ data: { id: EDGES, since: now, at: now, held, outageAt: null, outage: [] } });
        return { blind: false, told: 0 };
    }
    const outage = await openNew(deps, watch, edges, await openSilences(prisma), now);
    const open = await openSilences(prisma);
    await tidy(prisma, open, now);
    const live = open.filter((silence) => silence.sandbox.removedAt === null);
    await closeReturned(prisma, live.filter((silence) => edges.held.has(silence.sandbox.tunnelId)), now);
    const due = await judge(deps, watch, edges, live.filter((silence) => !edges.held.has(silence.sandbox.tunnelId)), now);
    await tellLost(deps, due, now);
    await tellBack(deps, edges, now);
    // Last: a look cut off before here finds the same drops again, and a silence already open is not opened twice.
    await prisma.edgeWatch.update({ where: { id: EDGES }, data: { at: now, held, ...outage, outage: [...outage.outage] } });
    return { blind: false, told: due.length };
};

const runsAtFly =
    (config: Config): SweepDeps[`machineRuns`] =>
    async (machine) => {
        try {
            return LIVE_STATES.has((await getMachine(config.hosted.flyApiToken, machine.appName, machine.machineId)).state);
        } catch (error) {
            if (isFlyGone(error)) {
                return false;
            }
            throw error;
        }
    };

// Boot wiring (main.ts). Off without the edge's token: no edge can speak to this platform then.
export const startSilenceWatch = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    if (config.ingress.platformToken === ``) {
        return;
    }
    const deps: SweepDeps = { prisma, config, logger, tell: teller(prisma, config, logger, realSenders(config, logger)), machineRuns: runsAtFly(config) };
    let looking = false;
    const tick = (): void => {
        if (looking) {
            return;
        }
        looking = true;
        void runExclusive(config, JOB_SILENCE, async () => {
            await lookForSilence(deps);
        })
            .catch((error) => logger.error({ err: error }, `silence watch failed; tried again in a minute`))
            .finally(() => {
                looking = false;
            });
    };
    // allow(product-polling): what is watched for is that nothing comes, and that announces itself to nobody
    setInterval(tick, LOOK_EVERY_MS);
};
