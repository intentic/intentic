import { type PushLoan, PushLoansBodySchema } from "@intentic/api-contract";
import { parseJsonOr } from "@intentic/base/json";
import type { PrismaClient } from "@intentic/prisma";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { decryptSecret } from "../../crypto.js";
import { type Mail, sendMail } from "../../mail.js";
import { type ApnsOutcome, createApnsForwarder } from "../../push-relay/apns.js";
import { createFcmForwarder, type PushForwarder } from "../../push-relay/fcm.js";
import { sendWebPush } from "./web-push.js";

/* TELLING AN OWNER, on what they already have: their phones, whose apps registered here, and the browsers their sandboxes
 * lent (web-push.ts). A mail goes only when none of those took it, so nobody hears of it twice. */

export type ToldOn = `push` | `mail` | `nothing`;

export interface Owner {
    readonly id: string;
    readonly email: string;
}

export interface Message {
    // The sandbox the message is about, or the first of them: an Android app names it when it asks for the words.
    readonly sandboxId: string;
    readonly push: PushNotification;
    readonly mail: Omit<Mail, `to`>;
}

export type Tell = (owner: Owner, message: Message) => Promise<ToldOn>;

// What a send goes through; a test hands in its own.
export interface Senders {
    readonly ios: PushForwarder;
    readonly android: PushForwarder;
    readonly browser: (loan: PushLoan, notification: PushNotification) => Promise<ApnsOutcome>;
    readonly mail: (mail: Mail) => Promise<unknown>;
}

export const realSenders = (config: Config, logger: Logger): Senders => ({
    ios: createApnsForwarder(config),
    android: createFcmForwarder(config),
    browser: (loan, notification) => sendWebPush(loan, notification),
    mail: (mail) => sendMail(config, logger, mail),
});

// The browsers a loan row holds that can still be reached. One that cannot be decrypted (a rotated key) holds none.
const loansOf = (config: Config, sealed: string, nowMs: number): PushLoan[] => {
    let text: string;
    try {
        text = decryptSecret(config, sealed);
    } catch {
        return [];
    }
    const parsed = PushLoansBodySchema.safeParse(parseJsonOr(text, undefined));
    return parsed.success ? parsed.data.channels.filter((loan) => loan.until > nowMs) : [];
};

const byKey = <T>(items: readonly T[], key: (item: T) => string): T[] => [...new Map(items.map((item) => [key(item), item])).values()];

export const teller = (prisma: PrismaClient, config: Config, logger: Logger, senders: Senders): Tell => {
    const toPhones = async (owner: Owner, message: Message): Promise<number> => {
        const rows = await prisma.pushDevice.findMany({
            // Not the Device app, which only wakes, nor an editor app too old to ask the platform for the words.
            where: { userId: owner.id, OR: [{ platform: { not: `android` } }, { app: `editor`, platformWords: true }] },
            select: { id: true, platform: true, token: true, secretHash: true },
        });
        // A phone holds one row per sandbox it registered for.
        const phones = byKey(rows, (row) => row.token);
        const outcomes = await Promise.all(
            phones.map(async (phone): Promise<boolean> => {
                const forwarder = phone.platform === `android` ? senders.android : senders.ios;
                if (!forwarder.enabled) {
                    return false;
                }
                const outcome = await forwarder.send(phone.token, message.push, { app: `editor`, sandbox: message.sandboxId });
                if (outcome.verdict === `dead`) {
                    await prisma.pushDevice.deleteMany({ where: { userId: owner.id, token: phone.token, secretHash: phone.secretHash } });
                } else if (outcome.verdict === `transient`) {
                    logger.warn({ deviceId: phone.id, reason: outcome.reason }, `silence: the push service did not take the message`);
                }
                return outcome.verdict === `delivered`;
            }),
        );
        return outcomes.filter(Boolean).length;
    };

    // Every browser any of the owner's sandboxes lent: a browser registers with one of them, and it may not be this one.
    const toBrowsers = async (owner: Owner, message: Message): Promise<number> => {
        const held = await prisma.sandboxPushLoan.findMany({ where: { sandbox: { ownerId: owner.id } }, select: { sandboxId: true, sealed: true } });
        const loans = byKey(
            held.flatMap((row) => loansOf(config, row.sealed, Date.now())),
            (loan) => loan.endpoint,
        );
        const outcomes = await Promise.all(loans.map((loan) => senders.browser(loan, message.push)));
        for (const outcome of outcomes) {
            if (outcome.verdict === `transient`) {
                logger.warn({ ownerId: owner.id, reason: outcome.reason }, `silence: a browser's push service did not take the message`);
            }
        }
        return outcomes.filter((outcome) => outcome.verdict === `delivered`).length;
    };

    return async (owner, message) => {
        const taken = await Promise.all([toPhones(owner, message), toBrowsers(owner, message)]);
        if (taken[0] + taken[1] > 0) {
            return `push`;
        }
        const delivery = await senders.mail({ to: owner.email, ...message.mail });
        return delivery === `sent` ? `mail` : `nothing`;
    };
};
