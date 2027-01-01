import type { MessageReport } from "@intentic/api-contract";
import { escapeHtml } from "@intentic/base/escape";
import type { PrismaClient } from "@intentic/prisma";
import { ORPCError } from "@orpc/server";
import type { Logger } from "pino";
import { problemHappened } from "../admin/operator-problems.js";
import type { Config } from "../config.js";
import { takeHourlyAllowance } from "../directory/hourly-allowance.js";
import { linkEmail, operatorEmails, sendMail } from "../mail.js";
import { prismaCodeAllowances } from "../sign-in.js";

/* A MESSAGE, AN AGENT'S OR A PERSON'S, REPORTED BY ITS READER (the Android app's message menu): mailed to the platform's operators
 * and kept nowhere here, neither in a table nor in a log, since it is a piece of somebody's own conversation. The mail
 * is therefore the whole of it, so a report nobody was mailed is refused, for the reader to send again. */

const REPORTS_PER_HOUR = 10;

export interface MessageReportDeps {
    readonly prisma: PrismaClient;
    readonly config: Config;
    readonly logger: Logger;
}

const reportEmail = (config: Config, reporter: string, report: MessageReport): string =>
    linkEmail({
        heading: `A message was reported`,
        body: `${escapeHtml(reporter)} reported a message as <b>${escapeHtml(report.reason)}</b>. This mail is the only copy.`,
        details: `<pre style="white-space: pre-wrap; word-break: break-word; background: #f5f5f5; border-radius: 0.5rem; padding: 0.8rem; font-size: 0.85rem;">${escapeHtml(report.text)}</pre>`,
        action: `Open intentic`,
        link: config.webOrigin,
    });

export const mailMessageReport = async (
    deps: MessageReportDeps,
    reporter: { readonly id: string; readonly email: string },
    report: MessageReport,
    now = new Date(),
): Promise<void> => {
    const { prisma, config, logger } = deps;
    const allowance = await takeHourlyAllowance(prismaCodeAllowances(prisma), `message-report:${reporter.id}`, REPORTS_PER_HOUR, now);
    if (!allowance.allowed) {
        throw new ORPCError(`TOO_MANY_REQUESTS`, { message: `an account reports at most ${REPORTS_PER_HOUR} messages an hour` });
    }
    const mail = {
        subject: `intentic: a message was reported (${report.reason})`,
        link: config.webOrigin,
        html: reportEmail(config, reporter.email, report),
    };
    const delivered = await Promise.all(
        operatorEmails(config).map(async (to) => {
            try {
                return (await sendMail(config, logger, { to, ...mail })) === `sent`;
            } catch (error) {
                // One bad address must not cost the other operators the report.
                logger.error({ err: error, to }, `message report mail failed`);
                return false;
            }
        }),
    );
    if (!delivered.includes(true)) {
        throw new ORPCError(`SERVICE_UNAVAILABLE`, { message: `the report could not be sent; try again later` });
    }
    // That there is one to read, and nothing of what it says.
    const pointer = { key: `message`, severity: `warning`, title: `A message was reported`, subject: `Message`, state: `reported`, detail: `The operators' mail holds the only copy of it.` } as const;
    await problemHappened(prisma, `report`, pointer, now.getTime(), true).catch((error: Error) => logger.error({ err: error }, `message report: not listed`));
};
