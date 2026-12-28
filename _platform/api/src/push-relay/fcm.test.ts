import { createVerify, generateKeyPairSync } from "node:crypto";
import type { Config } from "../config.js";
import { createFcmForwarder } from "./fcm.js";

// Reaching a phone through Firebase: one access token for many sends, a data-only message that never carries the
// notification's words (a wake for the Device app, a notify for the editor app), and the same verdict split APNs gives
// the daemon (dead only when the token will never work again).

const { privateKey, publicKey } = generateKeyPairSync(`rsa`, { modulusLength: 2048 });
const account = {
    project_id: `intentic-device`,
    client_email: `relay@intentic-device.iam.gserviceaccount.com`,
    private_key: privateKey.export({ type: `pkcs8`, format: `pem` }).toString(),
    private_key_id: `key-1`,
};
const config = (serviceAccount = JSON.stringify(account)) => ({ fcm: { serviceAccount, url: `https://fcm.test` } }) as unknown as Config;
const notification = { title: `wake`, body: `this never leaves the platform`, tag: `intentic-phone-wake`, silent: true };
const device = { app: `device` } as const;
const editor = { app: `editor`, sandbox: `sbx-1` } as const;

// Google's two endpoints: the token exchange and the send, each answered as the test says.
const google = (
    send: { status: number; body?: unknown },
    exchange: () => Response | Promise<Response> = () => Response.json({ access_token: `ya29.token`, expires_in: 3600 }),
) => {
    const calls: { url: string; body: string; authorization?: string }[] = [];
    const fetcher = jest.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        calls.push({
            url: String(url),
            body: String(init?.body ?? ``),
            ...(headers.get(`authorization`) === null ? {} : { authorization: headers.get(`authorization`) ?? `` }),
        });
        if (String(url).includes(`oauth2`)) {
            return exchange();
        }
        return Response.json(send.body ?? {}, { status: send.status });
    });
    return { calls, fetcher: fetcher as unknown as typeof fetch };
};

it(`trades an assertion Google can verify with the service account's public key for its access token`, async () => {
    const { calls, fetcher } = google({ status: 200 });
    await createFcmForwarder(config(), fetcher).send(`fcm-1`, notification, device);
    const form = new URLSearchParams(calls.find((entry) => entry.url.includes(`oauth2`))?.body);
    const [header, claims, signature] = (form.get(`assertion`) ?? ``).split(`.`);
    const verified = createVerify(`RSA-SHA256`)
        .update(`${header}.${claims}`)
        .verify(publicKey, Buffer.from(signature ?? ``, `base64url`));
    expect(verified).toBe(true);
    expect(JSON.parse(Buffer.from(claims ?? ``, `base64url`).toString())).toMatchObject({
        iss: account.client_email,
        scope: `https://www.googleapis.com/auth/firebase.messaging`,
        aud: `https://oauth2.googleapis.com/token`,
    });
});

it(`sends a data-only, high-priority wake that carries none of the notification's words`, async () => {
    const { calls, fetcher } = google({ status: 200 });
    const fcm = createFcmForwarder(config(), fetcher);
    expect(await fcm.send(`fcm-1`, notification, device)).toEqual({ verdict: `delivered` });
    const sent = calls.find((entry) => entry.url.includes(`messages:send`));
    expect(sent?.url).toBe(`https://fcm.test/v1/projects/intentic-device/messages:send`);
    expect(sent?.authorization).toBe(`Bearer ya29.token`);
    expect(JSON.parse(sent?.body ?? `{}`)).toEqual({
        message: {
            token: `fcm-1`,
            data: { kind: `wake`, tag: `intentic-phone-wake` },
            android: { priority: `HIGH`, ttl: `60s`, collapse_key: `intentic-phone-wake` },
        },
    });
    expect(sent?.body).not.toContain(`never leaves`);
});

// The editor app fetches the words from the daemon itself; FCM carries only where to look and how to show it.
it(`tells the editor app what to fetch, never what the notification says`, async () => {
    const { calls, fetcher } = google({ status: 200 });
    const ask = {
        title: `Fix the login redirect: a question for you`,
        body: `Which branch should it land on?`,
        url: `/?conversation=c1`,
        tag: `awaiting-r1`,
        requireInteraction: true,
    };
    expect(await createFcmForwarder(config(), fetcher).send(`fcm-e`, ask, editor)).toEqual({ verdict: `delivered` });
    const sent = calls.find((entry) => entry.url.includes(`messages:send`));
    expect(JSON.parse(sent?.body ?? `{}`)).toEqual({
        message: {
            token: `fcm-e`,
            data: { kind: `notify`, tag: `awaiting-r1`, url: `/?conversation=c1`, sandbox: `sbx-1`, requireInteraction: `true` },
            android: { priority: `HIGH`, ttl: `21600s`, collapse_key: `awaiting-r1` },
        },
    });
    expect(sent?.body).not.toContain(`login redirect`);
    expect(sent?.body).not.toContain(`Which branch`);
});

// A withdrawn ask's replacement shows nothing new, and a high-priority message that draws no notification gets an app
// demoted by Android; one registered for no sandbox and a notification with no tag still collapse under one key.
it(`sends a silent replacement at normal priority, and leaves out what the row and notification do not have`, async () => {
    const { calls, fetcher } = google({ status: 200 });
    const fcm = createFcmForwarder(config(), fetcher);
    await fcm.send(`fcm-e`, { title: `No longer waiting`, body: `settled`, tag: `awaiting-r1`, silent: true }, editor);
    await fcm.send(`fcm-e`, { title: `intentic`, body: `untagged` }, { app: `editor`, sandbox: `` });
    const [withdrawal, untagged] = calls.filter((entry) => entry.url.includes(`messages:send`)).map((entry) => JSON.parse(entry.body).message);
    expect(withdrawal).toMatchObject({
        data: { kind: `notify`, tag: `awaiting-r1`, sandbox: `sbx-1`, silent: `true` },
        android: { priority: `NORMAL`, collapse_key: `awaiting-r1` },
    });
    expect(untagged).toEqual({
        token: `fcm-e`,
        data: { kind: `notify`, tag: `intentic` },
        android: { priority: `HIGH`, ttl: `21600s`, collapse_key: `intentic` },
    });
});

// Somebody is calling (2026-12-27): the phone rings from the message alone, before it has fetched who it is, and FCM never
// hands it over once it has stopped ringing. What takes it away again is as urgent, though it draws nothing.
it(`rings an editor app for as long as the call rings, and hushes it as fast, never saying who calls`, async () => {
    jest.setSystemTime(1_800_000_000_000);
    try {
        const { calls, fetcher } = google({ status: 200 });
        const fcm = createFcmForwarder(config(), fetcher);
        const id = `2f1c8a52-6f0e-4b0e-9a57-0d6d5f3f8a11`;
        const tag = `call-${id}`;
        const url = `/s/sbx-1/messages/ada?call=${id}`;
        const ring = { title: `Ada Lovelace`, body: `Incoming video call`, url, tag, requireInteraction: true };
        const until = 1_800_000_044_900;
        await fcm.send(`fcm-e`, { ...ring, call: { id, video: true, until } }, editor);
        await fcm.send(`fcm-e`, { ...ring, call: { id, video: false, until: 1_799_999_999_000 } }, editor);
        await fcm.send(`fcm-e`, { title: `Ada Lovelace`, body: `Answered`, url, tag, silent: true }, editor);
        await fcm.send(`fcm-e`, { title: `Ada Lovelace`, body: `Missed call`, url, tag }, editor);
        const [video, late, hush, missed] = calls.filter((entry) => entry.url.includes(`messages:send`)).map((entry) => JSON.parse(entry.body).message);
        expect(video).toEqual({
            token: `fcm-e`,
            data: { kind: `notify`, tag, url, sandbox: `sbx-1`, requireInteraction: `true`, call: id, callVideo: `true`, callUntil: String(until) },
            android: { priority: `HIGH`, ttl: `44s`, collapse_key: tag },
        });
        expect(late).toMatchObject({ android: { priority: `HIGH`, ttl: `0s` } });
        expect(late.data).not.toHaveProperty(`callVideo`);
        expect(hush).toEqual({
            token: `fcm-e`,
            data: { kind: `notify`, tag, url, sandbox: `sbx-1`, silent: `true` },
            android: { priority: `HIGH`, ttl: `60s`, collapse_key: tag },
        });
        expect(missed).toMatchObject({ data: { kind: `notify`, tag }, android: { priority: `HIGH`, ttl: `21600s` } });
        expect(calls.map((entry) => entry.body).join(``)).not.toContain(`Lovelace`);
    } finally {
        jest.setSystemTime();
    }
});

it(`mints one access token for many sends, asked for together or later`, async () => {
    const exchange = Promise.withResolvers<void>();
    const { calls, fetcher } = google({ status: 200 }, async () => {
        await exchange.promise;
        return Response.json({ access_token: `ya29.shared`, expires_in: 3600 });
    });
    const fcm = createFcmForwarder(config(), fetcher);
    const sends = Promise.all(Array.from({ length: 10 }, (_, index) => fcm.send(`fcm-${index}`, notification, device)));
    const exchanges = calls.filter((entry) => entry.url.includes(`oauth2`)).length;
    exchange.resolve();
    expect(await sends).toEqual(Array.from({ length: 10 }, () => ({ verdict: `delivered` })));
    expect(exchanges).toBe(1);
    await fcm.send(`fcm-later`, notification, editor);
    expect(calls.filter((entry) => entry.url.includes(`oauth2`))).toHaveLength(1);
});

it(`retries the token exchange on the send after a refused one`, async () => {
    const answers = [new Response(null, { status: 503 }), Response.json({ access_token: `***`, expires_in: 3600 })];
    const { fetcher } = google({ status: 200 }, () => answers.shift() ?? new Response(null, { status: 500 }));
    const fcm = createFcmForwarder(config(), fetcher);
    expect(await fcm.send(`fcm-1`, notification, device)).toEqual({ verdict: `transient`, reason: `Google refused the service account (503)` });
    expect(await fcm.send(`fcm-1`, notification, device)).toEqual({ verdict: `delivered` });
});

// Only Firebase's own word on the token deletes a device: INVALID_ARGUMENT also names a payload it did not take, and a
// bare 404 may come from a proxy or the project lookup.
const fcmError = (errorCode: string) => [{ "@type": `type.googleapis.com/google.firebase.fcm.v1.FcmError`, errorCode }];
it.each([
    [`an uninstalled app's token`, 404, { status: `NOT_FOUND`, details: fcmError(`UNREGISTERED`) }, { verdict: `dead` }],
    [`what is no token`, 400, { status: `INVALID_ARGUMENT`, details: fcmError(`INVALID_ARGUMENT`) }, { verdict: `dead` }],
    [
        `a payload it did not take`,
        400,
        { status: `INVALID_ARGUMENT`, details: [{ "@type": `type.googleapis.com/google.rpc.BadRequest`, fieldViolations: [{ field: `message.data` }] }] },
        { verdict: `transient`, reason: `FCM answered 400 INVALID_ARGUMENT` },
    ],
    [`a bare 404`, 404, { status: `NOT_FOUND` }, { verdict: `transient`, reason: `FCM answered 404 NOT_FOUND` }],
    [`its own trouble`, 503, { status: `UNAVAILABLE`, details: [{ errorCode: `UNAVAILABLE` }] }, { verdict: `transient`, reason: `FCM answered 503 UNAVAILABLE` }],
])(`reads %s for what it is`, async (_what, status, error, outcome) => {
    const { fetcher } = google({ status, body: { error } });
    expect(await createFcmForwarder(config(), fetcher).send(`fcm-1`, notification, editor)).toEqual(outcome as Awaited<ReturnType<ReturnType<typeof createFcmForwarder>[`send`]>>);
});

it(`is switched off without a usable service account`, async () => {
    expect(createFcmForwarder(config(``)).enabled).toBe(false);
    expect(createFcmForwarder(config(`{"not":"an account"}`)).enabled).toBe(false);
});

it(`lets a quiet one wait for the phone, and tells the app to show it without a sound`, async () => {
    const { calls, fetcher } = google({ status: 200 });
    await createFcmForwarder(config(), fetcher).send(`fcm-e`, { title: `2 chats finished`, body: `never this`, tag: `finished`, quiet: true }, editor);
    const [summary] = calls.filter((entry) => entry.url.includes(`messages:send`)).map((entry) => JSON.parse(entry.body).message);
    expect(summary).toEqual({
        token: `fcm-e`,
        data: { kind: `notify`, tag: `finished`, sandbox: `sbx-1`, quiet: `true` },
        android: { priority: `NORMAL`, ttl: `21600s`, collapse_key: `finished` },
    });
});
