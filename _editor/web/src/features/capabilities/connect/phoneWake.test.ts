import type { PhoneSummary, PhoneWakeRegistration } from "@intentic/sandbox-contract/schemas/phone";
import { effectScope, nextTick, ref } from "vue";
import { SandboxHttpError } from "../../../client/sandbox/sandboxHttpError";
import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";

// The default hand-over is the sandbox's own procedure.
const wakePhone = jest.fn<SandboxRpc[`peers`][`wakePhone`]>();
// allow(editor-module-mock): the wake goes out through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ peers: { wakePhone } }) }));

const { followPhoneWake, registerPhoneWake, wakeOutcome } = await import(`./phoneWake`);

// Making a phone wakeable from the editor: only a phone whose token nobody registered is registered, the relay's grant
// reaches the sandbox as a relay channel, and a platform without an Android relay reads as unavailable, not broken.

const phone = (wake: PhoneSummary[`wake`], fcm?: string): Pick<PhoneSummary, `id` | `wake` | `facts`> => ({
    id: `pixel`,
    wake,
    facts: {
        device: `Google Pixel 8`,
        android: `16`,
        sdk: 36,
        build: `direct`,
        paused: false,
        access: { accessibility: false, notifications: false, screenCapture: `consent` },
        folders: [],
        apps: [],
        ...(fcm === undefined ? {} : { wake: { fcm } }),
    },
});

const grant = { deviceId: `dev-1`, secret: `s3cret`, url: `https://api.intentic.dev/rpc/push/send` };

test(`registers the phone's current token and hands the sandbox the relay channel`, async () => {
    const register = jest.fn(async () => grant);
    const hand = jest.fn(async (_id: string, _registration: PhoneWakeRegistration) => {});
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register, hand })).toBe(`ready`);
    expect(register).toHaveBeenCalledWith(`fcm-1`);
    expect(hand).toHaveBeenCalledWith(`pixel`, {
        token: `fcm-1`,
        channel: { kind: `relay`, url: grant.url, deviceId: grant.deviceId, secret: grant.secret },
    });
});

test(`hands the sandbox the channel for that phone, the relay's grant in it`, async () => {
    wakePhone.mockResolvedValue({ ok: true });
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register: async () => grant })).toBe(`ready`);
    expect(wakePhone).toHaveBeenLastCalledWith({
        id: `pixel`,
        token: `fcm-1`,
        channel: { kind: `relay`, url: grant.url, deviceId: grant.deviceId, secret: grant.secret },
    });

    // A sandbox that did not answer as its route does (the client's parse) did not take it.
    wakePhone.mockRejectedValue(new Error(`not the route's answer`));
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register: async () => grant })).toBe(`failed`);
});

test(`does nothing for a phone already wakeable, or one with no token to register`, async () => {
    const register = jest.fn(async () => grant);
    expect(await registerPhoneWake(phone(`ready`, `fcm-1`), { register })).toBeUndefined();
    expect(await registerPhoneWake(phone(`none`), { register })).toBeUndefined();
    expect(register).not.toHaveBeenCalled();
});

test(`a platform with no Android relay is unavailable; any other failure is a failure`, async () => {
    const missing = jest.fn(async () => {
        throw Object.assign(new Error(`this platform has no push relay`), { code: `NOT_FOUND` });
    });
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register: missing })).toBe(`unavailable`);
    const down = jest.fn(async () => {
        throw new Error(`network`);
    });
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register: down })).toBe(`failed`);
    const refused = jest.fn(async () => {
        throw new SandboxHttpError(403, `refused`);
    });
    expect(await registerPhoneWake(phone(`register`, `fcm-1`), { register: async () => grant, hand: refused })).toBe(`failed`);
});

test(`the session registers an existing token and a rotation with neither the page nor a dialog open`, async () => {
    const peers = ref([phone(`register`, `first`)]);
    const refresh = jest.fn(async () => undefined);
    const register = jest.fn(async () => `ready` as const);
    const session = effectScope();
    session.run(() => followPhoneWake({ peers, refresh }, register));
    for (const token of [`first`, `next`, `next`]) {
        peers.value = [phone(`register`, token)];
        await nextTick();
        await Promise.resolve();
    }
    expect(register).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(wakeOutcome(phone(`register`, `next`))).toBe(`ready`);
    session.stop();
    peers.value = [phone(`register`, `later`)];
    await nextTick();
    expect(register).toHaveBeenCalledTimes(2);
});
