import { DeviceScopesSchema } from "@intentic/sandbox-contract/schemas/capabilities";
import { ORPCError } from "@orpc/server";
import { peopleItems, uplinkItems } from "./commands.js";
import { createRemote, durationWords, type Heard, heardIn, hearingMoved, NOTHING_ALLOWED, onScreen, peopleMoved, type RemoteSeams } from "./remote.js";
import type { RemotedListening, RemotedPerson, RemotedWatching } from "./remoted-files.js";
import { type Seen, seeingMoved, seenIn } from "./watching.js";

/* The coordinator's decisions that need no remoted: the refusal while a link lets people do nothing, and who came and
   went between two statuses. The process and its config are remote.integration.test.ts's. */

const ALPHA = "https://alpha.example.dev";

// Every seam that would reach past the refusal throws with its own name, so a refusal that touched anything says what.
const untouched = (audited: { tool: string; ok: boolean; detail: string }[]): RemoteSeams => {
    const reached = (what: string) => () => {
        throw new Error(`${what} was reached`);
    };
    return {
        binary: reached("the binary"),
        resolveBase: reached("the sandbox's address"),
        spawn: reached("spawn"),
        paused: reached("the pause"),
        people: reached("the notice"),
        listening: reached("the notice"),
        watching: reached("the notice"),
        audit: async (entry) => void audited.push(entry),
        configPath: "/nonexistent/remoted.json",
        statusPath: "/nonexistent/remoted-status.json",
        now: () => 0,
    };
};

test("a link whose three people, two hearing and camera switches are all off is refused as FORBIDDEN, naming them, before anything is touched", async () => {
    const audited: { tool: string; ok: boolean; detail: string }[] = [];
    const remote = createRemote(untouched(audited), () => undefined);
    // The agents' switches all on: none of them is a people or a hearing switch.
    const scopes = DeviceScopesSchema.parse({
        shell: "on",
        write: "on",
        screen: "on",
        control: "on",
        sandboxes: "on",
        destructive: "on",
        programs: "on",
    });
    const started = remote.start(
        { sandboxUrl: ALPHA, scopes, log: () => undefined },
        { device: "rog", uplinkToken: "secret-token", mediaKey: "k".repeat(43) },
    );
    await expect(started).rejects.toBeInstanceOf(ORPCError);
    await expect(started).rejects.toMatchObject({ code: "FORBIDDEN", message: NOTHING_ALLOWED });
    expect(NOTHING_ALLOWED).toBe(
        'Refused: "Let people see the screen", "Let people use the mouse and keyboard", "Let people open terminals", "Hear what this computer plays", "Hear its microphone" and "See through its cameras" are all switched off for this device. Turn one on in its capability card to let people reach it or the sandbox hear it or see through its cameras.',
    );
    // Audited without the token or the key.
    expect(audited).toEqual([
        {
            tool: "remoteStart",
            ok: false,
            detail: "alpha.example.dev as device rog, view off, control off, terminals off, hearing output off, hearing the microphone off, seeing through its cameras off: refused, every one of its switches is off",
        },
    ]);
});

test("a grant pushed on a link that holds no uplink touches nothing", async () => {
    const audited: { tool: string; ok: boolean; detail: string }[] = [];
    const remote = createRemote(untouched(audited), () => undefined);
    await remote.scopesChanged(ALPHA, DeviceScopesSchema.parse({ remoteView: "on" }));
    expect(audited).toEqual([]);
});

describe("people between two statuses", () => {
    const one = (kind: string, session: string, uplink = ALPHA): RemotedPerson => ({ uplink, kind, session, readOnly: false, since: 1 });

    test("a session is the same person while its uplink, kind and id stay, and a new one otherwise", () => {
        const before = [one("terminal", "t-1"), one("view", "v-1")];
        const after = [one("terminal", "t-1"), one("control", "v-1"), one("terminal", "t-1", "https://beta.example.dev")];
        expect(peopleMoved(before, after)).toEqual({
            came: [one("control", "v-1"), one("terminal", "t-1", "https://beta.example.dev")],
            went: [one("view", "v-1")],
        });
        expect(peopleMoved(after, after)).toEqual({ came: [], went: [] });
    });

    test("a kind this agent does not know yet is shown as someone viewing", () => {
        expect(onScreen(one("control", "c-1"))).toEqual({ kind: "control", sandboxUrl: ALPHA });
        expect(onScreen(one("file-transfer", "f-1"))).toEqual({ kind: "view", sandboxUrl: ALPHA });
    });
});

test("`remote status` draws each uplink by its state, one a newer remoted names as something to look at, and each person", () => {
    const status = {
        type: "status" as const,
        version: "1.2.3",
        pid: 4242,
        uplinks: [
            { id: ALPHA, state: "up", since: 0 },
            { id: "https://beta.example.dev", state: "refused", since: 0, error: "HTTP 403" },
            { id: "https://gamma.example.dev", state: "parked", since: 0 },
        ],
        people: [{ uplink: ALPHA, kind: "terminal", session: "t-abc", readOnly: true, since: 0 }],
        terminals: 1,
        environments: ["native"],
        monitors: [],
    };
    expect(uplinkItems(status)).toEqual([
        { tone: "ok", name: "alpha.example.dev", meta: "up since 1970-01-01T00:00:00.000Z" },
        { tone: "fail", name: "beta.example.dev", meta: "refused since 1970-01-01T00:00:00.000Z: HTTP 403" },
        { tone: "warn", name: "gamma.example.dev", meta: "parked since 1970-01-01T00:00:00.000Z" },
    ]);
    expect(peopleItems(status)).toEqual([
        { tone: "ok", name: "terminal t-abc", meta: "from alpha.example.dev since 1970-01-01T00:00:00.000Z, read-only" },
    ]);
});

describe("who hears this computer between two statuses", () => {
    const BETA = "https://beta.example.dev";
    const capture = (source: string, label: string, readers: [string, number][]): RemotedListening => ({
        source,
        label,
        since: 1,
        readers: readers.map(([uplink, since]) => ({ uplink, since })),
    });
    const heard = (sandboxUrl: string, source: string, label: string, since: number): Heard => ({ sandboxUrl, source, label, since });

    test("a sandbox hears a source once however many streams it reads, from the first of them", () => {
        const listening = [
            capture("output", "Speakers", [
                [ALPHA, 30],
                [ALPHA, 10],
                [BETA, 20],
            ]),
            capture("mic", "Microphone Array", [[ALPHA, 40]]),
        ];
        expect(heardIn(listening)).toEqual([
            heard(ALPHA, "output", "Speakers", 10),
            heard(BETA, "output", "Speakers", 20),
            heard(ALPHA, "mic", "Microphone Array", 40),
        ]);
        expect(heardIn([])).toEqual([]);
    });

    test("starting and stopping are by sandbox and source, so a second stream of the same source is neither", () => {
        const before = [heard(ALPHA, "output", "Speakers", 10), heard(BETA, "mic", "Microphone", 20)];
        const after = [heard(ALPHA, "output", "Speakers", 10), heard(ALPHA, "app:4242", "Teams", 50)];
        expect(hearingMoved(before, after)).toEqual({ started: [heard(ALPHA, "app:4242", "Teams", 50)], stopped: [heard(BETA, "mic", "Microphone", 20)] });
        expect(hearingMoved(after, after)).toEqual({ started: [], stopped: [] });
    });

    test("how long a sandbox listened is said in seconds, then minutes, then hours", () => {
        expect(durationWords(0)).toBe("0s");
        expect(durationWords(59_400)).toBe("59s");
        expect(durationWords(61_000)).toBe("1m 1s");
        expect(durationWords(3_600_000 + 5 * 60_000 + 9_000)).toBe("1h 5m");
    });
});

describe("who watches this computer's cameras between two statuses", () => {
    const BETA = "https://beta.example.dev";
    const capture = (camera: string, label: string, readers: [string, number][]): RemotedWatching => ({
        camera,
        label,
        since: 1,
        readers: readers.map(([uplink, since]) => ({ uplink, since })),
    });
    const seen = (sandboxUrl: string, camera: string, label: string, since: number): Seen => ({ sandboxUrl, camera, label, since });

    test("a sandbox watches a camera once however many streams and snapshots it reads, from the first of them", () => {
        const watching = [
            capture("asus-fhd-webcam-27fc7a", "ASUS FHD webcam", [
                [ALPHA, 30],
                [ALPHA, 10],
                [BETA, 20],
            ]),
            capture("avstream-media-device-823692", "AvStream Media Device", [[ALPHA, 40]]),
        ];
        expect(seenIn(watching)).toEqual([
            seen(ALPHA, "asus-fhd-webcam-27fc7a", "ASUS FHD webcam", 10),
            seen(BETA, "asus-fhd-webcam-27fc7a", "ASUS FHD webcam", 20),
            seen(ALPHA, "avstream-media-device-823692", "AvStream Media Device", 40),
        ]);
        expect(seenIn([])).toEqual([]);
    });

    test("starting and stopping are by sandbox and camera", () => {
        const before = [seen(ALPHA, "webcam-000001", "Webcam", 10), seen(BETA, "webcam-000001", "Webcam", 20)];
        const after = [seen(ALPHA, "webcam-000001", "Webcam", 10), seen(ALPHA, "c920-000002", "HD Pro Webcam C920", 50)];
        expect(seeingMoved(before, after)).toEqual({
            started: [seen(ALPHA, "c920-000002", "HD Pro Webcam C920", 50)],
            stopped: [seen(BETA, "webcam-000001", "Webcam", 20)],
        });
        expect(seeingMoved(after, after)).toEqual({ started: [], stopped: [] });
    });
});
