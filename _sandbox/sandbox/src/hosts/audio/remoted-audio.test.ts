import { sourcesOf, streamPath } from "./remoted-audio.js";

const MIC_ARRAY = "mic:microphone-array-realtek-r-audio-3f2a1c";

// remoted's audio listing and stream ask, read and written as the contract has them (schemas/device-audio.ts); the
// streams themselves run against a fake remoted on a socket in remoted-audio.integration.test.ts.

test("the listing keeps each source it can read, drops unknown fields, and leaves out one it cannot", () => {
    const body = JSON.stringify({
        sources: [
            { id: "output", kind: "output", label: "Speakers (Realtek)", available: true, granted: true, listeners: 0, loudness: -20 },
            { id: "mic", kind: "mic", label: "Microphone", available: false, granted: false, reason: "no microphone", listeners: 0 },
            { id: "app:4120", kind: "app", label: "Teams", pid: 4120, process: "Teams.exe", available: true, granted: true, listeners: 1 },
            { id: "bluetooth:1", kind: "bluetooth", label: "Headset", available: true, granted: true, listeners: 0 },
            { id: MIC_ARRAY, kind: "mic", label: "Microphone Array (Realtek(R) Audio)", endpoint: "microphone-array-realtek-r-audio-3f2a1c", isDefault: false, available: true, granted: true, listeners: 0 },
            { id: "mic:Not-An-Endpoint", kind: "mic", label: "Odd", available: true, granted: true, listeners: 0 },
        ],
        extra: true,
    });
    expect(sourcesOf(body)).toEqual([
        { id: "output", kind: "output", label: "Speakers (Realtek)", available: true, granted: true, listeners: 0 },
        { id: "mic", kind: "mic", label: "Microphone", available: false, granted: false, reason: "no microphone", listeners: 0 },
        { id: "app:4120", kind: "app", label: "Teams", pid: 4120, process: "Teams.exe", available: true, granted: true, listeners: 1 },
        { id: MIC_ARRAY, kind: "mic", label: "Microphone Array (Realtek(R) Audio)", endpoint: "microphone-array-realtek-r-audio-3f2a1c", isDefault: false, available: true, granted: true, listeners: 0 },
    ]);
    expect(sourcesOf("not json")).toBeUndefined();
});

// remoted reads the query's values as given (`http::param`, no percent-decoding): `app%3A4120` is no such source there
// and `11%2C12` no list of process ids, so the values go as the contract writes them.
test("the stream's path carries the source, the channels and the processes left out, unescaped as remoted reads them", () => {
    expect(streamPath({ source: "app:4120" })).toBe("/audio/stream?source=app:4120");
    expect(streamPath({ source: "output", channels: 1, exclude: [11, 12] })).toBe("/audio/stream?source=output&channels=1&exclude=11,12");
    expect(streamPath({ source: "mic", exclude: [] })).toBe("/audio/stream?source=mic");
    expect(streamPath({ source: MIC_ARRAY, channels: 2 })).toBe(`/audio/stream?source=${MIC_ARRAY}&channels=2`);
});
