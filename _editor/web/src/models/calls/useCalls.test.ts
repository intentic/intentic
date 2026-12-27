import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import type { S2sContact } from "@intentic/sandbox-contract/schemas/s2s";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { FakePeer, fakePeers, fakeSandbox, FakeStream, FakeTrack } from "./calls.testing";
import type { CallsApi } from "./callsApi";

// The window's one call: when it begins and ends, what is told where it does not, and that hiding one's address is never
// quietly given up.

let sandbox: ReturnType<typeof fakeSandbox>;
let relay = false;
const started = jest.fn();
const at = (person: string): CallsApi => {
    const api = sandbox.api(person);
    return {
        ...api,
        ice: async () => ({ iceServers: [], relay }),
        start: async (input) => {
            started(input);
            return api.start(input);
        },
    };
};
jest.doMock(`./callsApi`, () => ({ callsApiAt: () => at(`ada`) }));
jest.doMock(`./ringtone`, () => ({ ringOut: () => () => undefined, ringIn: () => () => undefined, soundOver: () => undefined }));
const { startCall, joinCall, toggleVoice, mayCall, useCalls } = await import(`./useCalls`);
const { nativeHungUp } = await import(`../../app/environments/nativeCall`);
const { inCall } = await import(`./inCall`);
const { hideAddress } = await import(`./camChoice`);
const { inSetup } = await import(`../../testing/inSetup`);

const refused = Object.assign(new Error(`no`), { name: `NotAllowedError` });
const nothing = async (): Promise<never> => {
    throw refused;
};
let mic: () => Promise<MediaStream>;
let page: ReturnType<typeof inSetup<ReturnType<typeof useCalls>>>;
let box = 0;

beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    FakePeer.made.length = 0;
    started.mockClear();
    sandbox = fakeSandbox();
    relay = false;
    // The way to the others is kept by sandbox, so each case has one of its own.
    box += 1;
    activeSandboxId.value = `box-${box}`;
    mic = async () => new FakeStream([new FakeTrack(`audio`)]) as unknown as MediaStream;
    stubGlobal(`MediaStream`, FakeStream);
    stubGlobal(`RTCPeerConnection`, function RTCPeerConnection(config: RTCConfiguration) {
        return fakePeers(config);
    });
    Object.defineProperty(navigator, `mediaDevices`, { configurable: true, value: { getUserMedia: () => mic() } });
    page = inSetup(() => useCalls());
});
afterEach(async () => {
    page.result.current.value?.session.hangUp();
    page.stop();
    hideAddress(false);
    unstubAllGlobals();
    jest.useRealTimers();
});
const settled = (): Promise<void> => advanceTimersByTimeAsync(500);
const during = async (doing: Promise<void>): Promise<void> => {
    await settled();
    await doing;
};

test(`a call is this window's until it is hung up`, async () => {
    await during(startCall([`b`], false));
    const { current } = page.result;
    expect(started).toHaveBeenCalledTimes(1);
    expect([current.value?.contact, current.value?.outgoing, inCall.value]).toEqual([`b`, true, true]);
    current.value?.session.hangUp();
    expect([current.value, inCall.value]).toEqual([undefined, false]);
});

test(`Hang up on the phone app's own notification ends it, and there is nobody to hear it without a call`, async () => {
    expect(nativeHungUp()).toBe(false);
    await during(startCall([`b`], false));
    expect(nativeHungUp()).toBe(true);
    expect(page.result.current.value).toBeUndefined();
    await settled();
    expect(nativeHungUp()).toBe(false);
});

test(`nobody is rung to hear nothing: without a microphone it says so instead`, async () => {
    mic = nothing;
    await during(startCall([`b`], false));
    expect(started).not.toHaveBeenCalled();
    expect(page.result.trouble.value?.what).toEqual({ kind: `noMicrophone` });
    expect(page.result.current.value).toBeUndefined();
});

test(`one who answers without a microphone hears them, and is asked for it again by the same switch`, async () => {
    const caller = await at(`bob`).start({ ring: [{ contact: `a`, sdp: `x` }], video: false });
    mic = nothing;
    await during(joinCall(`box-${box}`, sandbox.rung(`a`), false));
    const { current, trouble } = page.result;
    expect(trouble.value?.what).toEqual({ kind: `noMicrophone` });
    expect(current.value?.session.people.value.map((each) => each.seat.id)).toEqual([caller.seat]);
    expect(current.value?.media.unheard.value).toBe(true);
    mic = async () => new FakeStream([new FakeTrack(`audio`)]) as unknown as MediaStream;
    await toggleVoice();
    expect([current.value?.media.unheard.value, current.value?.media.shows().voice]).toEqual([false, true]);
    await toggleVoice();
    expect(current.value?.media.shows().voice).toBe(false);
});

test(`with the address to be hidden and nothing to hide it behind, no call is made`, async () => {
    hideAddress(true);
    await during(startCall([`b`], false));
    expect(started).not.toHaveBeenCalled();
    expect(page.result.trouble.value?.what).toEqual({ kind: `needsRelay` });
});

test(`behind a relay it is made, over the relay alone`, async () => {
    relay = true;
    hideAddress(true);
    await during(startCall([`b`], false));
    expect(started).toHaveBeenCalledTimes(1);
    expect(FakePeer.made.map((peer) => peer.config.iceTransportPolicy)).toEqual([`relay`]);
});

test(`a contact is called where messages may go both ways`, () => {
    const contact = (over: Partial<S2sContact>): S2sContact => ({ state: `accepted`, grants: { message: true }, ...over }) as S2sContact;
    expect(mayCall(contact({}))).toBe(true);
    expect(mayCall(contact({ theirGrants: { message: false } as never }))).toBe(false);
    expect(mayCall(contact({ grants: { message: false } as never }))).toBe(false);
    expect(mayCall(contact({ state: `requested` as never }))).toBe(false);
    expect(mayCall(undefined)).toBe(false);
});
