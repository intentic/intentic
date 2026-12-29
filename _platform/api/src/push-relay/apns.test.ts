import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import type { AddressInfo } from "node:net";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Config } from "../config.js";
import { createApnsForwarder } from "./apns.js";

// What Apple is sent, read by a server of this test's own speaking HTTP/2: how long it may keep trying, and which
// notification may break through a Focus.

const { privateKey } = generateKeyPairSync(`ec`, { namedCurve: `P-256` });

const apple = async () => {
    const heard: { headers: IncomingHttpHeaders; body: { aps: Record<string, unknown>; url?: string } }[] = [];
    const server = createServer();
    server.on(`stream`, (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
        const chunks: Buffer[] = [];
        stream.on(`data`, (chunk: Buffer) => chunks.push(chunk));
        stream.on(`end`, () => {
            heard.push({ headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
            stream.respond({ ":status": 200 });
            stream.end();
        });
    });
    server.listen(0, `127.0.0.1`);
    await once(server, `listening`);
    // SAFETY: the forwarder reads these fields alone, and a listening TCP server's address is an object.
    const { port } = server.address() as AddressInfo;
    const config = {
        apns: {
            keyP8: privateKey.export({ type: `pkcs8`, format: `pem` }).toString(),
            keyId: `key-1`,
            teamId: `team-1`,
            bundleId: `dev.intentic.app`,
            url: `http://127.0.0.1:${port}`,
        },
    } as unknown as Config;
    return { heard, forwarder: createApnsForwarder(config), close: () => server.close() };
};

const id = `2f1c8a52-6f0e-4b0e-9a57-0d6d5f3f8a11`;
const ring: PushNotification = {
    title: `Ada`,
    body: `Incoming call`,
    url: `/s/sbx-1/messages/ada?call=${id}`,
    tag: `call-${id}`,
    requireInteraction: true,
};

it(`has a call break through a Focus until it stops ringing, and nothing else`, async () => {
    const { heard, forwarder, close } = await apple();
    try {
        const until = Date.now() + 45_500;
        expect(await forwarder.send(`tok-1`, { ...ring, call: { id, video: false, until } })).toEqual({ verdict: `delivered` });
        expect(await forwarder.send(`tok-1`, { title: `Ada`, body: `Missed call`, tag: `call-${id}` })).toEqual({ verdict: `delivered` });
        expect(await forwarder.send(`tok-1`, { title: `Ada`, body: `Answered`, tag: `call-${id}`, silent: true })).toEqual({ verdict: `delivered` });
        const [calling, missed, answered] = heard;
        expect(calling?.headers).toMatchObject({
            "apns-collapse-id": `call-${id}`,
            "apns-expiration": String(Math.floor(until / 1000)),
            "apns-priority": `10`,
        });
        expect(calling?.body).toEqual({
            aps: {
                alert: { title: `Ada`, body: `Incoming call` },
                sound: `default`,
                "interruption-level": `time-sensitive`,
                "thread-id": `call-${id}`,
            },
            url: `/s/sbx-1/messages/ada?call=${id}`,
        });
        expect(missed?.body.aps).toEqual({ alert: { title: `Ada`, body: `Missed call` }, sound: `default`, "thread-id": `call-${id}` });
        // Ten minutes, as every other notification has.
        expect(Number(missed?.headers[`apns-expiration`]) * 1000).toBeGreaterThan(until + 500_000);
        expect(answered?.body.aps).not.toHaveProperty(`sound`);
    } finally {
        close();
    }
});

it(`shows a quiet one without a sound or lighting the screen`, async () => {
    const { heard, forwarder, close } = await apple();
    try {
        await forwarder.send(`tok-1`, { title: `2 chats finished`, body: `Fix the login`, tag: `finished`, quiet: true });
        expect(heard[0]?.body.aps).toEqual({ alert: { title: `2 chats finished`, body: `Fix the login` }, "interruption-level": `passive`, "thread-id": `finished` });
    } finally {
        close();
    }
});
