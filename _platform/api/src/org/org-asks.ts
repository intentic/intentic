import type { OrgConsoleAsk } from "@intentic/api-contract";
import type { OrgAskBody } from "@intentic/api-contract/ingress";
import { escapeHtml } from "@intentic/base/escape";
import type { Prisma, PrismaClient } from "@intentic/prisma";
import {
    type OrgAllowance,
    type OrgAsk,
    type OrgAskAnswer,
    OrgAskAnswerSchema,
    orgAskAnswers,
    type OrgSection,
    OrgSectionSchema,
} from "@intentic/sandbox-contract/schemas/organisation";
import { ORPCError } from "@orpc/server";
import type { Logger } from "pino";
import { homePath, page } from "@intentic/sandbox-contract/app-routes";
import type { Config } from "../config.js";
import { DAY_MS, MINUTE_MS } from "../durations.js";
import { linkEmail, sendMail } from "../mail.js";
import { adminsOf } from "./org-holders.js";

/* WHAT A SANDBOX ASKS ITS ORGANISATION FOR (2026-12-26). A policy that holds a section ends a person's work, or an
 * agent's, at "ask your admin". The ask is kept here, every admin sees it on the organisation's page and in one mail, and
 * the answer reaches the sandbox with its policy (org-policy.ts), which the daemon is holding a call open for. */

// How long an answered ask is still told: to the sandbox, so whoever asked sees the answer, and on the console.
const ANSWERED_SHOWN_MS = 7 * DAY_MS;
const OPEN_FOR_MS = 60 * MINUTE_MS;
// A sandbox with this many asks waiting is a loop, not a department.
const WAITING_MAX = 40;
// Asks that arrive within this of a mail are usually on the page that mail already opened; the ones still waiting then
// are mailed together (`mailWaitingAsks`).
const MAIL_EVERY_MS = 10 * MINUTE_MS;
const MAIL_SWEEP_MS = 2 * MINUTE_MS;

// The sections in the words the editor's pages carry, for the mail, which is in English as every mail here is.
const SECTION_WORDS: Readonly<Record<OrgSection, string>> = {
    models: `Models`,
    agent: `the agent's settings`,
    environment: `Environment`,
    secrets: `Secrets and connections`,
    "data-protection": `Data protection`,
    extensions: `Extensions`,
    access: `Access`,
    areas: `Folders`,
    personas: `Roles`,
    updates: `Automatic updates`,
};

const ROW = {
    id: true,
    sandboxId: true,
    section: true,
    need: true,
    title: true,
    why: true,
    askedBy: true,
    createdAt: true,
    answer: true,
    answeredBy: true,
    answeredAt: true,
    note: true,
    until: true,
    endedAt: true,
} as const satisfies Prisma.OrgAskSelect;
type AskRow = Prisma.OrgAskGetPayload<{ select: typeof ROW }>;

// Rows of a section or an answer this build does not know (a rolled-back platform) are left out rather than guessed at.
const toAsk = (row: AskRow): OrgAsk | undefined => {
    const section = OrgSectionSchema.safeParse(row.section);
    const answer = row.answer === null ? undefined : OrgAskAnswerSchema.safeParse(row.answer);
    if (!section.success || answer?.success === false) {
        return undefined;
    }
    const ask: OrgAsk = { id: row.id, section: section.data, title: row.title, by: row.askedBy, at: row.createdAt.toISOString() };
    if (row.need !== null) {
        ask.need = row.need;
    }
    if (row.why !== null) {
        ask.why = row.why;
    }
    if (answer !== undefined) {
        ask.answer = answer.data;
    }
    if (row.answeredBy !== null) {
        ask.answeredBy = row.answeredBy;
    }
    if (row.answeredAt !== null) {
        ask.answeredAt = row.answeredAt.toISOString();
    }
    if (row.note !== null) {
        ask.note = row.note;
    }
    if (row.until !== null) {
        ask.until = row.until.toISOString();
    }
    return ask;
};

/** Whether this answered ask still holds its section open in its sandbox at `now`. */
const opens = (row: Pick<AskRow, `answer` | `until` | `endedAt`>, now: Date): boolean =>
    row.endedAt === null && (row.answer === `sandbox` || (row.answer === `hour` && row.until !== null && row.until > now));

// What is worth reading of a set of asks: the ones waiting, the ones answered lately, the ones still holding something open.
const shownWhere = (now: Date): Prisma.OrgAskWhereInput => ({
    OR: [{ answeredAt: null }, { answeredAt: { gte: new Date(now.getTime() - ANSWERED_SHOWN_MS) } }, { answer: `sandbox`, endedAt: null }],
});

/** What one sandbox's policy says of its asks: the sections they hold open there, and the asks themselves. */
export const asksOfSandbox = async (prisma: PrismaClient, sandboxId: string, now: Date): Promise<{ readonly allowed: OrgAllowance[]; readonly asks: OrgAsk[] }> => {
    const rows = await prisma.orgAsk.findMany({ where: { sandboxId, ...shownWhere(now) }, select: ROW, orderBy: { createdAt: `desc` }, take: 100 });
    const shown = rows.flatMap((row) => {
        const ask = toAsk(row);
        return ask === undefined ? [] : [{ row, ask }];
    });
    return {
        allowed: shown.filter(({ row }) => opens(row, now)).map(({ ask }) => (ask.until === undefined ? { section: ask.section } : { section: ask.section, until: ask.until })),
        asks: shown.map(({ ask }) => ask),
    };
};

/** The organisation's asks as its console draws them, and the sections each sandbox has open by one. */
export const asksOfOrg = async (prisma: PrismaClient, orgId: string, now: Date) => {
    const rows = await prisma.orgAsk.findMany({
        where: { orgId, ...shownWhere(now) },
        select: { ...ROW, sandbox: { select: { name: true } } },
        orderBy: { createdAt: `desc` },
        take: 500,
    });
    const shown = rows.flatMap((row) => {
        const ask = toAsk(row);
        return ask === undefined ? [] : [{ row, ask: { ...ask, sandboxId: row.sandboxId, sandboxName: row.sandbox.name } satisfies OrgConsoleAsk }];
    });
    const recent = now.getTime() - ANSWERED_SHOWN_MS;
    return {
        asks: [
            ...shown.filter(({ row }) => row.answeredAt === null).toReversed(),
            ...shown.filter(({ row }) => row.answeredAt !== null && row.answeredAt.getTime() >= recent).toSorted((a, b) => Number(b.row.answeredAt) - Number(a.row.answeredAt)),
        ].map(({ ask }) => ask),
        openedIn: (sandboxId: string) =>
            shown
                .filter(({ row }) => row.sandboxId === sandboxId && opens(row, now))
                .map(({ ask }) => (ask.until === undefined ? { askId: ask.id, section: ask.section } : { askId: ask.id, section: ask.section, until: ask.until })),
    };
};

export type AskOutcome = `asked` | `personal` | `too-many`;

/** Keeps what a sandbox asked, or takes an ask back. The same thing asked again is the same ask, with the newer reason. */
export const recordAsk = async (prisma: PrismaClient, sandbox: { readonly id: string; readonly orgId: string | null }, body: OrgAskBody): Promise<{ readonly outcome: AskOutcome; readonly fresh: boolean }> => {
    const { id: sandboxId, orgId } = sandbox;
    if (orgId === null) {
        return { outcome: `personal`, fresh: false };
    }
    if (`withdraw` in body) {
        await prisma.orgAsk.deleteMany({ where: { sandboxId, need: body.withdraw, answeredAt: null } });
        return { outcome: `asked`, fresh: false };
    }
    const { section, need, title, why, by } = body.ask;
    return prisma.$transaction(async (tx) => {
        // Two presses of one button are one ask: the sandbox's row is what makes the second wait for the first.
        await tx.$queryRaw`SELECT id FROM sandbox WHERE id = ${sandboxId} FOR UPDATE`;
        const waiting = await tx.orgAsk.findMany({ where: { sandboxId, answeredAt: null }, select: { id: true, section: true, need: true, askedBy: true } });
        const same = waiting.find((row) => (need === undefined ? row.need === null && row.section === section && row.askedBy === by : row.need === need));
        if (same !== undefined) {
            if (why !== undefined) {
                await tx.orgAsk.update({ where: { id: same.id }, data: { why } });
            }
            return { outcome: `asked`, fresh: false };
        }
        if (waiting.length >= WAITING_MAX) {
            return { outcome: `too-many`, fresh: false };
        }
        await tx.orgAsk.create({ data: { orgId, sandboxId, section, need: need ?? null, title, why: why ?? null, askedBy: by } });
        return { outcome: `asked`, fresh: true };
    });
};

/**
 * An admin's answer, under the organisation's row lock. What opens a section for a sandbox or for everyone also answers
 * whoever else waits for that same section there, so one press is not repeated down a list.
 */
export const answerAsk = async (
    tx: Prisma.TransactionClient,
    org: { readonly id: string; readonly policy: Prisma.JsonValue },
    given: { readonly askId: string; readonly answer: OrgAskAnswer; readonly note?: string | undefined; readonly by: string },
    now: Date,
): Promise<void> => {
    const row = await tx.orgAsk.findFirst({ where: { id: given.askId, orgId: org.id }, select: ROW });
    const ask = row === null ? undefined : toAsk(row);
    if (row === null || ask === undefined) {
        throw new ORPCError(`NOT_FOUND`, { message: `that request is gone: it was taken back` });
    }
    if (row.answeredAt !== null) {
        throw new ORPCError(`CONFLICT`, { message: `${row.answeredBy ?? `another admin`} already answered this one` });
    }
    if (!orgAskAnswers(ask).includes(given.answer)) {
        throw new ORPCError(`BAD_REQUEST`, { message: `this request cannot be answered that way` });
    }
    const note = given.note === undefined || given.note === `` ? null : given.note;
    const data = { answer: given.answer, answeredBy: given.by, answeredAt: now, note, until: given.answer === `hour` ? new Date(now.getTime() + OPEN_FOR_MS) : null };
    await tx.orgAsk.update({ where: { id: row.id }, data });
    if (given.answer === `once` || given.answer === `declined`) {
        return;
    }
    const alike = { orgId: org.id, section: row.section, need: null, answeredAt: null };
    await tx.orgAsk.updateMany({ where: given.answer === `everyone` ? alike : { ...alike, sandboxId: row.sandboxId }, data });
    if (given.answer === `everyone`) {
        const stored = org.policy !== null && typeof org.policy === `object` && !Array.isArray(org.policy) ? org.policy : {};
        const sections = stored[`sections`] !== null && typeof stored[`sections`] === `object` && !Array.isArray(stored[`sections`]) ? stored[`sections`] : {};
        await tx.organisation.update({
            where: { id: org.id },
            data: { policy: { ...stored, sections: { ...sections, [row.section]: `open` } }, policyVersion: { increment: 1 } },
        });
    }
};

interface MailDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Logger;
}

/** Mails the organisation's admins of what waits for them and was in no mail yet, at most once per MAIL_EVERY_MS. */
export const mailAdmins = async ({ prisma, config, logger }: MailDeps, orgId: string, now: Date): Promise<void> => {
    const waiting = await prisma.orgAsk.findMany({
        where: { orgId, answeredAt: null },
        select: { ...ROW, mailedAt: true, sandbox: { select: { name: true } } },
        orderBy: { createdAt: `asc` },
        take: 500,
    });
    const unsaid = waiting.filter(({ mailedAt }) => mailedAt === null);
    const row = unsaid[0];
    const first = row === undefined ? undefined : toAsk(row);
    if (row === undefined || first === undefined) {
        return;
    }
    // Claimed before it is sent, so two asks at once are one mail.
    const claimed = await prisma.organisation.updateMany({
        where: { id: orgId, OR: [{ asksMailedAt: null }, { asksMailedAt: { lt: new Date(now.getTime() - MAIL_EVERY_MS) } }] },
        data: { asksMailedAt: now },
    });
    if (claimed.count === 0) {
        return;
    }
    const org = await prisma.organisation.findUnique({ where: { id: orgId }, select: { name: true, members: { select: { email: true, role: true, createdAt: true } } } });
    if (org === null) {
        return;
    }
    const what = first.need === undefined ? `change ${SECTION_WORDS[first.section]}` : first.title;
    const link = `${config.webOrigin}${homePath(undefined, page.account(`organisation`))}`;
    const mail = {
        subject: waiting.length === 1 ? `${first.by} asks ${org.name}: ${what}` : `${waiting.length} requests wait for ${org.name}`,
        link,
        html: linkEmail({
            heading: waiting.length === 1 ? `A request for ${escapeHtml(org.name)}` : `${waiting.length} requests for ${escapeHtml(org.name)}`,
            body: `${escapeHtml(first.by)} asks in ${escapeHtml(row.sandbox.name)}: ${escapeHtml(what)}.${first.why === undefined ? `` : ` “${escapeHtml(first.why)}”`}`,
            action: `Answer`,
            link,
        }),
    };
    for (const to of adminsOf(org.members)) {
        // one admin's bounced address must not keep the mail from the others
        await sendMail(config, logger, { to, ...mail }).catch((error: Error) => logger.warn({ err: error, orgId }, `org asks: an admin could not be mailed`));
    }
    // Said last: a mail lost with the process is sent again rather than never.
    await prisma.orgAsk.updateMany({ where: { id: { in: unsaid.map(({ id }) => id) } }, data: { mailedAt: now } });
};

/** Mails every organisation with something waiting that no mail has counted: what arrived just after one, or as this process ended. */
export const mailWaitingAsks = async (deps: MailDeps, now: Date): Promise<void> => {
    const rows = await deps.prisma.orgAsk.findMany({ where: { answeredAt: null, mailedAt: null }, select: { orgId: true }, take: 1_000 });
    for (const orgId of new Set(rows.map((row) => row.orgId))) {
        // sequential: a handful of organisations, each its own mail; one that fails is tried again on the next pass
        await mailAdmins(deps, orgId, now).catch((error: Error) => deps.logger.error({ err: error, orgId }, `org asks: the admins were not mailed`));
    }
};

// Boot wiring (main.ts). No lock between replicas: each mail is claimed on the organisation's row.
export const startOrgAskMail = (prisma: PrismaClient, config: Config, logger: Logger): void => {
    // allow(product-polling): the wait between two mails ends at a moment, not on an event, and a timer set for it when an ask arrives is lost with the replica that took the ask.
    setInterval(() => {
        void mailWaitingAsks({ prisma, config, logger }, new Date()).catch((error) => logger.error({ err: error }, `org asks: the mail sweep failed`));
    }, MAIL_SWEEP_MS);
};
