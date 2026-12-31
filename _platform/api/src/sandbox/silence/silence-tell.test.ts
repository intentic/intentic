import type { PushLoan } from "@intentic/api-contract";
import type { PrismaClient } from "@intentic/prisma";
import type { Logger } from "pino";
import type { Config } from "../../config.js";
import { encryptSecret } from "../../crypto.js";
import { HOUR_MS, MINUTE_MS } from "../../durations.js";
import type { Mail } from "../../mail.js";
import { memoryDb, memoryTable } from "../../memory-db.testing.js";
import type { ApnsOutcome } from "../../push-relay/apns.js";
import { type Message, type Senders, teller } from "./silence-tell.js";
import { returnWords, silenceMail, silenceWords, spanOf } from "./silence-words.js";
import { isPushService, sendWebPush } from "./web-push.js";

// SAFETY: what is read of it: the key secrets are sealed with, and where mails link.
const config = { secrets: { key: `k`.repeat(32) }, webOrigin: `https://app.example.com` } as never as Config;
const logger: Logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never;
const OWNER = { id: `ann`, email: `ann@example.com` };
const message: Message = {
    sandboxId: `a`,
    push: { title: `"a" cannot be reached`, body: `x`, url: `/s/a/settings`, tag: `silence-1` },
    mail: { subject: `s`, link: `l`, html: `h` },
};

interface Phone {
    id: string;
    userId: string;
    platform: string;
    app: string;
    token: string;
    secretHash: string;
    platformWords: boolean;
}
const phone = (id: string, over: Partial<Phone> = {}): Phone => ({ id, userId: `ann`, platform: `ios`, app: `editor`, token: `token-${id}`, secretHash: `h`, platformWords: false, ...over });
const loan = (endpoint: string, untilMs = Date.now() + HOUR_MS): PushLoan => ({ endpoint, p256dh: `p`, auth: `a`, authorization: `vapid t=x, k=y`, until: untilMs });

const world = (phones: Phone[], loans: Record<string, PushLoan[]>, verdict: ApnsOutcome = { verdict: `delivered` }) => {
    const rows = Object.entries(loans).map(([sandboxId, channels]) => ({ sandboxId, sealed: encryptSecret(config, JSON.stringify({ channels })) }));
    const { prisma } = memoryDb({ pushDevice: memoryTable(phones), sandboxPushLoan: memoryTable(rows, { relations: { sandbox: (row) => ({ ownerId: row.sandboxId.startsWith(`other`) ? `bob` : `ann` }) } }) });
    const sent: string[] = [];
    const mails: Mail[] = [];
    const senders: Senders = {
        ios: { enabled: true, send: async (token) => (sent.push(`ios ${token}`), verdict) },
        android: { enabled: true, send: async (token, _notification, row) => (sent.push(`android ${token} ${row.sandbox}`), verdict) },
        browser: async (one) => (sent.push(`browser ${one.endpoint}`), verdict),
        mail: async (mail) => (mails.push(mail), `sent`),
    };
    return { tell: teller(prisma as PrismaClient, config, logger, senders), sent, mails, phones };
};

describe(`telling an owner`, () => {
    it(`reaches each phone and each browser once, and mails nobody then`, async () => {
        const w = world(
            [
                phone(`1`),
                // The same Android phone, registered for two sandboxes.
                phone(`2`, { platform: `android`, token: `pixel`, platformWords: true }),
                phone(`3`, { platform: `android`, token: `pixel`, platformWords: true }),
                // One too old to ask the platform for words, and the Device app, which shows nothing.
                phone(`4`, { platform: `android`, token: `old` }),
                phone(`5`, { platform: `android`, app: `device`, token: `device`, platformWords: true }),
                phone(`6`, { userId: `bob`, token: `bobs` }),
            ],
            { a: [loan(`https://push/1`)], b: [loan(`https://push/1`), loan(`https://push/2`), loan(`https://push/3`, Date.now() - MINUTE_MS)], "other-c": [loan(`https://push/4`)] },
        );
        expect(await w.tell(OWNER, message)).toBe(`push`);
        expect(w.sent.toSorted()).toEqual([`android pixel a`, `browser https://push/1`, `browser https://push/2`, `ios token-1`]);
        expect(w.mails).toEqual([]);
    });

    it(`mails one who has neither, and one whose every push failed`, async () => {
        const none = world([phone(`4`, { platform: `android`, token: `old` })], {});
        expect(await none.tell(OWNER, message)).toBe(`mail`);
        expect(none.mails).toEqual([{ to: `ann@example.com`, subject: `s`, link: `l`, html: `h` }]);
        const dead = world([phone(`1`)], { a: [loan(`https://push/1`)] }, { verdict: `dead` });
        expect(await dead.tell(OWNER, message)).toBe(`mail`);
        // A phone the push service no longer knows is forgotten, as the relay forgets it.
        expect(dead.phones).toEqual([]);
    });
});

describe(`a push to a lent browser`, () => {
    it.each([
        [true, `https://fcm.googleapis.com/fcm/send/abc`],
        [true, `https://updates.push.services.mozilla.com/wpush/v2/abc`],
        [true, `https://web.push.apple.com/abc`],
        [true, `https://wns2-par02p.notify.windows.com/w/?token=abc`],
        // Anywhere else is an address somebody chose for the platform to ask.
        [false, `https://169.254.169.254/latest`],
        [false, `https://googleapis.com.evil.example/x`],
        [false, `https://evilpush.apple.com.example/x`],
        [false, `https://fcm.googleapis.com:8443/x`],
        [false, `http://fcm.googleapis.com/x`],
        [false, `not a url`],
    ])(`%s: %s`, async (taken, endpoint) => {
        expect(isPushService(endpoint)).toBe(taken);
        if (!taken) {
            const fetcher = jest.fn();
            expect(await sendWebPush(loan(endpoint), message.push, fetcher as never)).toMatchObject({ verdict: `transient` });
            expect(fetcher).not.toHaveBeenCalled();
        }
    });

    it(`is encrypted to the browser and carries what its sandbox signed`, async () => {
        const browser = await crypto.subtle.generateKey({ name: `ECDH`, namedCurve: `P-256` }, true, [`deriveBits`]);
        const p256dh = Buffer.from(await crypto.subtle.exportKey(`raw`, browser.publicKey)).toString(`base64url`);
        const lent = { ...loan(`https://fcm.googleapis.com/fcm/send/abc`), p256dh, auth: Buffer.alloc(16, 7).toString(`base64url`) };
        const asked: RequestInit[] = [];
        const answering = (status: number) => (async (_url: string, init: RequestInit) => (asked.push(init), new Response(null, { status }))) as never as typeof fetch;
        expect(await sendWebPush(lent, message.push, answering(201))).toEqual({ verdict: `delivered` });
        expect(asked[0]?.headers).toMatchObject({ authorization: `vapid t=x, k=y`, "content-encoding": `aes128gcm` });
        expect(Buffer.from(asked[0]?.body as Uint8Array).includes(`cannot be reached`)).toBe(false);
        expect(await sendWebPush(lent, message.push, answering(410))).toEqual({ verdict: `dead` });
        expect(await sendWebPush(lent, message.push, answering(500))).toMatchObject({ verdict: `transient` });
    });
});

describe(`the words`, () => {
    it.each([
        [20_000, `1 minute`],
        [59 * MINUTE_MS, `59 minutes`],
        [HOUR_MS, `1 hour`],
        [61 * MINUTE_MS, `1 hour 1 minute`],
        [26 * HOUR_MS, `1 day 2 hours`],
        [48 * HOUR_MS, `2 days`],
    ])(`%i ms is %s`, (ms, words) => {
        expect(spanOf(ms)).toBe(words);
    });

    const one = { tellId: `t`, sandboxes: [{ id: `a b`, name: `<Shop>` }], host: `desk`, computer: `gone`, forMs: 11 * MINUTE_MS } as const;
    it(`say an update that never came back, and where it runs`, () => {
        expect(silenceWords({ ...one, computer: `answers`, was: `update` }).body).toBe(`It was updating 11 minutes ago and has not come back. Its computer, desk, is on and answers, but the sandbox does not.`);
        expect(silenceWords({ ...one, computer: `ours`, host: undefined }).body).toContain(`our servers`);
        expect(silenceWords(one).path).toBe(`/s/a%20b/settings`);
        expect(returnWords({ tellId: `t`, sandboxes: one.sandboxes, awayMs: HOUR_MS })).toMatchObject({ title: `"<Shop>" is back`, body: `It was away for 1 hour.` });
    });

    it(`are escaped in a mail, which offers the second computer`, () => {
        const mail = silenceMail(config, { ...one, second: `spare` });
        expect(mail.subject).toBe(`<Shop> cannot be reached`);
        expect(mail.link).toBe(`https://app.example.com/s/a%20b/settings`);
        expect(mail.html).toContain(`&lt;Shop&gt;`);
        expect(mail.html).not.toContain(`<Shop>`);
        expect(mail.html).toContain(`Let spare take over`);
    });
});
