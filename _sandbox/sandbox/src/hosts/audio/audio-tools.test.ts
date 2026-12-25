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
    const askForMic = '`capabilities request rog --set hearMic=on --why "…"`';
    expect(text.split("\n")).toEqual([
        expect.stringMatching(/^rog:output .*: granted.*`rog.output`/u),
        expect.stringContaining(askForMic),
        expect.stringMatching(/^rog:mic:microphone-array-3f2a1c .*not granted/u),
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
    expect(answer.text).toContain("listen-a1");
    expect(answer.text).toContain(SESSION.transcriptPath);
    expect(started).toEqual([{ conversationId: "keen-otter-a1b2", actor: { kind: "agent", conversationId: "keen-otter-a1b2" } }]);
    const away = await call(deps, "listen", { source: "omen:output" });
    expect(away).toEqual({ text: expect.stringContaining('"omen" is not among the computers'), error: true });
    expect(started).toHaveLength(1);
});

test("the server is offered only over granted computers whose agent says it can be heard", () => {
    const facts = new Map([
        ["rog", { features: ["remote", "audio"] }],
        ["omen", { features: ["remote"] }],
    ]);
    expect(audioDevicesOf(["rog", "omen", "marta"], (device) => facts.get(device))).toEqual(["rog"]);
});
