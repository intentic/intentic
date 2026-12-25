import { analyze } from "./analysis.js";
import type { DecoderLog, MarkerRecord } from "./client/decoder.js";
import { markerClock } from "./marker.js";

// Raw viewer events to a run's numbers: a wrong one here reads as a faster or slower stream than there is.

const BASE = 1_790_000_000_000;
// A marker drawn at `drawnAt` (ms after BASE) and decoded at `decodedAt`.
const marker = (frame: number, drawnAt: number, decodedAt: number): MarkerRecord => [frame, markerClock(BASE + drawnAt), BASE + decodedAt];

const analyzed = (log: Partial<DecoderLog>, firstSeen?: ReadonlyMap<number, number>, moving = true) =>
    analyze(
        {
            picture: { width: 1280, height: 880 },
            markers: [],
            decoded: [],
            received: [],
            inputs: [],
            markerErrors: 0,
            decodeErrors: 0,
            keyframes: 1,
            closed: null,
            carrier: "socket",
            peerOpenedAt: null,
            peerClosed: null,
            ...log,
        },
        { from: BASE, to: BASE + 2000 },
        { moving, firstSeen },
    );

it("times each newer picture once, inside the window, across the frame counter's wrap", () => {
    const markers = [marker(65_534, -100, -50), marker(65_535, 100, 145), marker(65_535, 100, 178), marker(1, 200, 255), marker(0, 190, 260), marker(2, 2100, 2150)];
    expect(analyzed({ markers }).latencyMs).toEqual({ n: 2, p50: 45, p99: 55, mean: 50, max: 55 });
    expect(analyzed({}).latencyMs).toEqual({ n: 0, p50: null, p99: null, mean: null, max: null });
});

it("p99 is the 99th of a hundred, a latency some frame really had", () => {
    const markers = Array.from({ length: 100 }, (_, index) => marker(index, index, index * 2 + 1));
    expect(analyzed({ markers }).latencyMs).toMatchObject({ n: 100, p50: 50, p99: 99, max: 100 });
});

it("splits the latency at the display's first sighting, never one from another lap of the counter", () => {
    const markers = [marker(1, 100, 150), marker(2, 200, 260), marker(3, 300, 350)];
    const result = analyzed({ markers }, new Map([[1, BASE + 110], [2, BASE + 205], [3, BASE + 1900]]));
    expect(result.displayMs).toMatchObject({ n: 2, p50: 5, max: 10 });
    expect(result.pipelineMs).toMatchObject({ n: 2, p50: 40, max: 55 });
});

it("counts frames, unique frames per whole second, bytes and stalls over the window", () => {
    // A new picture every 50 ms for the first second, then nothing: the last decode is at +980.
    const markers = Array.from({ length: 20 }, (_, index) => marker(index + 1, index * 50, index * 50 + 30));
    const log = { markers, decoded: markers.map(([, , at]) => at), received: [[BASE + 10, 125_000], [BASE + 1500, 125_000], [BASE + 2500, 999_999]] as const };
    expect(analyzed(log)).toMatchObject({ framesPerSec: 10, uniqueFps: { mean: 10, min: 0, p10: 0 }, mbps: 1, stalls: 1, maxGapMs: 1020 });
    // A page that does not move by itself is not judged for stalls; one that never showed anything is one long stall.
    expect(analyzed(log, undefined, false)).toMatchObject({ stalls: null, maxGapMs: null });
    expect(analyzed({})).toMatchObject({ stalls: 1, maxGapMs: 2000 });
});

it("times a keystroke to its echo, splits off the input path, and counts the misses", () => {
    const result = analyzed({
        inputs: [
            { kind: "key", at: BASE + 100, expect: 1, echoedAt: BASE + 160 },
            { kind: "key", at: BASE + 400, expect: 2, echoedAt: null },
            { kind: "paste", at: BASE + 800, expect: 10_002, echoedAt: BASE + 950 },
        ],
        // The page saw key 1 at +108 and drew it; the echo was decoded at +160.
        markers: [marker(1, 108, 160), marker(10_002, 820, 950)],
    });
    expect(result.keyMs).toMatchObject({ n: 1, p50: 60 });
    expect(result.keyInputMs).toMatchObject({ n: 1, p50: 8 });
    expect(result.pasteMs).toMatchObject({ n: 1, p50: 150 });
    expect(result.inputMissed).toBe(1);
});
