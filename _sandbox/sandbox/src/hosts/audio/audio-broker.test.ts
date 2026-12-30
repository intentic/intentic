import { AudioRefused } from "./audio-broker.js";
import { pulseSourceName } from "./audio-listing.js";
import type { AudioItem } from "./audio-reader.js";
import { VECTOR_WALL_MS } from "../remote/device-frames.testing.js";
import { BACKOFF_MS, FIRST_TRIES } from "../remote/sensor-stream.js";
import { readUntil } from "../remote/sensor-stream.testing.js";
import { brokerHarness, helloOf, packetAt, tickAt } from "./audio-broker.testing.js";

// The broker over a scripted remoted: one device stream per source shared by its readers, each reader's own bounded
// queue and format, silence filled in real time, reconnects with a gap, and the switch's word ending everything. The
// stream's life here is the camera's too (remote/sensor-stream.ts).

const pcmOf = (items: readonly AudioItem[]): { readonly wallMs: number; readonly length: number; readonly first: number }[] =>
    items.flatMap((item) => (item.type === "pcm" ? [{ wallMs: item.wallMs, length: item.pcm.length, first: item.pcm[0] ?? -1 }] : []));

describe("readers share one device stream", () => {
    test("two readers of a source open it once, each decoded at its own rate and channels in the computer's wall time", async () => {
        const { broker, remoted } = brokerHarness();
        const speech = await broker.open("rog:output", { rate: 16_000, channels: 1, by: { conversationId: "conv-a", label: "a" } });
        const hifi = await broker.open("rog:output", { rate: 48_000, channels: 2, by: { label: "host-audio" } });
        const stream = await remoted.openedCount(1);
        expect(stream.ask).toMatchObject({ source: "output", channels: 1 });
        stream.push(helloOf(), packetAt(1), packetAt(2));
        const expected = [
            { wallMs: VECTOR_WALL_MS + 20, length: 320, first: 1 },
            { wallMs: VECTOR_WALL_MS + 40, length: 320, first: 2 },
        ];
        expect(await readUntil(speech.next, (item) => item.type === "pcm" && item.pcm[0] === 2)).toEqual([
            { type: "start", label: "Speakers", channels: 1 },
            ...expected.map(({ wallMs, length, first }) => ({ type: "pcm" as const, wallMs, pcm: new Int16Array(length).fill(first) })),
        ]);
        expect(pcmOf(await readUntil(hifi.next, (item) => item.type === "pcm" && item.pcm[0] === 2))).toEqual(expected.map((chunk) => ({ ...chunk, length: 1920 })));
        expect(remoted.opened).toHaveLength(1);
        expect(broker.streams()).toEqual([{ ref: "rog:output", live: true, readers: 2, since: 1_000_000, conversations: ["conv-a"] }]);
    });

    test("a reader that falls behind loses its oldest sound, reads one overrun gap for it, and holds up no one else", async () => {
        const { broker, remoted } = brokerHarness();
        const slow = await broker.open("rog:output", { queueMs: 100, silence: "skip" });
        const keeping = await broker.open("rog:output", { queueMs: 10_000, silence: "skip" });
        const stream = await remoted.openedCount(1);
        stream.push(helloOf(), ...Array.from({ length: 20 }, (_unused, index) => packetAt(index + 1)));
        const last = (item: AudioItem): boolean => item.type === "pcm" && item.pcm[0] === 20;
        // Read to the end first: every packet has then reached both queues, the slow one unread.
        expect(pcmOf(await readUntil(keeping.next, last))).toHaveLength(20);
        const behind = await readUntil(slow.next, last);
        // Packets 1-15 went (20 ms each, from 20 ms to 320 ms); the newest five are kept.
        expect(behind.filter((item) => item.type === "gap")).toEqual([{ type: "gap", fromMs: VECTOR_WALL_MS + 20, toMs: VECTOR_WALL_MS + 320, reason: "overrun" }]);
        expect(pcmOf(behind).map((chunk) => chunk.first)).toEqual([16, 17, 18, 19, 20]);
    });

    test("silence the computer did not send is filled with zeros up to each packet and tick, and skipped when asked", async () => {
        const { broker, remoted } = brokerHarness();
        const filled = await broker.open("rog:mic", { rate: 8_000 });
        const skipped = await broker.open("rog:mic", { rate: 8_000, silence: "skip" });
        const stream = await remoted.openedCount(1);
        stream.push(helloOf(), packetAt(1, 0), packetAt(2, 100), tickAt(1_120));
        const done = (item: AudioItem): boolean => item.type === "tick";
        // 20 ms of packet 1, 80 ms of zeros, packet 2 ending at 120 ms, then a second of zeros to the tick.
        expect(pcmOf(await readUntil(filled.next, done))).toEqual([
            { wallMs: VECTOR_WALL_MS, length: 160, first: 1 },
            { wallMs: VECTOR_WALL_MS + 20, length: 640, first: 0 },
            { wallMs: VECTOR_WALL_MS + 100, length: 160, first: 2 },
            { wallMs: VECTOR_WALL_MS + 120, length: 8_000, first: 0 },
        ]);
        expect(pcmOf(await readUntil(skipped.next, done)).map((chunk) => chunk.first)).toEqual([1, 2]);
    });
});

describe("a device stream's life", () => {
    test("the last reader closing closes it on the computer at once, releases the hold, and is audited with no sound", async () => {
        const { broker, remoted, holds, audit, setNow } = brokerHarness();
        const first = await broker.open("rog:output", { by: { conversationId: "conv-a", label: "agent" } });
        const second = await broker.open("rog:output", { by: { conversationId: "conv-b", label: "agent" } });
        const stream = await remoted.openedCount(1);
        stream.push(helloOf());
        await readUntil(first.next, (item) => item.type === "start");
        first.close();
        expect(stream.aborted()).toBe(false);
        setNow(1_045_000);
        second.close();
        expect(stream.aborted()).toBe(true);
        expect(holds).toEqual([{ device: "rog", ups: 1, released: true }]);
        expect(broker.streams()).toEqual([]);
        expect(await first.next()).toEqual({ type: "end", reason: "closed" });
        expect(audit.map(({ actor, action, target, details }) => ({ actor, action, target, details }))).toEqual([
            { actor: { kind: "agent", conversationId: "conv-a" }, action: "device.audio.stream.open", target: "rog:output", details: { source: "rog:output", label: "Speakers", conversations: ["conv-a", "conv-b"] } },
            {
                actor: { kind: "system", reason: "the sandbox's audio broker" },
                action: "device.audio.stream.close",
                target: "rog:output",
                details: { source: "rog:output", durationMs: 45_000, reason: "closed", conversations: ["conv-a", "conv-b"] },
            },
        ]);
    });

    test("a dropped stream is opened again after a backoff, and its readers read reconnecting, then a gap for the hole", async () => {
        const { broker, remoted, waits, releaseWait, holds } = brokerHarness();
        const reader = await broker.open("rog:output", { silence: "skip" });
        const first = await remoted.openedCount(1);
        first.push(helloOf(), packetAt(1, 0));
        await readUntil(reader.next, (item) => item.type === "pcm");
        first.cut();
        expect(await readUntil(reader.next, (item) => item.type === "reconnecting")).toEqual([{ type: "reconnecting", wallMs: 1_000_000, reason: "the stream from the computer dropped" }]);
        expect(waits).toEqual([BACKOFF_MS[0]]);
        releaseWait();
        const second = await remoted.openedCount(2);
        // The new connection's clock: the same computer, read again.
        second.push(helloOf({ clock: { monoNs: "1000000000", wallMs: VECTOR_WALL_MS + 3_000 } }), packetAt(2, 0));
        expect(await readUntil(reader.next, (item) => item.type === "pcm")).toEqual([
            { type: "gap", fromMs: VECTOR_WALL_MS + 20, toMs: VECTOR_WALL_MS + 3_000, reason: "reconnecting" },
            { type: "pcm", wallMs: VECTOR_WALL_MS + 3_000, pcm: new Int16Array(320).fill(2) },
        ]);
        expect(holds.map((hold) => hold.ups)).toEqual([2]);
    });

    test("the switch going off ends every reader as revoked and closes the stream", async () => {
        const { broker, remoted, holds } = brokerHarness();
        const readers = [await broker.open("rog:output"), await broker.open("rog:output")];
        const stream = await remoted.openedCount(1);
        stream.push(helloOf(), { type: "end", reason: "revoked" });
        for (const reader of readers) {
            const items = await readUntil(reader.next, (item) => item.type === "end");
            expect(items.at(-1)).toEqual({ type: "end", reason: "revoked", message: `the switch that lets this sandbox hear "rog" was turned off` });
            expect(await reader.next()).toBeUndefined();
        }
        expect(holds[0]?.released).toBe(true);
        expect(broker.streams()).toEqual([]);
    });

    test("pause and resume reach the readers, and nothing is filled across the pause", async () => {
        const { broker, remoted } = brokerHarness();
        const reader = await broker.open("rog:output", { rate: 8_000 });
        const stream = await remoted.openedCount(1);
        stream.push(helloOf(), packetAt(1, 0), { type: "event", event: { kind: "paused" } }, { type: "event", event: { kind: "resumed" } }, packetAt(2, 5_000));
        const items = await readUntil(reader.next, (item) => item.type === "pcm" && item.pcm[0] === 2);
        expect(items.map((item) => item.type)).toEqual(["start", "pcm", "paused", "resumed", "pcm"]);
    });

    test("a computer that refuses the stream for its switch ends the reader saying which switch, in the card's words", async () => {
        const { broker, remoted } = brokerHarness();
        remoted.refuseNext({ ok: false, status: 403, error: "hearMic is off", switch: "hearMic" });
        const reader = await broker.open("rog:mic");
        expect(await readUntil(reader.next, (item) => item.type === "end")).toEqual([
            { type: "end", reason: "refused", message: `Turn on "Hear its microphone" on rog's card to let this sandbox hear it.` },
        ]);
    });

    test("a stream never heard stops trying after a few failures, saying the last one", async () => {
        const { broker, waits, releaseWait } = brokerHarness({ upFails: () => "the computer is asleep" });
        const reader = await broker.open("rog:output");
        for (let attempt = 1; attempt < FIRST_TRIES; attempt += 1) {
            await readUntil(reader.next, (item) => item.type === "reconnecting");
            releaseWait();
        }
        expect((await readUntil(reader.next, (item) => item.type === "end")).at(-1)).toEqual({ type: "end", reason: "error", message: "the computer is asleep" });
        expect(waits).toEqual([BACKOFF_MS[1], BACKOFF_MS[2]]);
    });
});

describe("opening is refused at once, before anything is asked of the computer", () => {
    const { broker, remoted, holds } = brokerHarness({
        devices: ["rog", "omen"],
        refusal: (device) => (device === "omen" ? `"omen" is asleep` : undefined),
        hears: { hearOutput: false, hearMic: true },
    });
    const outputOff = `Turn on "Hear what this computer plays" on rog's card to let this sandbox hear it.`;

    test.each([
        ["a name that is not a source", "rog", 400, "is not a source"],
        ["an endpoint that is not one", "rog:mic:Microphone", 400, "is not a source"],
        ["a computer not connected", "z440:output", 404, `"z440"`],
        ["one asleep", "omen:mic", 409, `"omen" is asleep`],
        ["the output's switch off", "rog:output", 403, outputOff],
        ["a program, under the output's switch", "rog:app:4120", 403, outputOff],
        ["one output, under the same switch", "rog:output:headphones-realtek-r-audio-6ec75a", 403, outputOff],
    ])("%s", async (_what, ref, status, message) => {
        const refused = await broker.open(ref).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(AudioRefused);
        expect(refused).toMatchObject({ status, message: expect.stringContaining(message) });
        expect([remoted.opened.length, holds.length]).toEqual([0, 0]);
    });

    test("a rate no decoder serves", async () => {
        await expect(broker.open("rog:mic", { rate: 44_100 })).rejects.toMatchObject({ status: 400 });
    });
});

test("a stream of one endpoint asks the computer for that endpoint alone, and ends lost when it is removed", async () => {
    const { broker, remoted } = brokerHarness();
    const reader = await broker.open("rog:mic:microphone-array-3f2a1c");
    const stream = await remoted.openedCount(1);
    expect(stream.ask.source).toBe("mic:microphone-array-3f2a1c");
    stream.push(helloOf(), { type: "end", reason: "lost", message: "the device was removed" });
    expect((await readUntil(reader.next, (item) => item.type === "end")).at(-1)).toEqual({ type: "end", reason: "lost", message: "the device was removed" });
    expect(broker.streams()).toEqual([]);
});

test("the listing names every device's sources, granted or not, from remoted where it answers and from the card where not", async () => {
    const { broker, remoted } = brokerHarness({
        devices: ["rog", "omen", "rog::wsl:archlinux"],
        refusal: (device) => (device === "omen" ? `"omen" is not connected right now` : undefined),
        hears: { hearOutput: true, hearMic: false },
    });
    const micOff = `Turn on "Hear its microphone" on rog's card to let this sandbox hear it.`;
    const array = "microphone-array-realtek-r-audio-3f2a1c";
    remoted.list([
        { id: "output", kind: "output", label: "Speakers", available: true, granted: true, listeners: 0 },
        { id: "mic", kind: "mic", label: "Microphone", available: true, granted: false, listeners: 0 },
        { id: `mic:${array}`, kind: "mic", label: "Microphone Array", endpoint: array, isDefault: true, available: true, granted: false, listeners: 0 },
        { id: "app:4120", kind: "app", label: "Teams", pid: 4120, process: "Teams.exe", available: true, granted: true, listeners: 0 },
    ]);
    broker.usePulse(pulseSourceName);
    const reader = await broker.open("rog:app:4120");
    (await remoted.openedCount(1)).push(helloOf({ source: "app:4120" }));
    await readUntil(reader.next, (item) => item.type === "start");
    const listed = await broker.sources();
    expect(listed.map(({ ref, granted, reason, pulseSource, live, readers }) => [ref, granted, reason, pulseSource, live, readers])).toEqual([
        ["omen:output", false, `"omen" is not connected right now`, undefined, false, 0],
        ["omen:mic", false, `"omen" is not connected right now`, undefined, false, 0],
        ["rog:output", true, undefined, "rog.output", false, 0],
        ["rog:mic", false, micOff, undefined, false, 0],
        [`rog:mic:${array}`, false, micOff, undefined, false, 0],
        ["rog:app:4120", true, undefined, "rog.app-4120", true, 1],
    ]);
    expect(listed.at(-1)).toMatchObject({ kind: "app", pid: 4120, process: "Teams.exe" });
    remoted.list(undefined);
    expect(
        (await broker.sources())
            .filter((source) => source.device === "rog")
            .map(({ ref, granted, available, reason }) => [ref, granted, available, reason]),
    ).toEqual([
        // Openable though the computer has not been asked: opening is what raises its uplink, and the editor and the agents'
        // tools only open what is available.
        ["rog:output", true, true, undefined],
        ["rog:mic", false, false, micOff],
    ]);
});
