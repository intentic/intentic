import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AudioSettingsSchema, type ListeningSession, type TranscriptEvent, TranscriptEventSchema } from "@intentic/sandbox-contract/schemas/audio";
import { profileOf } from "@intentic/sandbox-contract/schemas/agent";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { waitFor } from "@intentic/testing/bun";
import { AudioRefused } from "./audio-broker.js";
import { createListeningSessions, type ListeningSessions } from "./listening.js";
import { listeningFiles } from "./listening-store.js";
import { fakeBroker, fakeListeners } from "./listening.testing.js";
import { fakeTurns } from "../../seams/turn-starter.testing.js";
import { phraseMatcher, WAKE_EVERY_MS, type WakeAsk, wakeConversation } from "./listening-wake.js";

/* Listening sessions over a fake broker and a fake speech listener, writing their real files into a temp workspace: the
   transcript as it is heard, a reconnect's gap, the switch going off, the time limit, a session a crash left running,
   the wake phrase and its cooldown, and a recording kept or removed as the owner's setting says. */

const START_MS = Date.parse("2026-12-01T12:00:00.000Z");
const CONVERSATION = "keen-otter-a1b2";
const MEMBER = { kind: "member", email: "owner@example.com", role: "owner" } as const;

interface Timer {
    readonly at: number;
    readonly run: () => void;
    live: boolean;
}

let root: string;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "listening-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const harness = (settings: Partial<Record<"maxListenMinutes" | "keepRecordingsDays", number>> = {}) => {
    const source = fakeBroker();
    const listeners = fakeListeners();
    const files = listeningFiles(root);
    const audit: AuditEvent[] = [];
    const wakes: WakeAsk[] = [];
    const timers: Timer[] = [];
    let now = START_MS;
    const sessions: ListeningSessions = createListeningSessions({
        broker: source.broker,
        listener: listeners.make,
        settings: async () => AudioSettingsSchema.parse(settings),
        files,
        audit: (event) => audit.push(event),
        logger: { info: () => undefined, warn: () => undefined },
        now: () => now,
        timer: (ms, run) => {
            const timer: Timer = { at: now + ms, run, live: true };
            timers.push(timer);
            return () => {
                timer.live = false;
            };
        },
    });
    sessions.useWake(async (ask) => {
        wakes.push(ask);
        return "continued the conversation";
    });
    return {
        sessions,
        source,
        listeners,
        files,
        audit,
        wakes,
        // Moves the clock, running every timer that falls due.
        advance: (ms: number) => {
            now += ms;
            for (const timer of timers.filter((due) => due.live && due.at <= now)) {
                timer.live = false;
                timer.run();
            }
        },
    };
};

const transcript = async (session: ListeningSession): Promise<TranscriptEvent[]> =>
    (await readFile(session.transcriptPath, "utf8"))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => TranscriptEventSchema.parse(JSON.parse(line)));

const segment = (id: number, text: string, final = true) => ({
    id,
    final,
    start: new Date(START_MS + id * 2_000).toISOString(),
    end: new Date(START_MS + id * 2_000 + 1_500).toISOString(),
    text,
});

// Until the session's state is as wanted: its file and listing are written in the background of the reader's items.
const settled = (sessions: ListeningSessions, id: string, wanted: (session: ListeningSession) => boolean): Promise<ListeningSession> =>
    waitFor(
        async () => {
            const session = await sessions.get(id);
            if (session === undefined || !wanted(session)) {
                throw new Error(`session ${id} never settled: ${JSON.stringify(session)}`);
            }
            return session;
        },
        // A hang bound, far above the few file writes a change takes.
        { timeout: 10_000, interval: 5 },
    );

describe("a session transcribes a source into its file", () => {
    test("sound and ticks reach the listener; finals are written, partials only answered", async () => {
        const { sessions, source, listeners, audit } = harness();
        const session = await sessions.start({ source: "rog:output", language: "en" }, { conversationId: CONVERSATION, actor: MEMBER });
        expect(session).toMatchObject({ source: "rog:output", label: "What rog plays", state: "starting", conversationId: CONVERSATION, engine: "parakeet", segments: 0 });
        expect(session.transcriptPath).toBe(join(root, ".intentic/records/listening", session.id, "transcript.jsonl"));
        const [reader] = source.opened;
        expect(reader?.options).toMatchObject({ rate: 16_000, channels: 1, silence: "skip", by: { conversationId: CONVERSATION, label: "a listening session" } });
        reader?.push({ type: "start", label: "Speakers (Realtek)", channels: 2 }, { type: "pcm", pcm: Int16Array.from([16_384, -32_768]), wallMs: START_MS }, { type: "tick", wallMs: START_MS + 1_000 });
        expect(await settled(sessions, session.id, (now) => now.state === "listening")).toMatchObject({ label: "Speakers (Realtek)" });
        const [listener] = listeners.made;
        expect(listener?.pushed).toEqual([{ samples: 2, wallMs: START_MS, peak: 1 }]);
        expect(listener?.ticks).toEqual([START_MS + 1_000]);
        expect(listener?.options).toMatchObject({ engine: "parakeet", language: "en", diarize: false });

        listener?.say(segment(0, "hello there"));
        listener?.say(segment(1, "and still go", false));
        await settled(sessions, session.id, (now) => now.segments === 1);
        expect(await sessions.read(session.id, { partial: true })).toMatchObject({ segments: [segment(0, "hello there")], partial: segment(1, "and still go", false), more: false });
        expect(await sessions.read(session.id, { after: 0 })).toMatchObject({ segments: [] });

        const stopped = await sessions.stop(session.id, "asked", MEMBER);
        expect(stopped).toMatchObject({ state: "stopped", stopReason: "asked", segments: 1 });
        expect(reader?.closed()).toBe(true);
        expect(listener?.flushes()).toBe(1);
        expect(listener?.closed()).toBe(true);
        expect((await transcript(session)).map((event) => event.type)).toEqual(["started", "segment", "stopped"]);
        expect(audit.map((event) => [event.action, event.actor.kind, event.details?.["recorded"]])).toEqual([
            ["audio.listen.start", "member", false],
            ["audio.listen.stop", "member", false],
        ]);
        expect(await sessions.list()).toEqual(stopped === undefined ? [] : [stopped]);
        expect(stopped?.id).toBe(session.id);
    });

    test("a refused source starts nothing and writes nothing", async () => {
        const { sessions, source, audit } = harness();
        source.refuse("rog:mic", new AudioRefused(403, 'Turn on "Hear its microphone" on rog\'s card to let this sandbox hear it.'));
        await expect(sessions.start({ source: "rog:mic" }, { actor: MEMBER })).rejects.toThrow("Hear its microphone");
        expect(await sessions.list()).toEqual([]);
        expect(audit).toEqual([]);
    });

    test("a second session on the same source is refused, naming the first, even while the first is still opening", async () => {
        const { sessions } = harness();
        const opening = sessions.start({ source: "rog:output" }, { actor: MEMBER });
        await expect(sessions.start({ source: "rog:output" }, { actor: MEMBER })).rejects.toThrow("starting already");
        const first = await opening;
        await expect(sessions.start({ source: "rog:output" }, { actor: MEMBER })).rejects.toThrow(first.id);
    });

    test("a read waits for the next final segment", async () => {
        const { sessions, listeners } = harness();
        const session = await sessions.start({ source: "rog:output" }, { actor: MEMBER });
        const waiting = sessions.read(session.id, { wait: 30 });
        listeners.made[0]?.say(segment(0, "late words"));
        expect(await waiting).toMatchObject({ segments: [segment(0, "late words")] });
    });
});

describe("what the stream says becomes the transcript's gaps", () => {
    test("a reconnect is a gap, and the session listens again once sound is back", async () => {
        const { sessions, source, listeners } = harness();
        const session = await sessions.start({ source: "rog:output" }, { actor: MEMBER });
        const reader = source.opened[0];
        reader?.push({ type: "start", label: "Speakers", channels: 1 }, { type: "reconnecting", wallMs: START_MS + 5_000, reason: "the stream dropped" });
        await settled(sessions, session.id, (now) => now.state === "reconnecting");
        reader?.push({ type: "gap", fromMs: START_MS + 5_000, toMs: START_MS + 7_000, reason: "reconnecting" });
        await settled(sessions, session.id, (now) => now.state === "listening");
        listeners.made[0]?.fail({ kind: "overrun", recoverable: true, droppedMs: 500, start: new Date(START_MS + 8_000).toISOString(), end: new Date(START_MS + 8_500).toISOString(), message: "fell behind" });
        await sessions.stop(session.id, "asked");
        expect((await transcript(session)).filter((event) => event.type === "gap")).toEqual([
            { type: "gap", start: "2026-12-01T12:00:05.000Z", end: "2026-12-01T12:00:07.000Z", reason: "reconnecting" },
            { type: "gap", start: "2026-12-01T12:00:08.000Z", end: "2026-12-01T12:00:08.500Z", reason: "overrun" },
        ]);
    });
});

describe("a session stops by itself", () => {
    test("the source's switch going off stops it as revoked", async () => {
        const { sessions, source, audit } = harness();
        const session = await sessions.start({ source: "rog:output" }, { actor: MEMBER });
        source.opened[0]?.end("revoked", 'Turn on "Hear what this computer plays" on rog\'s card to let this sandbox hear it.');
        const stopped = await settled(sessions, session.id, (now) => now.state === "stopped");
        expect(stopped.stopReason).toBe("revoked");
        expect((await transcript(session)).at(-1)).toMatchObject({ type: "stopped", reason: "revoked", message: expect.stringContaining("Hear what this computer plays") });
        expect(audit.at(-1)).toMatchObject({ action: "audio.listen.stop", actor: { kind: "system" }, details: { reason: "revoked" } });
    });

    test("its time limit is the shorter of what it asked and the owner's setting", async () => {
        const { sessions, advance } = harness({ maxListenMinutes: 30 });
        const session = await sessions.start({ source: "rog:output", maxMinutes: 120 }, { actor: MEMBER });
        expect(session.endsAt).toBe("2026-12-01T12:30:00.000Z");
        advance(29 * 60_000);
        expect((await sessions.get(session.id))?.state).toBe("starting");
        advance(60_000);
        expect(await settled(sessions, session.id, (now) => now.state === "stopped")).toMatchObject({ stopReason: "time-limit", stoppedAt: "2026-12-01T12:30:00.000Z" });
    });

    test("transcription failing for good stops it as an error", async () => {
        const { sessions, listeners } = harness();
        const session = await sessions.start({ source: "rog:output" }, { actor: MEMBER });
        listeners.made[0]?.fail({ kind: "failed", recoverable: false, message: "the listener could not start: no model" });
        expect(await settled(sessions, session.id, (now) => now.state === "stopped")).toMatchObject({ stopReason: "error" });
    });
});

describe("nothing survives a restart", () => {
    test("a session a previous daemon left running is stopped at boot, with a note why", async () => {
        const before = harness();
        const session = await before.sessions.start({ source: "rog:output" }, { actor: MEMBER });
        before.listeners.made[0]?.say(segment(0, "said before the crash"));
        await settled(before.sessions, session.id, (now) => now.segments === 1);
        const after = harness();
        expect(await after.sessions.recover()).toEqual([session.id]);
        expect(await after.sessions.get(session.id)).toMatchObject({ state: "stopped", stopReason: "error", segments: 1 });
        expect((await transcript(session)).at(-1)).toMatchObject({ type: "stopped", reason: "error", message: expect.stringContaining("restarted") });
        expect(after.audit).toMatchObject([{ action: "audio.listen.stop", actor: { kind: "system", reason: "daemon restart" } }]);
        expect(await after.sessions.recover()).toEqual([]);
    });
});

describe("wakeOn continues the conversation that started the session", () => {
    test("the phrase wakes it with the segment and the two before, once per cooldown", async () => {
        const { sessions, listeners, wakes, advance } = harness();
        const session = await sessions.start({ source: "rog:mic", wakeOn: "hey  Claude" }, { conversationId: CONVERSATION, actor: MEMBER });
        const listener = listeners.made[0];
        listener?.say(segment(0, "first line"));
        listener?.say(segment(1, "second line"));
        listener?.say(segment(2, "third line"));
        listener?.say(segment(3, "Hey, claude: what time is it?"));
        expect(wakes).toHaveLength(1);
        expect(wakes[0]).toMatchObject({ conversationId: CONVERSATION, outside: "audio:rog:mic", messageId: `${session.id}-wake-3` });
        expect(wakes[0]?.prompt).toContain("second line");
        expect(wakes[0]?.prompt).toContain("Hey, claude: what time is it?");
        expect(wakes[0]?.prompt).not.toContain("first line");
        listener?.say(segment(4, "hey claude again"));
        expect(wakes).toHaveLength(1);
        advance(WAKE_EVERY_MS);
        listener?.say(segment(5, "HEY CLAUDE, once more"));
        expect(wakes.map((wake) => wake.messageId)).toEqual([`${session.id}-wake-3`, `${session.id}-wake-5`]);
    });

    test("a session nobody's conversation started wakes nothing", async () => {
        const { sessions, listeners, wakes } = harness();
        await sessions.start({ source: "rog:mic", wakeOn: "hey claude" }, { actor: MEMBER });
        listeners.made[0]?.say(segment(0, "hey claude"));
        expect(wakes).toEqual([]);
    });

    test("the phrase stands as whole words, whatever the spacing, case and punctuation", () => {
        const heard = phraseMatcher("hey claude");
        expect(heard("Hey, Claude.")).toBe(true);
        expect(heard("so hey\n claude")).toBe(true);
        expect(heard("hey claudette")).toBe(false);
        expect(heard("they claude")).toBe(false);
        expect(phraseMatcher("c++ (fast)")("try C++ fast now")).toBe(true);
    });
});

describe("a recording is kept as long as the owner says", () => {
    const record = async (keepRecordingsDays: number) => {
        const setup = harness({ keepRecordingsDays });
        const session = await setup.sessions.start({ source: "rog:output", record: true }, { actor: MEMBER });
        const recorder = setup.source.opened[1];
        expect(recorder?.options).toMatchObject({ mode: "opus" });
        recorder?.push({ type: "start", label: "Speakers", channels: 1 }, { type: "opus", packet: Uint8Array.from([0xf8, 0xff, 0xfe]), wallMs: START_MS, samples: 960 });
        const stopped = await setup.sessions.stop(session.id, "asked");
        return { ...setup, session, stopped };
    };

    test("it is written as Ogg beside the transcript, and the retention sweep removes it once it is old", async () => {
        const { session, stopped, sessions, audit } = await record(7);
        expect(session.recordingPath).toBe(join(root, ".intentic/records/listening", session.id, "recording.ogg"));
        expect(stopped?.recordingPath).toBe(session.recordingPath);
        expect((await readFile(session.recordingPath ?? "")).subarray(0, 4).toString("ascii")).toBe("OggS");
        expect(audit.at(-1)?.details).toMatchObject({ recorded: true });
        expect(await sessions.expire("recordings", START_MS - 1)).toEqual([]);
        expect(await sessions.expire("recordings", START_MS + 1)).toEqual([session.id]);
        expect(existsSync(session.recordingPath ?? "")).toBe(false);
        expect((await sessions.get(session.id))?.recordingPath).toBeUndefined();
        expect(existsSync(session.transcriptPath)).toBe(true);
        expect(await sessions.expire("transcripts", START_MS + 1)).toEqual([session.id]);
        expect(existsSync(session.transcriptPath)).toBe(false);
    });

    test("with no days to keep it, it is removed as the session stops", async () => {
        const { session, stopped } = await record(0);
        expect(stopped?.recordingPath).toBeUndefined();
        expect(existsSync(session.recordingPath ?? "")).toBe(false);
        expect((await transcript(session)).filter((event) => event.type === "note")).toMatchObject([{ text: expect.stringContaining("keepRecordingsDays is 0") }]);
    });
});

describe("a wake goes through the door every sandbox-spoken wake takes", () => {
    const ask = { conversationId: CONVERSATION, prompt: "heard it", outside: "audio:rog:mic", messageId: "listen-a-wake-3" };
    const PROFILE = profileOf({ agent: "claude", model: "claude-opus-5-5" });

    test("it continues the conversation as outside content, under its message id", async () => {
        const doors = fakeTurns();
        const said = await wakeConversation({ profileOf: () => PROFILE, turns: doors.turns }, ask);
        expect(said).toBe(`continued the conversation ${CONVERSATION} (started).`);
        expect(doors.started).toMatchObject([{ conversationId: CONVERSATION, prompt: "heard it", messageId: "listen-a-wake-3", outsideWake: "audio:rog:mic" }]);
    });

    test("an archived or vanished conversation is not woken, and the note says why", async () => {
        const archived = fakeTurns({ archived: true });
        expect(await wakeConversation({ profileOf: () => PROFILE, turns: archived.turns }, ask)).toContain("took nothing");
        expect(await wakeConversation({ profileOf: () => undefined, turns: archived.turns }, ask)).toContain("no longer exists");
        expect(archived.started).toEqual([]);
    });
});
