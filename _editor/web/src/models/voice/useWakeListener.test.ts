import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import type { SpeechStatus } from "@intentic/sandbox-contract/schemas/speech";
import type { SpeechLink, SpeechLinkEvents } from "./speechLink";
import type { WakeMic } from "./wakeMic";
import type { WakeSound } from "./wakeSounds";
import type { WakeDeps, WakeRequest } from "./useWakeListener";

// Pins the wake listener over a fake microphone and a fake wire: only a phrase that calls the agent becomes a request, the
// room's talk goes no further than each phrase's first seconds, a long phrase is heard whole once its opening named the
// agent, nothing said after the name is lost to a pause or a slow sandbox, words that went nowhere say why, another
// device's claim stands this one down, a deaf listener hears nothing, and the sandbox is dialled before it is called.
// The clock is the microphone's own: it moves with the frames, as it does in a tab the browser has slowed down.

jest.doMock(`../../app/analytics`, () => ({ track: jest.fn(), replaySessionId: () => undefined }));
jest.doMock(`../../client/sandbox/sandboxRaw`, () => ({ sandboxRaw: () => Promise.reject(new Error(`unmocked`)) }));

const { createWakeListener } = await import(`./useWakeListener`);
const { PROBE_MS } = await import(`./phraseGate`);

const RATE = 16_000;
const FRAME = 1600;
const PROBE = (PROBE_MS / 1000) * RATE;

type Op = { readonly kind: `begin` | `audio` | `end`; readonly id: number; readonly samples: number } | { readonly kind: `drop`; readonly id: number };

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const harness = (options: { readonly running?: boolean; readonly granted?: boolean; readonly lockHeld?: boolean; readonly names?: readonly string[] } = {}) => {
    let frame: ((samples: Float32Array) => void) | undefined;
    let running = options.running ?? true;
    const ops: Op[] = [];
    let events: SpeechLinkEvents | undefined;
    const claims: number[] = [];
    const gestures: (() => void)[] = [];
    let held: (() => void) | undefined;
    const store = new Map<string, string>();
    let opened = 0;
    const sounds: WakeSound[] = [];
    const words: (readonly string[])[] = [];
    let dialled = 0;
    let clock = 1_000_000;
    let watching = false;
    let look = (): void => {};
    const mic: WakeMic = {
        label: `Microphone (HyperX QuadCast)`,
        running: () => running,
        resume: () => (running ? Promise.resolve() : new Promise(() => {})),
        onLost: () => {},
        close: () => {},
    };
    const link: SpeechLink = {
        begin: (id, samples) => ops.push({ kind: `begin`, id, samples: samples.length }),
        audio: (id, samples) => ops.push({ kind: `audio`, id, samples: samples.length }),
        end: (id, samples) => ops.push({ kind: `end`, id, samples: samples.length }),
        drop: (id) => ops.push({ kind: `drop`, id }),
        close: () => {},
    };
    const deps: WakeDeps = {
        openMic: async (onFrame) => {
            frame = onFrame;
            opened += 1;
            return mic;
        },
        openLink: (_lang, names, said) => {
            events = said;
            words.push(names);
            dialled += 1;
            return link;
        },
        claim: async (_device, holdMs) => {
            claims.push(holdMs);
            return options.granted ?? true;
        },
        lock: (onHeld) => {
            held = onHeld;
            if (options.lockHeld !== false) {
                onHeld();
            }
        },
        storage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) },
        now: () => clock,
        lang: () => `pl-PL`,
        supported: () => true,
        sound: (which) => sounds.push(which),
        onGesture: (listener) => {
            gestures.push(listener);
            return () => {};
        },
        onMics: () => () => {},
        poll: (_everyMs, check) => {
            look = check;
            return { start: () => (watching = true), stop: () => (watching = false) };
        },
    };
    const listener = createWakeListener(deps);
    listener.listenFor(options.names ?? [`Leon`]);
    listener.start();
    const requests: WakeRequest[] = [];
    listener.onRequest((request) => requests.push(request));
    // 100 ms a frame, and the clock with it.
    const hear = (ms: number, level: number): void => {
        for (let at = 0; at < ms; at += 100) {
            clock += 100;
            frame?.(new Float32Array(FRAME).fill(level));
        }
    };
    const speak = (ms: number): void => hear(ms, 0.1);
    // Enough quiet to close a phrase, whatever is being said in it.
    const quiet = (ms = 1300): void => hear(ms, 0);
    const say = (ms: number): void => {
        speak(ms);
        quiet();
    };
    const final = (id: number, text: string): void => events?.final(id, text, 10);
    const partial = (id: number, text: string): void => events?.partial(id, text);
    return {
        listener,
        ops,
        claims,
        requests,
        say,
        speak,
        quiet,
        final,
        partial,
        status: (status: SpeechStatus) => events?.status(status),
        dropped: () => events?.dropped?.(),
        dialled: () => dialled,
        words,
        sounds,
        store,
        gestures,
        opened: () => opened,
        hold: () => held?.(),
        // Time passes with no frame to say so, as while a laptop sleeps, and the window is looked at again.
        silentFor: (ms: number) => {
            clock += ms;
            if (watching) {
                look();
            }
        },
        run: () => {
            running = true;
        },
    };
};

const begun = (ops: readonly Op[]): number[] => ops.flatMap((op) => (op.kind === `begin` ? [op.id] : []));
const ended = (ops: readonly Op[], id: number): number | undefined => {
    const op = ops.find((each) => each.kind === `end` && each.id === id);
    return op !== undefined && `samples` in op ? op.samples : undefined;
};

test(`a short phrase that opens with the name is the request, claimed for this device first`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    expect(wake.listener.phase.value).toBe(`listening`);
    wake.say(1200);
    expect(begun(wake.ops)).toEqual([0]);
    expect(ended(wake.ops, 0)).toBeLessThan(PROBE);
    wake.final(0, `Leon, napraw build.`);
    await settle();
    expect(wake.claims).toHaveLength(1);
    expect(wake.requests).toEqual([{ text: `napraw build.`, via: `wake`, name: `Leon` }]);
});

test(`talk that does not open with the name goes nowhere and claims nothing`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(1200);
    wake.final(0, `I told Leon yesterday`);
    await settle();
    expect(wake.claims).toEqual([]);
    expect(wake.requests).toEqual([]);
});

test(`a long phrase sends only its opening, and is heard whole once that opening named the agent`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(5000);
    // The probe ended on the wire at its length; nothing past it streamed.
    expect(ended(wake.ops, 0)).toBe(PROBE);
    const streamed = wake.ops.filter((op) => op.kind !== `drop` && op.id === 0 && op.kind !== `end`).reduce((total, op) => total + (op.kind === `drop` ? 0 : op.samples), 0);
    expect(streamed).toBe(PROBE);
    wake.final(0, `Leon, sprawdź czemu testy`);
    await settle();
    // Its words so far are on screen while the rest is heard.
    expect(wake.listener.addressed.value).toEqual({ words: `sprawdź czemu testy`, settled: true, name: `Leon` });
    // The whole phrase, as a phrase of its own.
    expect(begun(wake.ops)).toEqual([0, 1]);
    expect(ended(wake.ops, 1)).toBeGreaterThan(PROBE);
    wake.final(1, `Leon, sprawdź czemu testy padają na mainie.`);
    await settle();
    expect(wake.requests).toEqual([{ text: `sprawdź czemu testy padają na mainie.`, via: `wake`, name: `Leon` }]);
});

test(`a long phrase whose opening was talk is never sent past it`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(5000);
    wake.final(0, `So anyway the meeting`);
    await settle();
    expect(begun(wake.ops)).toEqual([0]);
    expect(wake.requests).toEqual([]);
});

test(`another device of the same person holding the wake stands this one down`, async () => {
    const wake = harness({ granted: false });
    wake.listener.setEnabled(true);
    await settle();
    wake.say(1200);
    wake.final(0, `Leon, napraw build`);
    await settle();
    expect(wake.requests).toEqual([]);
    expect(wake.listener.missed.value).toEqual({ why: `elsewhere`, words: `napraw build` });
    // The other device answered out loud: this one adds no sound of failure to it.
    expect(wake.sounds).toEqual([]);
});

test(`the name alone makes the next phrase the request, streamed whole without a probe`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(600);
    wake.final(0, `Leon?`);
    await settle();
    expect(wake.listener.mode.value).toBe(`called`);
    // Spoken straight over the "go on" sound: the phrase opens after it, with what was said under it kept.
    wake.say(5000);
    expect(ended(wake.ops, 1)).toBeGreaterThan(PROBE);
    wake.final(1, `dodaj testy do parsera`);
    expect(wake.requests).toEqual([{ text: `dodaj testy do parsera`, via: `called`, name: `Leon` }]);
    // It has its request: the room's next words need the name again, and no window runs out on it later.
    expect(wake.listener.mode.value).toBe(`wake`);
    wake.quiet(9000);
    expect(wake.sounds).toEqual([`heard`]);
});

test(`a request begun before the name alone was heard back is kept, and heard whole as the request`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(600);
    // The next phrase is already under way when "Leon" comes back.
    wake.speak(1000);
    wake.final(0, `Leon.`);
    expect(wake.listener.addressed.value).toEqual({ words: ``, settled: false, name: `Leon` });
    await settle();
    expect(wake.listener.mode.value).toBe(`called`);
    wake.speak(4000);
    wake.quiet();
    // Not cut at the probe: streamed whole.
    expect(ended(wake.ops, 1)).toBeGreaterThan(PROBE);
    wake.final(1, `napraw build i odpal testy`);
    await settle();
    expect(wake.requests).toEqual([{ text: `napraw build i odpal testy`, via: `called`, name: `Leon` }]);
});

test(`after an answer the next phrase goes on without the name`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.listener.follow(8000);
    wake.say(900);
    wake.final(0, `and the tests too`);
    expect(wake.requests).toEqual([{ text: `and the tests too`, via: `following`, name: undefined }]);
});

test(`a deaf listener hears nothing at all`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.listener.rest(`talk`, true);
    wake.say(1200);
    expect(wake.ops).toEqual([]);
    wake.listener.rest(`talk`, false);
    wake.say(1200);
    expect(begun(wake.ops)).toEqual([0]);
});

test(`a long phrase cut short by going deaf is neither claimed nor sent when its opening turns out to be the name`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(5000);
    wake.listener.rest(`talk`, true);
    wake.final(0, `Leon, sprawdź czemu`);
    await settle();
    expect({ claims: wake.claims, begun: begun(wake.ops), hearing: wake.listener.hearing.value }).toEqual({ claims: [], begun: [0], hearing: 0 });
});

test(`a page not clicked since it loaded waits for a click before it hears`, async () => {
    const wake = harness({ running: false });
    jest.useFakeTimers();
    try {
        wake.listener.setEnabled(true);
        await advanceTimersByTimeAsync(1700);
    } finally {
        jest.useRealTimers();
    }
    expect(wake.listener.phase.value).toBe(`blocked`);
    wake.run();
    wake.gestures.at(-1)?.();
    await settle();
    expect(wake.listener.phase.value).toBe(`listening`);
});

test(`a microphone that went quiet without a word is opened again, one still hearing is left alone, and nothing is once switched off`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.quiet();
    wake.silentFor(4000);
    await settle();
    expect(wake.opened()).toBe(1);
    wake.silentFor(5000);
    await settle();
    expect([wake.opened(), wake.listener.phase.value]).toEqual([2, `listening`]);
    wake.listener.setEnabled(false);
    wake.silentFor(60_000);
    await settle();
    expect([wake.opened(), wake.listener.phase.value]).toEqual([2, `off`]);
});

test(`a sandbox that stops answering in the middle of a phrase is dialled again`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.status({ provisioned: true, model: `ready`, loaded: true });
    const before = wake.dialled();
    wake.say(1200);
    // The microphone goes on, and nothing comes back.
    for (let at = 0; at < 24; at += 4) {
        wake.quiet(4000);
        wake.silentFor(0);
    }
    expect([wake.dialled(), wake.opened()]).toEqual([before + 1, 1]);
});

test(`a window left listens no more, however listening is switched, until it is started again`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.listener.leave();
    wake.listener.setEnabled(false);
    wake.listener.setEnabled(true);
    await settle();
    expect([wake.listener.phase.value, wake.opened()]).toEqual([`off`, 1]);
    wake.listener.start();
    await settle();
    expect([wake.listener.phase.value, wake.opened()]).toEqual([`listening`, 2]);
});

test(`another window of this browser listening leaves this one waiting its turn`, async () => {
    const wake = harness({ lockHeld: false });
    wake.listener.setEnabled(true);
    await settle();
    expect(wake.listener.phase.value).toBe(`elsewhere`);
    wake.hold();
    await settle();
    expect(wake.listener.phase.value).toBe(`listening`);
});

test(`the microphone it opened is named, and picking another opens that one instead`, async () => {
    const wake = harness();
    expect(wake.listener.micLabel.value).toBeUndefined();
    wake.listener.setEnabled(true);
    await settle();
    expect(wake.listener.micLabel.value).toBe(`Microphone (HyperX QuadCast)`);
    expect(wake.opened()).toBe(1);
    wake.listener.reopen();
    await settle();
    expect(wake.opened()).toBe(2);
    expect(wake.listener.phase.value).toBe(`listening`);
    wake.listener.setEnabled(false);
    expect(wake.listener.micLabel.value).toBeUndefined();
    // Switched off, a new pick opens nothing until listening is switched on again.
    wake.listener.reopen();
    await settle();
    expect(wake.opened()).toBe(2);
});

const streamedOf = (ops: readonly Op[], id: number): number =>
    ops.reduce((total, op) => total + (op.id === id && (op.kind === `begin` || op.kind === `audio`) ? op.samples : 0), 0);

test(`a running guess that names the agent catches the phrase while it is spoken: claimed, said, and streamed whole with its words`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(1500);
    expect(wake.listener.addressed.value).toBeUndefined();
    wake.partial(0, `Leon, napraw`);
    expect(wake.claims).toHaveLength(1);
    expect(wake.sounds).toEqual([`heard`]);
    expect(wake.listener.addressed.value).toEqual({ words: `napraw`, settled: false, name: `Leon` });
    // No longer a probe: it goes on streaming past where the probe would have ended.
    wake.speak(4000);
    expect(ended(wake.ops, 0)).toBeUndefined();
    expect(streamedOf(wake.ops, 0)).toBeGreaterThan(PROBE);
    wake.partial(0, `Leon, napraw build na mainie`);
    expect(wake.listener.addressed.value).toEqual({ words: `napraw build na mainie`, settled: false, name: `Leon` });
    wake.quiet();
    // The words stay up while the last of them are written down.
    expect(wake.listener.addressed.value).toEqual({ words: `napraw build na mainie`, settled: true, name: `Leon` });
    expect(ended(wake.ops, 0)).toBeGreaterThan(PROBE);
    wake.final(0, `Leon, napraw build na mainie.`);
    await settle();
    // Heard in one piece: no second copy of it on the wire.
    expect(begun(wake.ops)).toEqual([0]);
    expect(wake.requests).toEqual([{ text: `napraw build na mainie.`, via: `wake`, name: `Leon` }]);
    expect(wake.listener.addressed.value).toBeUndefined();
});

test(`a guess that named the agent, and a final that does not, lets go with the sound for words that went nowhere`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(1500);
    wake.partial(0, `Leon`);
    expect(wake.listener.addressed.value).toEqual({ words: ``, settled: false, name: `Leon` });
    wake.quiet();
    wake.final(0, `Lyon is lovely in spring`);
    await settle();
    expect(wake.requests).toEqual([]);
    expect(wake.listener.addressed.value).toBeUndefined();
    expect(wake.sounds).toEqual([`heard`, `dropped`]);
    expect(wake.listener.missed.value).toEqual({ why: `misheard`, words: `Lyon is lovely in spring` });
    expect(wake.listener.lastHeard.value).toMatchObject({ verdict: `talk` });
});

test(`a request on the screen is not taken back because the last hearing lost its name`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(1500);
    wake.partial(0, `Leon, co słychać?`);
    wake.partial(0, `No, co słychać.`);
    expect(wake.listener.addressed.value).toEqual({ words: `co słychać?`, settled: false, name: `Leon` });
    wake.quiet();
    wake.final(0, `No, co słychać.`);
    await settle();
    expect(wake.requests).toEqual([{ text: `co słychać.`, via: `wake`, name: `Leon` }]);
    expect(wake.listener.missed.value).toBeUndefined();
});

test(`the name said again in the middle of an exchange is claimed, so another room's device leaves it here`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.listener.follow(60_000);
    const before = wake.claims.length;
    wake.speak(1500);
    wake.partial(0, `napraw`);
    expect(wake.claims).toHaveLength(before);
    wake.partial(0, `Leon, napraw`);
    wake.partial(0, `Leon, napraw build`);
    expect(wake.claims).toHaveLength(before + 1);
});

test(`a caught phrase another device of the same person holds is let go`, async () => {
    const wake = harness({ granted: false });
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(1500);
    wake.partial(0, `Leon, napraw`);
    wake.quiet();
    wake.final(0, `Leon, napraw build`);
    await settle();
    expect(wake.requests).toEqual([]);
    expect(wake.listener.addressed.value).toBeUndefined();
});

test(`the name alone, caught early, waits for the request without saying it heard twice`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(1300);
    wake.partial(0, `Leon`);
    wake.quiet();
    wake.final(0, `Leon.`);
    await settle();
    expect(wake.listener.mode.value).toBe(`called`);
    expect(wake.sounds).toEqual([`heard`]);
    expect(wake.requests).toEqual([]);
});

test(`a phrase begun while a request is expected is spoken to the agent from its first sound, its guesses its words`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.listener.follow(8000);
    wake.speak(600);
    expect(wake.listener.addressed.value).toEqual({ words: ``, settled: false, name: undefined });
    wake.partial(0, `i testy też`);
    expect(wake.listener.addressed.value).toEqual({ words: `i testy też`, settled: false, name: undefined });
    wake.quiet();
    wake.final(0, `i testy też`);
    expect(wake.requests).toEqual([{ text: `i testy też`, via: `following`, name: undefined }]);
    expect(wake.listener.addressed.value).toBeUndefined();
});

// 2026-12-31: on a sandbox that hears at once, a sound with no word in it is a sound. Taken for the person, it lit the window
// and brought the surface up for every key pressed after an answer.
test(`where the sandbox hears at once, a sound begun while a request is expected is nobody's until a word is heard in it`, async () => {
    const { listener, ops, requests, speak, quiet, final, partial, status } = harness();
    listener.setEnabled(true);
    await settle();
    status({ provisioned: true, model: `ready`, loaded: true });
    listener.follow(8000);
    speak(400);
    expect([listener.stirring.value, listener.addressed.value]).toEqual([true, undefined]);
    quiet();
    final(ops.at(-1)!.id, ``);
    expect([listener.stirring.value, listener.addressed.value, listener.mode.value]).toEqual([false, undefined, `following`]);
    speak(1000);
    partial(ops.at(-1)!.id, `Hmm`);
    expect(listener.addressed.value).toBeUndefined();
    partial(ops.at(-1)!.id, `Hmm, the second`);
    expect([listener.stirring.value, listener.addressed.value?.words]).toEqual([false, `Hmm, the second`]);
    quiet();
    final(ops.at(-1)!.id, `Hmm, the second one.`);
    expect(requests.map(({ text }) => text)).toEqual([`Hmm, the second one.`]);
});

test(`words a busy sandbox is slow to hear back are shown as being written down all the same`, async () => {
    const { listener, ops, speak, quiet, final, status } = harness();
    listener.setEnabled(true);
    await settle();
    status({ provisioned: true, model: `ready`, loaded: true });
    listener.follow(8000);
    speak(1000);
    quiet(4000);
    expect(listener.addressed.value).toMatchObject({ words: ``, settled: true });
    final(ops.at(-1)!.id, ``);
    expect(listener.addressed.value).toBeUndefined();
});

test(`a wire that drops for a moment says nothing of it to somebody speaking, and one that stays away does`, async () => {
    const { listener, speak, quiet, status, dropped } = harness();
    listener.setEnabled(true);
    await settle();
    status({ provisioned: true, model: `ready`, loaded: true });
    dropped();
    speak(500);
    quiet(500);
    expect(listener.held.value).toBe(false);
    quiet(1500);
    expect(listener.held.value).toBe(true);
    status({ provisioned: true, model: `ready`, loaded: true });
    expect(listener.held.value).toBe(false);
});

test(`the sandbox is dialled with the name as listening starts, and says where it stands before anyone speaks`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    expect([wake.dialled(), wake.words]).toEqual([1, [[`Leon`]]]);
    expect(wake.listener.readiness.value).toEqual({ state: `connecting` });
    wake.status({ provisioned: true, model: `downloading`, received: 25, total: 100 });
    expect(wake.listener.readiness.value).toEqual({ state: `downloading`, share: 0.25 });
    wake.status({ provisioned: true, model: `ready`, loaded: false });
    expect(wake.listener.readiness.value).toEqual({ state: `loading` });
    expect(wake.listener.held.value).toBe(false);
    // Spoken before it can hear: said to be held for as long as it is.
    wake.say(1200);
    expect(wake.listener.held.value).toBe(true);
    wake.status({ provisioned: true, model: `ready`, loaded: true });
    expect(wake.listener.held.value).toBe(false);
    wake.dropped();
    expect(wake.listener.readiness.value).toEqual({ state: `connecting` });
    // Quiet for minutes, it is still on the one wire.
    wake.quiet(300_000);
    expect(wake.dialled()).toBe(1);
});

test(`on a slow sandbox, what was said after the name and after a pause is kept, however late the name is heard back`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    // "Leon" … "napraw build" … "i odpal testy", each over before a word of it is heard back.
    wake.speak(500);
    wake.quiet(800);
    wake.speak(900);
    wake.quiet(800);
    wake.speak(900);
    wake.quiet(800);
    expect(begun(wake.ops)).toEqual([0, 1, 2]);
    wake.final(0, `Leon.`);
    wake.final(1, `Napraw build.`);
    wake.final(2, `I odpal testy.`);
    await settle();
    expect(wake.requests).toEqual([
        { text: `Napraw build.`, via: `called`, name: `Leon` },
        { text: `I odpal testy.`, via: `adding`, name: `Leon` },
    ]);
});

test(`talk a while after the name's phrase is not taken for more of it`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(900);
    wake.quiet(2000);
    wake.say(900);
    wake.final(0, `Leon, napraw build.`);
    wake.final(1, `Co na obiad?`);
    await settle();
    expect(wake.requests).toEqual([{ text: `napraw build.`, via: `wake`, name: `Leon` }]);
});

test(`a long request named only by the end of its opening goes on appearing as it is said`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.speak(5000);
    wake.final(0, `Leon, sprawdź czemu testy`);
    // Heard again from its start, and streaming on from here.
    expect(begun(wake.ops)).toEqual([0, 1]);
    wake.speak(1000);
    wake.partial(1, `Leon, sprawdź czemu testy padają`);
    expect(wake.listener.addressed.value).toEqual({ words: `sprawdź czemu testy padają`, settled: false, name: `Leon` });
    wake.quiet();
    wake.final(1, `Leon, sprawdź czemu testy padają.`);
    await settle();
    expect(wake.requests).toEqual([{ text: `sprawdź czemu testy padają.`, via: `wake`, name: `Leon` }]);
});

test(`the name with nothing after it runs out, says so once, and a cough inside the window does not use it up`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(500);
    wake.final(0, `Leon`);
    await settle();
    wake.say(300);
    wake.final(1, ``);
    expect([wake.listener.mode.value, wake.sounds]).toEqual([`called`, [`heard`]]);
    wake.quiet(8000);
    expect([wake.listener.mode.value, wake.sounds]).toEqual([`wake`, [`heard`, `dropped`]]);
    expect(wake.listener.missed.value).toEqual({ why: `timeout`, words: `` });
    wake.quiet(6000);
    expect(wake.listener.missed.value).toBeUndefined();
});

test(`someone still speaking as the window for a request closes is heard out`, async () => {
    const wake = harness();
    wake.listener.setEnabled(true);
    await settle();
    wake.say(500);
    wake.final(0, `Leon`);
    await settle();
    wake.quiet(6000);
    wake.speak(4000);
    expect(wake.listener.mode.value).toBe(`called`);
    wake.quiet();
    wake.final(1, `napraw build`);
    expect(wake.requests).toEqual([{ text: `napraw build`, via: `called`, name: `Leon` }]);
    expect(wake.sounds).toEqual([`heard`]);
});
