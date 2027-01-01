import type { OperatorProblem } from "@intentic/api-contract/ingress";
import { escapeHtml } from "@intentic/base/escape";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../config.js";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../durations.js";
import { linkEmail, operatorEmails, sendMail } from "../mail.js";

/* WHAT IS WRONG WITH THE PLATFORM NOW, for the people who run it (2026-12-28). Each watch says the whole of what it finds
 * standing, and what it stops finding closes. The operator's sandbox reads the open ones with a key of their own
 * (operator-problems.routes.ts) into its Inbox, and mail is what is left when no sandbox reads them. Until then every
 * problem was a mail, sent again every six hours, and only a person could carry it to the sandbox that could fix it.
 *
 * No title or detail names a person: the key reads every word here. Who a row is about stays in the admin panel. */

export interface OperatorFault {
    // The watch's own name for the problem, stable for as long as it is the same one.
    readonly key: string;
    readonly severity: OperatorProblem["severity"];
    readonly title: string;
    // The title in two pieces, as the Inbox lists it: what it is about in a few words, and what is wrong with it.
    readonly subject: string;
    readonly state: string;
    readonly detail: string;
    // When it last moved, for a fault that counts several things: a later moment is a new occurrence.
    readonly movedAt?: Date | undefined;
}

export interface ProblemDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Logger;
}

// A problem that comes back this soon after it closed is the same one, so a reading on the edge is told once.
const SAME_WITHIN_MS = 6 * HOUR_MS;
// How long a sandbox has to read a problem before it is mailed, on a platform that gave one the key.
const READ_WITHIN_MS = 15 * MINUTE_MS;
const MAIL_AGAIN_MS = 6 * HOUR_MS;
const HAPPENED_FOR_MS = 3 * DAY_MS;
// A watch that was switched off closes nothing: what nobody has found for this long is dropped from the list.
const FOUND_WITHIN_MS = 3 * DAY_MS;
const KEEP_CLOSED_MS = 90 * DAY_MS;
const LISTED = 100;
const FEED = `feed`;
// What the daily digest already mails (admin-digest.ts).
export const ATTENTION_SOURCE = `attention`;
export const UPKEEP_SOURCE = `upkeep`;

const problemId = (source: string, key: string): string => `${source}:${key}`;

/** What `source` finds standing now, all of it: the new ones open, the gone ones close. */
export const problemsStanding = async (prisma: PrismaClient, source: string, faults: readonly OperatorFault[], now: number): Promise<void> => {
    const at = new Date(now);
    const held = new Map((await prisma.operatorProblem.findMany({ where: { source, expiresAt: null } })).map((row) => [row.id, row]));
    for (const { key, severity, title, subject, state, detail, movedAt } of faults) {
        const id = problemId(source, key);
        const row = held.get(id);
        const said = { source, severity, title, subject, state, detail, foundAt: at };
        const fresh = { ...said, openedAt: movedAt ?? at, standsFrom: at, closedAt: null, mailedAt: null };
        if (row === undefined) {
            await prisma.operatorProblem.create({ data: { id, ...fresh } });
        } else if ((movedAt !== undefined && movedAt > row.openedAt) || (row.closedAt !== null && now - row.closedAt.getTime() >= SAME_WITHIN_MS)) {
            await prisma.operatorProblem.update({ where: { id }, data: fresh });
        } else {
            await prisma.operatorProblem.update({ where: { id }, data: row.closedAt === null ? said : { ...said, standsFrom: at, closedAt: null } });
        }
    }
    await prisma.operatorProblem.updateMany({
        where: { source, expiresAt: null, closedAt: null, id: { notIn: faults.map((fault) => problemId(source, fault.key)) } },
        data: { closedAt: at },
    });
};

/** Something that happened once and no later pass can find again. `mailed` when its own mail already told the operators. */
export const problemHappened = async (prisma: PrismaClient, source: string, fault: OperatorFault, now: number, mailed = false): Promise<void> => {
    const at = new Date(now);
    const id = problemId(source, fault.key);
    const { severity, title, subject, state, detail } = fault;
    const row = {
        source,
        severity,
        title,
        subject,
        state,
        detail,
        openedAt: at,
        standsFrom: at,
        foundAt: at,
        closedAt: null,
        expiresAt: new Date(now + HAPPENED_FOR_MS),
        mailedAt: mailed ? at : null,
    };
    await prisma.operatorProblem.upsert({ where: { id }, create: { id, ...row }, update: row });
};

const openAt = (now: number): Prisma.OperatorProblemWhereInput => ({
    closedAt: null,
    OR: [{ expiresAt: null, foundAt: { gt: new Date(now - FOUND_WITHIN_MS) } }, { expiresAt: { gt: new Date(now) } }],
});

// A row's severity is a plain column, whose own order puts `info` over `warning`.
const RANK: Readonly<Record<OperatorProblem["severity"], number>> = { danger: 0, warning: 1, info: 2 };
const severityOf = (stored: string): OperatorProblem["severity"] => (stored === `danger` || stored === `info` ? stored : `warning`);

/** The open problems, worst and newest first, for the sandbox asking; reading them is what keeps them out of the mail. */
export const readProblems = async (prisma: PrismaClient, now: number): Promise<OperatorProblem[]> => {
    const rows = await prisma.operatorProblem.findMany({ where: openAt(now), orderBy: [{ severity: `asc` }, { openedAt: `desc` }], take: LISTED });
    const readAt = new Date(now);
    await prisma.operatorFeedRead.upsert({ where: { id: FEED }, create: { id: FEED, readAt }, update: { readAt } });
    return rows
        .map((row) => ({
            id: row.id,
            severity: severityOf(row.severity),
            title: row.title,
            // None on a row written before it was kept, until its watch finds it again.
            ...(row.subject === null || row.state === null ? {} : { subject: row.subject, state: row.state }),
            detail: row.detail,
            since: row.openedAt.toISOString(),
        }))
        .toSorted((left, right) => RANK[left.severity] - RANK[right.severity]);
};

const lastRead = async (prisma: PrismaClient): Promise<number> => (await prisma.operatorFeedRead.findUnique({ where: { id: FEED } }))?.readAt.getTime() ?? 0;

/** Whether a sandbox has read the problems within a day, so the daily digest has nothing left to tell. */
export const problemsAreRead = async (prisma: PrismaClient, now: number): Promise<boolean> => now - (await lastRead(prisma)) < DAY_MS;

/** Mails the operators the open problems no sandbox has read, when one of them is due: new, or last mailed six hours ago. */
export const mailUnreadProblems = async ({ prisma, config, logger }: ProblemDeps, now: number): Promise<void> => {
    const admins = operatorEmails(config);
    if (admins.length === 0) {
        return;
    }
    const waited = config.operator.keyHash === `` ? now : now - READ_WITHIN_MS;
    const [read, open] = await Promise.all([
        lastRead(prisma),
        prisma.operatorProblem.findMany({
            where: { ...openAt(now), source: { notIn: [ATTENTION_SOURCE, UPKEEP_SOURCE] }, standsFrom: { lte: new Date(waited) } },
            orderBy: [{ severity: `asc` }, { openedAt: `desc` }],
        }),
    ]);
    const unread = open.filter((row) => row.standsFrom.getTime() > read);
    const due = unread.filter((row) => row.mailedAt === null || (row.expiresAt === null && now - row.mailedAt.getTime() >= MAIL_AGAIN_MS));
    const [first] = due;
    if (first === undefined) {
        return;
    }
    // One that happened once is mailed once; the rest of what stands is told beside whatever is due.
    const told = unread.filter((row) => row.expiresAt === null || due.includes(row));
    await sendMail(config, logger, {
        to: admins.join(`, `),
        subject: `intentic: ${first.title}${told.length === 1 ? `` : ` and ${told.length - 1} more`}`,
        link: config.webOrigin,
        html: linkEmail({
            heading: escapeHtml(first.title),
            body: escapeHtml(first.detail),
            details: told
                .filter((row) => row !== first)
                .map((row) => `<p style="color: #555; line-height: 1.5;"><b>${escapeHtml(row.title)}</b><br />${escapeHtml(row.detail)}</p>`)
                .join(``),
            action: `Open the admin panel`,
            link: config.webOrigin,
        }),
    });
    await prisma.operatorProblem.updateMany({ where: { id: { in: told.map((row) => row.id) } }, data: { mailedAt: new Date(now) } });
};

/** Drops what closed or lapsed long ago. */
export const sweepProblems = (prisma: PrismaClient, now: Date) => {
    const before = new Date(now.getTime() - KEEP_CLOSED_MS);
    return prisma.operatorProblem.deleteMany({ where: { OR: [{ closedAt: { lt: before } }, { foundAt: { lt: before } }] } });
};
