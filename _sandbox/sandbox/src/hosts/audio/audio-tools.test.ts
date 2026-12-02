import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import type { AudioSource, ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import { unstubbed } from "@intentic/testing";
import { z } from "zod";
import { sdkServerDoor } from "../../runtimes/daemon-tools/sdk-door.js";
import { AudioRefused } from "./audio-broker.js";
import { type AudioToolDeps, audioDevicesOf, createAudioServer } from "./audio-tools.js";
import type { ListenBy, ListeningSessions } from "./listening.js";

// The `audio` tools as the model meets them: called by name through the server's own registry, answered in text, a
// refusal saying which switch to ask the owner for and how.

const AnswerSchema = z.object({ result: z.object({ content: z.array(z.object({ text: z.string() })), isError: z.boolean().optional() }) });

const call = async (deps: AudioToolDeps, name: string, args: Record<string, unknown>): Promise<{ readonly text: string; readonly error: boolean }> => {
    const answer = AnswerSchema.parse(await sdkServerDoor(createAudioServer(deps)).handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
    return { text: answer.result.content.map((part) => part.text).join("\n"), error: answer.result.isError === true };
};

const source = (over: Partial<AudioSource> & Pick<AudioSource, "ref" | "device" | "source" | "kind">): AudioSource => ({
    label: over.ref,
    available: true,
    granted: true,
    live: false,
    readers: 0,
    ...over,
});

const SESSION: ListeningSession = {
    id: "listen-a1",
    source: "rog:output",
    label: "Speakers",
    state: "starting",
    startedAt: "2026-12-01T12:00:00.000Z",
    diarize: false,
    transcriptPath: `${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/listen-a1/transcript.jsonl`,
    segments: 0,
    endsAt: "2026-12-01T16:00:00.000Z",
};

const depsWith = (listening: Partial<Pick<ListeningSessions, "start" | "stop" | "list" | "read">>, devices: readonly string[] = ["rog"]): AudioToolDeps => ({
    sources: async () => [
        source({ ref: "rog:output", device: "rog", source: "output", kind: "output", pulseSource: "rog.output", live: true, readers: 1 }),
        source({ ref: "rog:mic", device: "rog", source: "mic", kind: "mic", granted: false, available: false, reason: 'Turn on "Hear its microphone" on rog\'s card to let this sandbox hear it.' }),
        source({ ref: "omen:output", device: "omen", source: "output", kind: "output" }),
        source({
            ref: "rog:mic:microphone-array-3f2a1c",
            device: "rog",
            source: "mic:microphone-array-3f2a1c",
            kind: "mic",
            label: "Microphone Array",
            endpoint: "microphone-array-3f2a1c",
            isDefault: true,
            granted: false,
            available: false,
            reason: 'Turn on "Hear its microphone" on rog\'s card to let this sandbox hear it.',
        }),
    ],
    listening: unstubbed<AudioToolDeps["listening"]>("listening", listening),
    devices,
    conversationId: "keen-otter-a1b2",
});

test("sources lists only the computers this turn may hear, and for one not granted the switch to ask for", async () => {
    const { text } = await call(depsWith({}), "sources", {});
    expect(text.split("\n")).toEqual([
        "rog:output — rog:output: granted, heard now by 1 reader(s), PulseAudio source `rog.output`",
        'rog:mic — rog:mic: not granted. Turn on "Hear its microphone" on rog\'s card to let this sandbox hear it. To ask the owner: `capabilities request rog --set hearMic=on --why "…"`. A switch they turned off is their decision: do not route around it.',
        'rog:mic:microphone-array-3f2a1c — Microphone Array (the default now): not granted. Turn on "Hear its microphone" on rog\'s card to let this sandbox hear it. To ask the owner: `capabilities request rog --set hearMic=on --why "…"`. A switch they turned off is their decision: do not route around it.',
    ]);
});

test("a source whose switch is off is refused in the card's words, with the request that asks for it", async () => {
    const refusal = new AudioRefused(403, 'Turn on "Hear what this computer plays" on rog\'s card to let this sandbox hear it.');
    const answer = await call(
        depsWith({
            start: async () => {
                throw refusal;
            },
        }),
        "listen",
        { source: "rog:app:4120" },
    );
    expect(answer.error).toBe(true);
    expect(answer.text).toContain('Turn on "Hear what this computer plays"');
    expect(answer.text).toContain('`capabilities request rog --set hearOutput=on --why "…"`');
});

test("listen starts a session for this conversation on a computer it may hear, and refuses one it may not", async () => {
    const started: ListenBy[] = [];
    const deps = depsWith({
        start: async (_input, by) => {
            started.push(by);
            return SESSION;
        },
    });
    const answer = await call(deps, "listen", { source: "rog:output", wakeOn: "hey claude" });
    expect(answer.error).toBe(false);
    expect(answer.text).toContain("listen-a1 — rog:output (Speakers): starting");
    expect(answer.text).toContain(`transcript: ${WORKSPACE_ROOT}/${STATE_DIR}/records/listening/listen-a1/transcript.jsonl`);
    expect(started).toEqual([{ conversationId: "keen-otter-a1b2", actor: { kind: "agent", conversationId: "keen-otter-a1b2" } }]);
    const away = await call(deps, "listen", { source: "omen:output" });
    expect(away).toEqual({ text: '"omen" is not among the computers this conversation may hear (rog).', error: true });
    expect(started).toHaveLength(1);
});

test("transcript answers the segments, the guess still going on, and where to read on", async () => {
    const deps = depsWith({
        read: async () => ({
            session: { ...SESSION, state: "listening", segments: 2 },
            segments: [
                { type: "segment", id: 4, final: true, start: "2026-12-01T12:00:01.000Z", end: "2026-12-01T12:00:03.000Z", text: "good morning", speaker: "S1" },
                { type: "segment", id: 5, final: true, start: "2026-12-01T12:00:04.000Z", end: "2026-12-01T12:00:05.000Z", text: "hi" },
            ],
            partial: { type: "segment", id: 6, final: false, start: "2026-12-01T12:00:06.000Z", end: "2026-12-01T12:00:07.000Z", text: "and then" },
            more: false,
        }),
    });
    const { text } = await call(deps, "transcript", { id: "listen-a1", after: 3, partial: true });
    expect(text.split("\n").slice(2)).toEqual(["#4 [12:00:01–12:00:03] S1: good morning", "#5 [12:00:04–12:00:05] hi", "(still speaking) #6 [12:00:06–12:00:07] and then", "Nothing more yet: read on with after: 5."]);
});

test("the server is offered only over granted computers whose agent says it can be heard", () => {
    const facts = new Map([
        ["rog", { features: ["remote", "audio"] }],
        ["omen", { features: ["remote"] }],
    ]);
    expect(audioDevicesOf(["rog", "omen", "marta"], (device) => facts.get(device))).toEqual(["rog"]);
});
