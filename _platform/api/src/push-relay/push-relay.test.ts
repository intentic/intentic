import type { PushDevice } from "@intentic/prisma";
import { call } from "@orpc/server";
import type { OrpcContext } from "../context.js";
import { memoryDb, memoryTable } from "../memory-db.testing.js";
import { testConfig } from "../testing.js";
import type { ApnsOutcome } from "./apns.js";
import type { PushForwarder } from "./fcm.js";
import { pushRelayRoutes } from "./push-relay.routes.js";

/* The plaintext secret exists once (the register response); a refusal that ends a channel says so in the daemon's own
 * marker, and a misconfigured relay reads as down, never as prune every iPhone. */

const notification = { title: `Turn finished`, body: `done`, tag: `conv-1` };

// `apns` and `fcm` answer every send with the outcome given; `off` is a platform with no credential for it.
const world = (apns: ApnsOutcome | `off` = { verdict: `delivered` }, fcm: ApnsOutcome | `off` = { verdict: `delivered` }) => {
    const devices: PushDevice[] = [];
    let made = 0;
    const defaults = () => {
        made += 1;
        return { id: `d${made}` };
    };
    const { prisma } = memoryDb({ pushDevice: memoryTable(devices, { uniques: [[`userId`, `token`, `sandbox`]], defaults }) });
    const forwarder = (outcome: ApnsOutcome | `off`) => ({
        enabled: outcome !== `off`,
        send: jest.fn<PushForwarder[`send`]>(async () => (outcome === `off` ? { verdict: `transient`, reason: `off` } : outcome)),
    });
    const forwarders = { ios: forwarder(apns), android: forwarder(fcm) };
    const routes = pushRelayRoutes({ ios: () => forwarders.ios, android: () => forwarders.android });
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const as = (userId: string | null) => ({
        // SAFETY: the relay's routes read only these parts of the context.
        context: { prisma, config: testConfig({ api: { url: `https://platform.example` } }), user: userId === null ? null : { id: userId }, logger } as unknown as OrpcContext,
    });
    const register = (input: { platform: `ios` | `android`; token: string; app?: `device` | `editor`; sandbox?: string }) => call(routes.register, input, as(`u1`));
    // Sessionless: a daemon holds nothing but its grant.
    const send = (grant: { deviceId: string; secret: string }, said: object = notification) =>
        call(routes.send, { deviceId: grant.deviceId, secret: grant.secret, notification: { ...notification, ...said } }, as(null));
    return { devices, forwarders, routes, logger, as, register, send };
};

describe(`registering`, () => {
    it(`hands the daemon a secret the platform keeps only the hash of, and where to present it`, async () => {
        const { devices, register } = world();
        const grant = await register({ platform: `ios`, token: `tok-1` });
        // Absolute and points at this platform: a self-hosted deployment's grants point home.
        expect(grant).toMatchObject({ deviceId: `d1`, url: `https://platform.example/rpc/push/send` });
        expect(devices).toMatchObject([{ userId: `u1`, platform: `ios`, app: `editor`, sandbox: ``, token: `tok-1`, secretHash: expect.stringMatching(/^[0-9a-f]{64}$/u) }]);
        expect(JSON.stringify(devices)).not.toContain(grant.secret);
    });

    // One FCM token, one row per sandbox: the app knows which daemon to ask from the row.
    it(`again rotates that sandbox's secret and no other channel's`, async () => {
        const { devices, register, send } = world();
        const editor = { platform: `android`, app: `editor`, token: `fcm-e` } as const;
        const one = await register({ ...editor, sandbox: `sbx-1` });
        const two = await register({ ...editor, sandbox: `sbx-2` });
        const again = await register({ ...editor, sandbox: `sbx-1` });
        expect(devices).toHaveLength(2);
        expect(again.deviceId).toBe(one.deviceId);
        await expect(send(one)).rejects.toMatchObject({ code: `FORBIDDEN`, data: { channel: `gone` } });
        await expect(send(two)).resolves.toEqual({ delivered: true });
        await expect(send(again)).resolves.toEqual({ delivered: true });
    });

    it(`needs a session, and a platform holding that push service's credential`, async () => {
        const { devices, routes, as, register } = world({ verdict: `delivered` }, `off`);
        await expect(call(routes.register, { platform: `ios`, token: `t` }, as(null))).rejects.toMatchObject({ code: `UNAUTHORIZED` });
        await expect(register({ platform: `android`, token: `t` })).rejects.toMatchObject({ code: `NOT_FOUND` });
        expect(devices).toEqual([]);
    });

    it(`is undone only by the account that did it`, async () => {
        const { devices, routes, as, register } = world();
        const { deviceId } = await register({ platform: `ios`, token: `tok-1` });
        await call(routes.unregister, { deviceId }, as(`u2`));
        expect(devices).toHaveLength(1);
        await call(routes.unregister, { deviceId }, as(`u1`));
        expect(devices).toEqual([]);
    });
});

describe(`sending`, () => {
    it(`goes through the service the device registered with, telling it the row's app and sandbox`, async () => {
        const { forwarders, register, send } = world();
        // A withdrawn ask's replacement arrives silent, or every iPhone buzzes for news that needs nothing of its owner.
        await send(await register({ platform: `ios`, token: `tok-1` }), { silent: true });
        expect(forwarders.ios.send.mock.calls).toEqual([[`tok-1`, { ...notification, silent: true }, { app: `editor`, sandbox: `` }]]);

        // Naming no app is the Device app, which is how it and the editor's phone-wake flow have always registered.
        await send(await register({ platform: `android`, token: `fcm-1` }));
        await send(await register({ platform: `android`, app: `editor`, token: `fcm-1`, sandbox: `sbx-1` }));
        expect(forwarders.android.send.mock.calls.map(([, , row]) => row)).toEqual([
            { app: `device`, sandbox: `` },
            { app: `editor`, sandbox: `sbx-1` },
        ]);
        expect(forwarders.ios.send).toHaveBeenCalledTimes(1);
    });

    // Dropped by the schema, a call would reach the phone as a notification that does not ring.
    it(`hands on that somebody is calling, and until when`, async () => {
        const { forwarders, register, send } = world();
        const ringing = { id: `2f1c8a52-6f0e-4b0e-9a57-0d6d5f3f8a11`, video: true, until: 1_800_000_045_000 };
        await send(await register({ platform: `ios`, token: `tok-1` }), { call: ringing });
        expect(forwarders.ios.send.mock.calls[0]?.[1]).toEqual({ ...notification, call: ringing });
    });

    // The daemon forgets a channel only on the relay's own marker (sandbox-contract RELAY_CHANNEL_GONE), never on a
    // status a proxy in front of a platform that is down could answer too.
    it(`marks an unknown device gone`, async () => {
        const { send } = world();
        await expect(send({ deviceId: `dx`, secret: `s` })).rejects.toMatchObject({ code: `NOT_FOUND`, status: 404, data: { channel: `gone` } });
    });

    it(`deletes the row and marks the channel gone when the device is`, async () => {
        const { devices, register, send } = world({ verdict: `dead` });
        await expect(send(await register({ platform: `ios`, token: `tok-1` }))).rejects.toMatchObject({ status: 410, data: { channel: `gone` } });
        expect(devices).toEqual([]);
    });

    // Missing credentials and a refused send are this platform's state, which ends: the device row is still good.
    it(`keeps the device, unmarked, when the trouble is the platform's or the push service's`, async () => {
        const { devices, logger, register, send, forwarders } = world({ verdict: `transient`, reason: `APNs answered 403 InvalidProviderToken` });
        const grant = await register({ platform: `ios`, token: `tok-1` });
        await expect(send(grant)).rejects.toMatchObject({ status: 502, data: undefined });
        // The platform says why, since the daemon only ever hears "refused".
        expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: `APNs answered 403 InvalidProviderToken` }), expect.any(String));
        forwarders.ios.enabled = false;
        await expect(send(grant)).rejects.toMatchObject({ status: 404, data: undefined });
        expect(devices).toHaveLength(1);
    });

    it(`preserves a registration renewed while an old send waits on the provider`, async () => {
        const { devices, forwarders, register, send } = world();
        const old = await register({ platform: `ios`, token: `tok-1` });
        forwarders.ios.send.mockImplementationOnce(async () => {
            await register({ platform: `ios`, token: `tok-1` });
            return { verdict: `dead` };
        });
        await expect(send(old)).rejects.toMatchObject({ status: 410 });
        expect(devices).toHaveLength(1);
    });
});
