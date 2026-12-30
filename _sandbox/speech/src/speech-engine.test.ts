import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { advanceTimersByTimeAsync, waitFor } from "@intentic/testing/bun";
import type { ModelProcessDeps, WorkerAnswerOf, WorkerAskOf } from "./model-process.js";
import { createSpeechProcess } from "./speech-engine.js";
import type { RecognizerSpec } from "./speech-recognizers.js";
import type { SpeechAsk, SpeechSaid } from "./speech-worker.js";

/* The daemon's side of the speech process over a fake child: answers find their askers, a crash fails what was in
   flight and the next ask starts a fresh process, and an idle one is stopped to hand its memory back. */

const SPEC: RecognizerSpec = { engine: "parakeet", dir: "/models/parakeet", threads: 2 };
const VAD = { dir: "/models/vad" };
const NOTHING_HEARD = { heard: 0, closed: [] };

type Asked = WorkerAskOf<SpeechAsk>;
interface FakeChild extends EventEmitter {
    readonly asks: Asked[];
    killed: boolean;
}

// A process over children that answer each ask the way `answer` says, or hold it when it says nothing.
const speechOver = (answer: (ask: Asked) => SpeechSaid | Error | undefined, deps: Partial<ModelProcessDeps> = {}) => {
    const children: FakeChild[] = [];
    const logged: string[] = [];
    const reply = (child: FakeChild, { id }: Asked, said: SpeechSaid | Error): void =>
        void child.emit("message", (said instanceof Error ? { id, ok: false, message: said.message } : { id, ok: true, said }) satisfies WorkerAnswerOf<SpeechSaid>);
    const spawn = (): ChildProcess => {
        const child: FakeChild = Object.assign(new EventEmitter(), { asks: [], killed: false });
        children.push(child);
        return Object.assign(child, {
            stderr: new EventEmitter(),
            send: (ask: Asked) => {
                child.asks.push(ask);
                const said = answer(ask);
                if (said !== undefined) {
                    queueMicrotask(() => reply(child, ask, said));
                }
                return true;
            },
            kill: () => {
                child.killed = true;
                queueMicrotask(() => child.emit("exit", null, "SIGTERM"));
                return true;
            },
        }) as unknown as ChildProcess;
    };
    return {
        speech: createSpeechProcess({ log: (message) => logged.push(message), spawn, ...deps }),
        children,
        logged,
        // Answers the first child's ask at `index`, held until now.
        release: (index: number, text: string) => {
            const child = children[0] ?? expect.unreachable();
            reply(child, child.asks[index] ?? expect.unreachable(), { text });
        },
        kinds: () => children.map(({ asks }) => asks.map((ask) => (ask.kind === "decode" ? `decode ${ask.samples.length}` : ask.kind))),
    };
};

const words = (ask: Asked): SpeechSaid => (ask.kind === "decode" ? { text: `heard ${ask.samples.length}` } : ask.kind === "push" || ask.kind === "tick" ? { heard: NOTHING_HEARD } : {});
const holdDecodes = (ask: Asked): SpeechSaid | undefined => (ask.kind === "decode" ? undefined : words(ask));
const phrase = (length: number): Float32Array => new Float32Array(length);

afterEach(() => jest.useRealTimers());

test("each phrase's text comes back to the one who asked, from one process, and a model's failure is its asker's alone", async () => {
    let changes = 0;
    const { speech, children } = speechOver((ask) => (ask.kind === "load" ? new Error("model file missing") : words(ask)), { onChange: () => (changes += 1) });
    await expect(speech.load(SPEC)).rejects.toThrow("model file missing");
    expect(speech.loaded("parakeet")).toBe(false);
    expect(await Promise.all([speech.decode(SPEC, phrase(3)), speech.decode(SPEC, phrase(5))])).toEqual(["heard 3", "heard 5"]);
    expect([children.length, speech.loaded("parakeet"), changes]).toEqual([1, true, 1]);
});

test("words to listen for go with the phrase they are listened for in, and no other", async () => {
    const { speech, children } = speechOver(words);
    await speech.decode(SPEC, phrase(3), "person", ["Teni", "Max"]);
    await speech.decode(SPEC, phrase(3));
    expect(children[0]?.asks.map((ask) => ("names" in ask ? ask.names : undefined))).toEqual([["Teni", "Max"], undefined]);
});

test("a crash fails what was in flight, says why, and the next phrase starts a fresh process", async () => {
    let hold = true;
    const { speech, children, logged } = speechOver((ask) => (hold ? undefined : words(ask)));
    const lost = speech.decode(SPEC, phrase(1));
    children[0]?.emit("exit", null, "SIGSEGV");
    await expect(lost).rejects.toThrow("the speech process was killed by SIGSEGV");
    expect(logged).toEqual(["the speech process was killed by SIGSEGV"]);
    hold = false;
    expect(await speech.decode(SPEC, phrase(1))).toBe("heard 1");
    expect(children).toHaveLength(2);
});

test("closing the process answers everyone still waiting on it", async () => {
    const { speech, children } = speechOver(holdDecodes);
    const waiting = [speech.decode(SPEC, phrase(1)), speech.decode(SPEC, phrase(2), "background")];
    speech.close();
    expect(await Promise.all(waiting.map((ask) => ask.catch((error: Error) => error.message)))).toEqual(Array.from({ length: 2 }, () => "the speech process was stopped"));
    expect(children.map(({ killed }) => killed)).toEqual([true]);
});

describe("an idle process", () => {
    const WAITS = { idleMs: 60_000, shortIdleMs: 10_000 };
    const loadedWith = async (deps: Partial<ModelProcessDeps>, answer: Parameters<typeof speechOver>[0] = words) => {
        jest.useFakeTimers();
        const over = speechOver(answer, { ...WAITS, ...deps });
        await over.speech.load(SPEC);
        return { ...over, stopped: () => over.children[0]?.killed };
    };

    // 2026-11-26: on a laptop with its memory nearly gone, a hover over the mic kept 856 MB loaded for ten minutes.
    test.each([
        ["is stopped at the full wait", undefined, 60_000],
        ["waits it out while memory has room", async () => false, 60_000],
        ["waits it out when memory cannot be read", () => Promise.reject(new Error("no cgroup here")), 60_000],
        ["is stopped after the short wait while memory is short", async () => true, 10_000],
    ])("%s", async (_name, short, after) => {
        const { speech, stopped } = await loadedWith({ short });
        await advanceTimersByTimeAsync(after - 1);
        expect([stopped(), speech.loaded("parakeet")]).toEqual([false, true]);
        await advanceTimersByTimeAsync(1);
        expect([stopped(), speech.loaded("parakeet")]).toEqual([true, false]);
    });

    test("is kept by a phrase asked while a look waits on the memory reading", async () => {
        const readings: ((short: boolean) => void)[] = [];
        const { speech, stopped, release } = await loadedWith({ short: () => new Promise<boolean>((resolve) => readings.push(resolve)) }, holdDecodes);
        await advanceTimersByTimeAsync(WAITS.shortIdleMs);
        const asked = speech.decode(SPEC, phrase(1));
        readings[0]?.(true);
        await advanceTimersByTimeAsync(0);
        expect(stopped()).toBe(false);
        release(1, "kept");
        expect(await asked).toBe("kept");
    });

    test("is kept by an open stream, whose pushes are not work, until the stream closes", async () => {
        const { speech, stopped, kinds } = await loadedWith({});
        const stream = speech.stream(VAD);
        expect(await stream.push(0, phrase(512))).toEqual(NOTHING_HEARD);
        expect(await stream.tick(512, 1024)).toEqual(NOTHING_HEARD);
        expect(speech.busy()).toBe(false);
        await advanceTimersByTimeAsync(2 * WAITS.idleMs);
        expect(stopped()).toBe(false);
        stream.close();
        await advanceTimersByTimeAsync(WAITS.idleMs);
        expect(stopped()).toBe(true);
        expect(kinds()).toEqual([["load", "open", "push", "tick", "close"]]);
        await expect(stream.push(1536, phrase(1))).rejects.toThrow("the speech stream is closed");
    });

    // 2026-12-26: a name called two minutes after the last word waited 12 to 58 seconds for the model to load again.
    test("is kept while a microphone waits for its name, memory short or not, until the last of them stops", async () => {
        const { speech, stopped } = await loadedWith({ short: async () => true });
        const [one, two] = [speech.keep(), speech.keep()];
        one();
        one();
        await advanceTimersByTimeAsync(2 * WAITS.idleMs);
        expect([stopped(), speech.listening()]).toEqual([false, true]);
        two();
        await advanceTimersByTimeAsync(WAITS.shortIdleMs);
        expect([stopped(), speech.listening()]).toEqual([true, false]);
    });
});

test("a person's phrase goes at once; a listener's waits for it, and only one listener ask is ever out", async () => {
    const { speech, kinds, release } = speechOver(holdDecodes);
    const person = speech.decode(SPEC, phrase(1));
    const first = speech.decode(SPEC, phrase(2), "background");
    const second = speech.decode(SPEC, phrase(3), "background");
    // Another phrase while the first is heard goes straight in too.
    const again = speech.decode(SPEC, phrase(4));
    expect([kinds(), speech.busy()]).toEqual([[["decode 1", "decode 4"]], true]);
    release(0, "one");
    release(1, "four");
    expect([await person, await again]).toEqual(["one", "four"]);
    await waitFor(() => expect(kinds()).toEqual([["decode 1", "decode 4", "decode 2"]]));
    release(2, "two");
    expect(await first).toBe("two");
    await waitFor(() => expect(kinds()).toEqual([["decode 1", "decode 4", "decode 2", "decode 3"]]));
    release(3, "three");
    expect(await second).toBe("three");
    expect(speech.busy()).toBe(false);
});

test("a stream whose process died is opened again in the fresh one, before its next push", async () => {
    const { speech, children, kinds } = speechOver(words);
    const stream = speech.stream(VAD);
    await stream.push(0, phrase(512));
    children[0]?.emit("exit", null, "SIGKILL");
    await stream.push(512, phrase(512));
    expect(kinds()).toEqual([
        ["open", "push"],
        ["open", "push"],
    ]);
});
