import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { FakePeer, fakePeers, fakeSandbox, FakeStream, FakeTrack } from "./calls.testing";
import { type CallEnd, type CallSession, createCallSession } from "./callSession";
import { createOwnMedia } from "./ownMedia";

// Whole calls between browsers that are fakes, over a sandbox that is one: who offers to whom, who hears whom, and when a
// call is over, through words that cross, come twice or never, and a sandbox that forgets.

type Sandbox = ReturnType<typeof fakeSandbox>;
const sit = (sandbox: Sandbox, person: string) => {
    const ends: CallEnd[] = [];
    const cell: { session?: CallSession } = {};
    const media = createOwnMedia(() => cell.session?.refresh(), {
        mic: async () => new FakeStream([new FakeTrack(`audio`, person)]) as unknown as MediaStream,
        camera: async () => new FakeTrack(`video`, person) as unknown as MediaStreamTrack,
        screen: async () => new FakeStream([new FakeTrack(`video`, `${person}'s screen`)]) as unknown as MediaStream,
    });
    const session = createCallSession({
        api: sandbox.api(person),
        media,
        codecs: { voice: [], picture: [], helped: new Set() },
        config: () => ({}),
        over: (how) => ends.push(how),
        makePeer: fakePeers,
    });
    cell.session = session;
    return { session, media, ends, hears: () => session.people.value.filter((each) => each.state === `connected`).map((each) => each.seat.name) };
};
const settled = (ms = 50): Promise<void> => advanceTimersByTimeAsync(ms);
const talking = async (scramble = false) => {
    const sandbox = fakeSandbox(scramble);
    const ada = sit(sandbox, `ada`);
    const bob = sit(sandbox, `bob`);
    await ada.session.start([`b`], false);
    bob.session.prepare(sandbox.rung(`b`));
    await settled();
    await Promise.all([ada.media.openVoice(), bob.media.openVoice()]);
    await joins(bob, sandbox.rung(`b`));
    return { sandbox, ada, bob };
};
// An answer waits a few milliseconds for its words, on the suite's clock.
const joins = async (who: ReturnType<typeof sit>, call: Parameters<CallSession[`join`]>[0]): Promise<void> => {
    const joining = who.session.join(call);
    await settled();
    await joining;
    await settled();
};

beforeEach(() => {
    jest.useFakeTimers({ now: 1_000_000 });
    FakePeer.made.length = 0;
    FakePeer.walled = false;
    stubGlobal(`MediaStream`, FakeStream);
});
afterEach(() => {
    unstubAllGlobals();
    jest.useRealTimers();
});

test(`the answer waits, made ready, until somebody presses, and says nothing meanwhile`, async () => {
    const sandbox = fakeSandbox();
    const ada = sit(sandbox, `ada`);
    const bob = sit(sandbox, `bob`);
    await ada.session.start([`b`], false);
    bob.session.prepare(sandbox.rung(`b`));
    await settled(5_000);
    const [, prepared] = FakePeer.made;
    expect(prepared?.signalingState).toBe(`have-remote-offer`);
    expect(prepared?.localDescription).toBeNull();
    expect(ada.hears()).toEqual([]);
    await joins(bob, sandbox.rung(`b`));
    expect(ada.hears()).toEqual([`bob`]);
    expect(bob.hears()).toEqual([`ada`]);
    expect(FakePeer.made).toHaveLength(2);
});

test(`the answer goes with the word that it was answered, and an address to be reached at with it`, async () => {
    const sandbox = fakeSandbox();
    const ada = sit(sandbox, `ada`);
    const bob = sit(sandbox, `bob`);
    await ada.session.start([`b`], false);
    bob.session.prepare(sandbox.rung(`b`));
    await settled();
    await bob.session.join(sandbox.rung(`b`));
    expect(sandbox.joined.at(-1)).toEqual([`answer`, `candidate`, `candidate`]);
});

test(`words that cross, or come twice, still connect them`, async () => {
    const { ada, bob } = await talking(true);
    expect([ada.hears(), bob.hears()]).toEqual([[`bob`], [`ada`]]);
});

test(`one more is rung in, and whoever is there already is offered to by the newcomer`, async () => {
    const { sandbox, ada, bob } = await talking();
    await ada.session.invite(`c`);
    const cyn = sit(sandbox, `cyn`);
    cyn.session.prepare(sandbox.rung(`c`));
    await settled();
    await joins(cyn, sandbox.rung(`c`));
    expect(cyn.hears().toSorted()).toEqual([`ada`, `bob`]);
    expect(ada.hears()).toEqual([`bob`, `cyn`]);
    expect(bob.hears()).toEqual([`ada`, `cyn`]);
    // Three connections, two ends each.
    expect(FakePeer.made).toHaveLength(6);

    // One leaves, and the others stay.
    cyn.session.hangUp();
    await settled(1_500);
    expect(ada.hears()).toEqual([`bob`]);
    expect(ada.ends).toEqual([]);
    expect(cyn.ends).toEqual([{ kind: `hungUp` }]);
});

test(`two who come in at the same moment, each taking the other for the one already there, end up with one connection`, async () => {
    const { sandbox, ada } = await talking();
    const [cyn, dan] = [sit(sandbox, `cyn`), sit(sandbox, `dan`)];
    const before = FakePeer.made.length;
    // Each reads the other as seated before it has itself heard from them.
    const joining = Promise.all([cyn.session.join(sandbox.going()), dan.session.join(sandbox.going())]);
    await settled();
    await joining;
    await settled();
    expect(ada.hears().toSorted()).toEqual([`bob`, `cyn`, `dan`]);
    expect(cyn.hears().toSorted()).toEqual([`ada`, `bob`, `dan`]);
    expect(dan.hears().toSorted()).toEqual([`ada`, `bob`, `cyn`]);
    const live = FakePeer.made.slice(before).filter((peer) => peer.connectionState === `connected`);
    expect(live).toHaveLength(10);
});

test(`a camera switched on goes to everybody at the size each draws it, with nothing negotiated`, async () => {
    const { ada, bob } = await talking();
    const described = FakePeer.made.map((peer) => peer.localDescription?.sdp);
    await ada.media.showCamera(true);
    await settled();
    expect(bob.session.people.value[0]?.shows).toEqual({ voice: true, camera: true, screen: false });
    const camera = FakePeer.made[0]?.places[1]?.sender;
    expect(camera?.track?.label).toBe(`ada`);
    expect(camera?.parameters.encodings[0]).toMatchObject({ active: true, scaleResolutionDownBy: 720 / 540 });
    bob.session.people.value[0]?.link?.want({ camera: 180, screen: 0 });
    await settled();
    expect(camera?.parameters.encodings[0]).toMatchObject({ active: true, scaleResolutionDownBy: 4, maxBitrate: 200_000 });
    bob.session.people.value[0]?.link?.want({ camera: 0, screen: 0 });
    await settled();
    expect(camera?.parameters.encodings[0]).toMatchObject({ active: false });
    await ada.media.showCamera(false);
    await settled();
    expect(camera?.track).toBeNull();
    expect(bob.session.people.value[0]?.shows.camera).toBe(false);
    expect(FakePeer.made.map((peer) => peer.localDescription?.sdp)).toEqual(described);
});

test(`muted is said to them, and the microphone stays open`, async () => {
    const { ada, bob } = await talking();
    bob.media.mute(true);
    await settled();
    expect(ada.session.people.value[0]?.shows.voice).toBe(false);
    expect(FakePeer.made[1]?.places[0]?.sender.track).toMatchObject({ enabled: false, readyState: `live` });
});

test(`hung up over there is over here at once, by their browser's own word`, async () => {
    const { ada, bob } = await talking();
    bob.session.hangUp();
    await settled(5);
    expect(ada.ends).toEqual([{ kind: `ended` }]);
    expect(FakePeer.made.every((peer) => peer.connectionState === `closed`) || (await settled(300), FakePeer.made.every((peer) => peer.connectionState === `closed`))).toBe(true);
});

test(`a sandbox that forgets the call ends nothing for two who hear each other`, async () => {
    const { sandbox, ada, bob } = await talking();
    sandbox.forget();
    await settled(60_000);
    expect(ada.hears()).toEqual([`bob`]);
    expect([...ada.ends, ...bob.ends]).toEqual([]);
    expect(ada.session.detached.value).toBe(true);
    // Then the way itself goes, and nobody is left to look for another.
    for (const peer of FakePeer.made) {
        peer.become(`disconnected`);
    }
    await settled(20_000);
    expect(ada.ends).toEqual([{ kind: `ended` }]);
});

test(`a way that breaks is made anew, by whoever makes the offers, whichever of them notices`, async () => {
    const { ada, bob } = await talking();
    const [hers, his] = FakePeer.made;
    his?.become(`failed`);
    await settled();
    expect(hers?.generation).toBe(1);
    expect(hers?.localDescription?.sdp).toBe(`peer0#1`);
    expect(his?.remote?.sdp).toBe(`peer0#1`);
    expect(ada.hears()).toEqual([`bob`]);
    expect(bob.hears()).toEqual([`ada`]);
});

test(`a sandbox that does not answer for a while is told again what it missed`, async () => {
    const { sandbox, ada, bob } = await talking();
    sandbox.state.down = true;
    FakePeer.made[0]?.become(`failed`);
    await settled(3_000);
    expect(ada.hears()).toEqual([]);
    sandbox.state.down = false;
    await settled(5_000);
    expect(ada.hears()).toEqual([`bob`]);
    expect(bob.hears()).toEqual([`ada`]);
});

test(`turned away, and nobody left to wait for: it says who`, async () => {
    const sandbox = fakeSandbox();
    const ada = sit(sandbox, `ada`);
    await ada.session.start([`b`], false);
    await settled();
    sandbox.turnAway(`b`);
    await settled();
    expect(ada.ends).toEqual([{ kind: `failed`, seats: [expect.objectContaining({ contact: `b`, state: `declined` })] }]);
});

test(`no way to somebody is said to be one, after long enough to have found it`, async () => {
    FakePeer.walled = true;
    const { ada } = await talking();
    expect(ada.session.people.value[0]?.state).toBe(`connecting`);
    await settled(15_000);
    expect(ada.session.people.value[0]?.state).toBe(`blocked`);
});
