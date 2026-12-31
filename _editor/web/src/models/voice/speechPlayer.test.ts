import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createSpeechPlayer, type PlayerAudio, type PlayerBuffer, type PlayerSource, type SpeechPlayerDeps } from "./speechPlayer";

// Pins the page's one voice: an utterance asked over the socket, its audio scheduled back to back on the audio clock
// as it arrives, settled once the last of it has played; a new one stops the old; a failure says why.

jest.doMock(`../../client/sandbox/streams/wsTicket`, () => ({ socketUrl: async () => undefined }));

type Listener = (event: MessageEvent) => void;

// A socket the test speaks for: `answer` delivers what the daemon would send.
class FakeSocket {
    readyState: number = WebSocket.CONNECTING;
    binaryType: BinaryType = `blob`;
    readonly sent: unknown[] = [];
    private readonly listeners = new Map<string, Listener[]>();
    addEventListener(type: string, listener: Listener): void {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    send(data: string): void {
        this.sent.push(JSON.parse(data));
    }
    close(): void {
        this.readyState = WebSocket.CLOSED;
        this.emit(`close`, {});
    }
    open(): void {
        this.readyState = WebSocket.OPEN;
        this.emit(`open`, {});
    }
    answer(message: object | ArrayBuffer): void {
        this.emit(`message`, { data: message instanceof ArrayBuffer ? message : JSON.stringify(message) });
    }
    private emit(type: string, init: MessageEventInit): void {
        const event = new MessageEvent(type, init);
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event);
        }
    }
}

interface Scheduled {
    readonly at: number;
    readonly duration: number;
    stopped: boolean;
}

// An audio clock that stands still unless the test moves it.
const fakeAudio = () => {
    const scheduled: Scheduled[] = [];
    const sourceOf = (): PlayerSource => {
        let entry: Scheduled | undefined;
        const source: PlayerSource = {
            buffer: null,
            connect: () => {},
            addEventListener: () => {},
            start: (at) => {
                entry = { at, duration: source.buffer?.duration ?? 0, stopped: false };
                scheduled.push(entry);
            },
            stop: () => {
                if (entry !== undefined) {
                    entry.stopped = true;
                }
            },
        };
        return source;
    };
    const context: PlayerAudio = {
        currentTime: 0,
        destination: {},
        resume: async () => {},
        createBuffer: (_channels, length, sampleRate): PlayerBuffer => {
            const data = new Float32Array(length);
            return { duration: length / sampleRate, getChannelData: () => data };
        },
        createBufferSource: sourceOf,
    };
    return { context, scheduled };
};

const standing = () => {
    const socket = new FakeSocket();
    const audio = fakeAudio();
    const deps: SpeechPlayerDeps = {
        socketUrl: async () => `ws://sandbox/speech/say`,
        openSocket: () => socket,
        audioContext: () => audio.context,
        opus: async () => false,
        decoderFor: () => ({ decode: async () => ({ samples: new Float32Array(), sampleRate: 24_000 }), close: () => undefined }),
    };
    return { player: createSpeechPlayer(deps), socket, audio };
};

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

// `count` samples of mono s16le.
const pcm = (count: number): ArrayBuffer => new ArrayBuffer(count * 2);

// Somebody begins to speak as the voice is about to: a second to find out whether it is to the agent, which stops it unheard.
it(`gives way to somebody speaking as its first word is ready, and then says all of it`, async () => {
    const { player, socket, audio } = standing();
    let talks = true;
    const saying = async (key: string, id: number): Promise<void> => {
        void player.say(`One. Two.`, { key, yields: () => talks });
        await settled();
        socket.open();
        await settled();
        socket.answer({ type: `audio`, id, sampleRate: 24_000, samples: 24_000 });
        socket.answer(pcm(24_000));
        talks = false;
        socket.answer({ type: `audio`, id, sampleRate: 24_000, samples: 24_000 });
        socket.answer(pcm(24_000));
    };
    jest.useFakeTimers({ toFake: [`setTimeout`, `clearTimeout`] } as never);
    try {
        const said = saying(`a`, 1);
        await advanceTimersByTimeAsync(1);
        await advanceTimersByTimeAsync(1);
        await said;
        expect([player.state.value, player.speaking.value]).toEqual([`preparing`, `a`]);
        expect(audio.scheduled.map(({ at }) => Number(at.toFixed(2)))).toEqual([1.26, 2.26]);
        await advanceTimersByTimeAsync(1300);
        expect(player.state.value).toBe(`speaking`);
        player.stop();
        talks = true;
        const next = saying(`b`, 2);
        await advanceTimersByTimeAsync(1);
        await advanceTimersByTimeAsync(1);
        await next;
        player.stop();
        await advanceTimersByTimeAsync(2000);
        expect([player.state.value, audio.scheduled.every(({ stopped }) => stopped)]).toEqual([`idle`, true]);
    } finally {
        jest.useRealTimers();
    }
});

// Both ends speak Opus: the socket asks for it, each Opus chunk is decoded in the order it came (a later one decoding
// faster still plays later), and the utterance settles only after its last chunk has been decoded and played.
describe(`saying something as Opus`, () => {
    it(`does not start queued decodes after the utterance is stopped`, async () => {
        const socket = new FakeSocket();
        const decoded: number[] = [];
        const player = createSpeechPlayer({
            socketUrl: async () => `ws://sandbox/speech/say`,
            openSocket: () => socket,
            audioContext: () => fakeAudio().context,
            opus: async () => true,
            decoderFor: () => ({
                decode: async (frame, sampleRate) => {
                    decoded.push(frame.byteLength);
                    return { samples: new Float32Array(480), sampleRate };
                },
                close: () => undefined,
            }),
        });
        const end = player.say(`One.`, { key: `a` });
        await settled();
        socket.open();
        await settled();
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 480, codec: `opus` });
        socket.answer(new ArrayBuffer(40));
        player.stop();
        expect(await end).toBe(`stopped`);
        await settled();
        expect(decoded).toEqual([]);
    });

    it(`keeps the next utterance playing when stopping the previous one cancels its pending decode`, async () => {
        const socket = new FakeSocket();
        const audio = fakeAudio();
        let cancelDecode: () => void = () => undefined;
        const player = createSpeechPlayer({
            socketUrl: async () => `ws://sandbox/speech/say`,
            openSocket: () => socket,
            audioContext: () => audio.context,
            opus: async () => true,
            decoderFor: () => ({
                decode: () =>
                    new Promise((_resolve, reject) => {
                        cancelDecode = () => reject(new Error(`decoder closed`));
                    }),
                close: () => cancelDecode(),
            }),
        });
        const first = player.say(`One.`, { key: `a` });
        await settled();
        socket.open();
        await settled();
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 480, codec: `opus` });
        socket.answer(new ArrayBuffer(40));
        socket.answer({ type: `done`, id: 1 });
        await settled();

        const second = player.say(`Two.`, { key: `b` });
        expect(await first).toBe(`stopped`);
        await settled();
        expect(player.speaking.value).toBe(`b`);
        expect(player.state.value).toBe(`preparing`);
        expect(socket.sent).toContainEqual({ type: `say`, id: 2, text: `Two.`, as: `plain` });
        player.stop();
        expect(await second).toBe(`stopped`);
    });

    it(`asks for Opus, plays each decoded chunk in order, and settles after the last`, async () => {
        const socket = new FakeSocket();
        const audio = fakeAudio();
        const asked: Record<string, string>[] = [];
        // Each decode is released by the test, so a busy runner cannot outrun a sleep used as a decode deadline.
        const firstDecoded = Promise.withResolvers<void>();
        const secondDecoded = Promise.withResolvers<void>();
        let decodes = 0;
        const player = createSpeechPlayer({
            socketUrl: async (_path, extra = {}) => {
                asked.push(extra);
                return `ws://sandbox/speech/say`;
            },
            openSocket: () => socket,
            audioContext: () => audio.context,
            opus: async () => true,
            decoderFor: () => ({
                decode: async (frame, sampleRate) => {
                    decodes += 1;
                    await (decodes === 1 ? firstDecoded.promise : secondDecoded.promise);
                    return { samples: new Float32Array(frame.byteLength * 10), sampleRate };
                },
                close: () => undefined,
            }),
        });
        const end = player.say(`Hello. There.`, { key: `read:2` });
        await settled();
        socket.open();
        await settled();
        expect(asked).toEqual([{ codec: `opus` }]);
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 2400, codec: `opus` });
        socket.answer(new ArrayBuffer(240));
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 1200, codec: `opus` });
        socket.answer(new ArrayBuffer(120));
        socket.answer({ type: `done`, id: 1 });
        await settled();
        expect(decodes).toBe(1);
        expect(audio.scheduled).toEqual([]);
        firstDecoded.resolve();
        await settled();
        expect(decodes).toBe(2);
        expect(audio.scheduled.map(({ duration }) => duration)).toEqual([0.1]);
        secondDecoded.resolve();
        expect(await end).toBe(`done`);
        // In the order they came, back to back: 0.1 s, then 0.05 s.
        expect(audio.scheduled.map(({ duration }) => duration)).toEqual([0.1, 0.05]);
        expect(audio.scheduled[1]?.at).toBeCloseTo((audio.scheduled[0]?.at ?? 0) + 0.1);
    });
});

describe(`saying something`, () => {
    it(`asks for it once the socket is open, and plays its audio back to back as it arrives`, async () => {
        const { player, socket, audio } = standing();
        const spoken: string[] = [];
        const end = player.say(`Done.`, { key: `read:1`, as: `read`, lang: `pl`, onSpoken: (text) => spoken.push(text) });
        expect(player.speaking.value).toBe(`read:1`);
        expect(player.state.value).toBe(`preparing`);
        await settled();
        socket.open();
        await settled();
        expect(socket.sent).toEqual([{ type: `say`, id: 1, text: `Done.`, as: `read`, lang: `pl` }]);
        socket.answer({ type: `spoken`, id: 1, text: `Gotowe.`, lang: `pl`, voice: `piper/pl_PL-gosia-medium` });
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 240 });
        socket.answer(pcm(240));
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 480 });
        socket.answer(pcm(480));
        expect(spoken).toEqual([`Gotowe.`]);
        expect(player.state.value).toBe(`speaking`);
        // The second starts where the first ends, on the audio clock.
        expect(audio.scheduled).toHaveLength(2);
        expect(audio.scheduled[0]?.at).toBeCloseTo(0.06, 9);
        expect(audio.scheduled[1]?.at).toBeCloseTo(0.07, 9);
        socket.answer({ type: `done`, id: 1 });
        expect(await end).toBe(`done`);
        expect(player.speaking.value).toBeUndefined();
        expect(player.state.value).toBe(`idle`);
    });

    it(`stops what it was saying when asked to say something else`, async () => {
        const { player, socket, audio } = standing();
        const first = player.say(`One.`, { key: `a` });
        await settled();
        socket.open();
        await settled();
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 24_000 });
        socket.answer(pcm(24_000));
        const second = player.say(`Two.`, { key: `b` });
        expect(await first).toBe(`stopped`);
        expect(audio.scheduled[0]?.stopped).toBe(true);
        expect(socket.sent).toContainEqual({ type: `stop`, id: 1 });
        expect(player.speaking.value).toBe(`b`);
        // Audio still arriving for the stopped one is not played.
        socket.answer({ type: `audio`, id: 1, sampleRate: 24_000, samples: 100 });
        socket.answer(pcm(100));
        expect(audio.scheduled).toHaveLength(1);
        player.stop();
        expect(await second).toBe(`stopped`);
    });

    it(`says the second of two presses made before the socket opened`, async () => {
        const { player, socket } = standing();
        const first = player.say(`One.`, { key: `a` });
        await settled();
        void player.say(`Two.`, { key: `b` });
        expect(await first).toBe(`stopped`);
        await settled();
        expect(socket.sent).toEqual([]);
        socket.open();
        await settled();
        expect(socket.sent).toEqual([expect.objectContaining({ type: `say`, id: 2, text: `Two.` })]);
        player.stop();
    });

    it(`fails, saying so, when the sandbox cannot be reached`, async () => {
        const player = createSpeechPlayer({
            socketUrl: async () => undefined,
            openSocket: () => {
                throw new Error(`must not dial`);
            },
            audioContext: () => fakeAudio().context,
        });
        expect(await player.say(`Hi.`, { key: `k` })).toBe(`failed`);
        expect(player.notice.value).toBe(`The sandbox could not be reached to speak.`);
    });
});
