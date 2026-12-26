import { WORKSPACE_ROOT } from "@intentic/constants";
import { clearableOnDevice } from "@intentic/sandbox-contract/schemas/devices";
import type { Pairing } from "../config.js";
import { CONFLICT_PATHS_MAX, conflictsFrom, convergePlan, forwardSessionName, healConflictOf, listedSessions, type LiveSession, ownershipOf, restartsDaemonFor, startsDaemonFor, terminateTargetsIn, terminationTargets, parseForwardNames, parseForwardPorts, parseOrphanForwardNames, parseOrphanSyncNames, sessionCycled, sessionName, sessionSpec, settlesFirst, stateSessionName, syncMode, syncSessionNames, SIGNALLED_POLL_SECONDS, wantedSessionNames } from "../mutagen.js";
import { IGNORES, PROJECT_IGNORES } from "../ssh.js";
import { ignoreMatcher } from "../ignores/residue.js";
import { join } from "node:path";
import { baseDir } from "../../config.js";
import { childEnv, mutagenDataDir, mutagenEnv } from "../mutagen-env.js";
import {
    type MoveSeams,
    movePlan,
    moveSessions,
    type MutagenCall,
    openShared,
    registrationIsOurs,
    type StoredSession,
    stopsOldDaemon,
} from "../mutagen-move.js";

// COPY-FIRST: a project folder syncs one way into the sandbox unless its owner opted into two-way, and a session in the
// other mode is drift like any other, recreated in the mode the pairing now has.
describe("a project's sync mode", () => {
    const project: Pairing & { readonly localDir: string } = {
        sandboxUrl: "https://x.example.dev/",
        sandboxId: "x",
        mode: "sync",
        localDir: "/home/u/code/app",
        remoteDir: `${WORKSPACE_ROOT}/app`,
        project: true,
    };
    const workspace: Pairing & { readonly localDir: string } = {
        sandboxUrl: "https://x.example.dev/",
        sandboxId: "x",
        mode: "sync",
        localDir: "/home/u/intentic/x",
    };

    it("is one-way-safe from this device unless the project says both, and two-way for a workspace whatever it says", () => {
        expect(syncMode(project)).toBe("one-way-safe");
        expect(syncMode({ ...project, direction: "to-sandbox" })).toBe("one-way-safe");
        expect(syncMode({ ...project, direction: "both" })).toBe("two-way-safe");
        expect(syncMode(workspace)).toBe("two-way-safe");
        expect(syncMode({ ...workspace, direction: "to-sandbox" })).toBe("two-way-safe");
    });

    const live = (mode?: string): LiveSession => {
        const session: LiveSession = {
            alpha: { path: "/home/u/code/app" },
            beta: { host: "intentic-sync-x", path: `${WORKSPACE_ROOT}/app`, watch: { mode: "force-poll", pollingInterval: 2 } },
            ignore: { paths: [...PROJECT_IGNORES] },
        };
        return mode === undefined ? session : { ...session, mode };
    };

    it("counts the mode as drift: a changed direction replaces the session, a matching one keeps it", () => {
        const copyFirst = sessionSpec(project, "portable");
        const both = sessionSpec({ ...project, direction: "both" }, "portable");
        expect([convergePlan([live("one-way-safe")], copyFirst), convergePlan([live("two-way-safe")], copyFirst)]).toEqual(["keep", "replace"]);
        expect([convergePlan([live("one-way-safe")], both), convergePlan([live("two-way-safe")], both)]).toEqual(["replace", "keep"]);
    });

    // A sandbox that pushes its changes is scanned only as a backstop; a session made at the old interval is drift, and
    // is replaced through the same settled path as any other rule, while an older sandbox keeps the 2-second scan.
    it("scans a sandbox that pushes at the backstop interval, and counts the old interval as drift", () => {
        const pushing = { ...project, direction: "both" as const, changeSignalSince: 1 };
        expect(sessionSpec(project, "portable").pollSeconds).toBe(2);
        expect(sessionSpec(pushing, "portable").pollSeconds).toBe(SIGNALLED_POLL_SECONDS);
        expect(convergePlan([live("two-way-safe")], sessionSpec(pushing, "portable"))).toBe("replace");
        const backstopped = { ...live("two-way-safe"), beta: { ...live().beta, watch: { mode: "force-poll", pollingInterval: SIGNALLED_POLL_SECONDS } } };
        expect(convergePlan([backstopped], sessionSpec(pushing, "portable"))).toBe("keep");
    });

    // A replacement settles and sweeps first only between two two-way sessions: into copy-first that would carry the
    // sandbox's latest changes into the folder one last time, and out of it there is nothing a wait would settle.
    it("settles first only when a two-way session is replaced by another", () => {
        expect(settlesFirst({ mode: "two-way-safe" }, [{ mode: "two-way-safe" }])).toBe(true);
        expect(settlesFirst({ mode: "two-way-safe" }, [{}])).toBe(true);
        expect(settlesFirst({ mode: "one-way-safe" }, [{ mode: "two-way-safe" }])).toBe(false);
        expect(settlesFirst({ mode: "two-way-safe" }, [{ mode: "one-way-safe" }])).toBe(false);
        expect(settlesFirst({ mode: "one-way-replica" }, [{ mode: "one-way-replica" }])).toBe(false);
    });
});

// What the per-tick reconcile cannot learn from its own baseline: which ports this device is actually holding.
describe("parseForwardPorts", () => {
    it("reads one sandbox's bound ports off its session names, ignoring another's", () => {
        const listed = [forwardSessionName("sandbox-a", 5173), forwardSessionName("sandbox-a", 38_043), forwardSessionName("sandbox-b", 6480)].join(
            " ",
        );
        expect(parseForwardPorts(listed, "sandbox-a", "me")).toEqual([5173, 38_043]);
    });
});

// The line between retiring this agent's forwards and terminating the user's own Mutagen sessions. A prefix test would
// sweep sandbox-a-b when tearing down sandbox-a; the port is parsed off the end instead.
test("parseForwardNames keeps this agent's forwards, of one sandbox alone when asked", () => {
    const [a, ab] = [forwardSessionName("sandbox-a", 5173), forwardSessionName("sandbox-a-b", 5173)];
    const listed = `${a} someone-elses-forward ${ab}\n`;
    expect(parseForwardNames(listed, "me")).toEqual([a, ab]);
    expect(parseForwardNames(listed, "me", "sandbox-a")).toEqual([a]);
    expect(parseForwardNames(listed, "me", "sandbox-a-b")).toEqual([ab]);
});

// The copy of a sandbox's own state is kept only where the sandbox says a person turned it on. Every workspace pairing had
// one from agents before 2026-12-26, and nobody had chosen it: the orphan sweep ends whatever these names leave out.
describe("wantedSessionNames", () => {
    const workspace = { sandboxId: "sandbox-first.example.dev" };
    const [files, state] = [sessionName(workspace.sandboxId), stateSessionName(workspace.sandboxId)];

    it("names the state copy's session only while it is wanted, and never for a project's folder", () => {
        expect(wantedSessionNames(workspace)).toEqual([files]);
        expect(wantedSessionNames({ ...workspace, stateCopy: { wanted: false, run: 7, at: 1 } })).toEqual([files]);
        expect(wantedSessionNames({ ...workspace, stateCopy: { wanted: true } })).toEqual([files, state]);
        expect(wantedSessionNames({ ...workspace, project: true, stateCopy: { wanted: true } })).toEqual([files]);
    });

    it("leaves it in reach of what pauses and ends a pairing's sessions either way", () => {
        expect(syncSessionNames(workspace)).toEqual([files, state]);
        expect(syncSessionNames({ ...workspace, project: true })).toEqual([files]);
    });
});

// Protobuf JSON via Go's encoding/json: an absent field means absent, and which of `old`/`new` is present says
// which way the change went.
describe("conflictsFrom", () => {
    // The kind as Mutagen 0.18.1 actually prints it in `sync list --template {{json .}}`: the enum's NAME, not its
    // number. Read off a live wedged session, which is also where the `untracked` cases below come from.
    const entry = { kind: "file" };
    const directory = { kind: "directory", contents: null };
    const untracked = { kind: "untracked" };

    // Re-read every few seconds by every device card, so the path list is capped; the count is the whole truth, with what
    // Mutagen itself left OUT of its list.
    it("carries at most CONFLICT_PATHS_MAX paths and counts them all, the ones Mutagen left out included", () => {
        const conflicts = Array.from({ length: CONFLICT_PATHS_MAX + 12 }, (_, at) => ({ root: `f-${at}` }));
        const read = conflictsFrom({ conflicts, excludedConflicts: 30 });
        expect(read?.paths).toHaveLength(CONFLICT_PATHS_MAX);
        expect(read?.count).toBe(CONFLICT_PATHS_MAX + 42);
    });

    const edited = { local: "modified", sandbox: "deleted", nature: "both-edited" };
    it.each<[string, NonNullable<LiveSession["conflicts"]>[number], object]>([
        ["an edit against a deletion", { root: "pkg", alphaChanges: [{ path: "pkg", old: entry, new: entry }], betaChanges: [{ path: "pkg", old: entry }] }, edited],
        [
            "two creations",
            { root: "pkg", alphaChanges: [{ path: "pkg", new: entry }], betaChanges: [{ path: "pkg", new: entry }] },
            { local: "created", sandbox: "created", nature: "both-edited" },
        ],
        // A conflict rooted at a directory describes the change about it, else the nearest one under it.
        [
            "changes under the conflicted folder",
            { root: "pkg", alphaChanges: [{ path: "pkg/late.ts", new: entry }, { path: "pkg", old: entry, new: entry }], betaChanges: [{ path: "pkg/other.ts", old: entry }] },
            edited,
        ],
        // THE CONFLICT THIS PRODUCT ACTUALLY PRODUCES: a package directory moved in the sandbox stands here over the build
        // output still in it. Read as a creation, it says the user made a `node_modules` and must reconcile two copies.
        [
            "ignored content this device holds in a folder the sandbox deleted",
            { root: "pkg", alphaChanges: [".cache", "node_modules"].map((name) => ({ path: `pkg/${name}`, old: null, new: untracked })), betaChanges: [{ path: "pkg", old: directory, new: null }] },
            { local: "untracked", sandbox: "deleted", nature: "derived-leftover" },
        ],
        // `untracked` licenses deleting a directory unasked, so one real file must take the whole side out of that class.
        [
            "one real file among ignored content",
            { root: "pkg", alphaChanges: [{ path: "pkg/node_modules", old: null, new: untracked }, { path: "pkg/notes.md", old: null, new: entry }], betaChanges: [{ path: "pkg", old: directory, new: null }] },
            { local: "created", sandbox: "deleted", nature: "both-edited" },
        ],
        // The same standoff the other way round: named for what it is, and never this device's to clear.
        [
            "build output left on the sandbox's side of this device's deletion",
            { root: "pkg", alphaChanges: [{ path: "pkg", old: directory, new: null }], betaChanges: [{ path: "pkg/dist", old: null, new: untracked }] },
            { local: "deleted", sandbox: "untracked", nature: "derived-leftover" },
        ],
    ])("reads %s", (_what, conflict, said) => {
        expect(conflictsFrom({ conflicts: [conflict] }, IGNORES)?.paths).toEqual([{ path: "pkg", ...said }]);
    });

    // MEASURED ON A DOGFOODING MACHINE: four standalone extension repositories the sandbox deleted stood on rog for
    // days, each held open by its own `.git`. Mutagen scans a repository exactly as it scans `node_modules` — both are
    // ignored — so the side read as build output, the card offered a one-click clear, and its sentence said nothing of
    // the reader's was in there. A clone whose remote has gone is the one thing in that directory with no other copy.
    it("refuses to call a git repository build output, however the session ignores it", () => {
        const read = conflictsFrom(
            {
                conflicts: [
                    {
                        root: "extensions/homelab",
                        alphaChanges: [{ path: "extensions/homelab/.git", old: null, new: untracked }],
                        betaChanges: [{ path: "extensions/homelab", old: directory, new: null }],
                    },
                ],
            },
            IGNORES,
        );
        expect(read?.paths).toEqual([{ path: "extensions/homelab", local: "created", sandbox: "deleted", nature: "both-edited" }]);
        expect(read?.paths.map((conflict) => clearableOnDevice(conflict))).toEqual([false]);
    });

    it("only offers cleanup when the live session ignores every blocker as build output", () => {
        const conflict = (name: string) => ({
            root: "pkg",
            alphaChanges: [
                { path: "pkg/node_modules", new: untracked },
                { path: `pkg/${name}`, new: untracked },
            ],
            betaChanges: [{ path: "pkg", old: directory }],
        });
        const read = conflictsFrom({ conflicts: [conflict(".env.local"), conflict("recordings"), conflict("dist")] }, [
            ...IGNORES,
            "/pkg/recordings",
        ]);
        expect(read?.paths.map(clearableOnDevice)).toEqual([false, false, true]);
        expect(conflictsFrom({ conflicts: [conflict("dist")] }, ["node_modules"])?.paths.map(clearableOnDevice)).toEqual([false]);
    });

});

// (2026-11-30) What the heal reads beside the row, and when a listing's conflicts can be believed at all.
describe("healConflictOf and sessionCycled", () => {
    const untracked = { kind: "untracked" };
    const directory = { kind: "directory", contents: null };
    const ignored = ignoreMatcher(IGNORES);

    // As Mutagen 0.18.1 listed the owner's `site/` after the sandbox deleted it: the bridge's clone held it back.
    it("names every path the device holds when all of them are content the session ignores, a clone included", () => {
        const conflict = {
            root: "site",
            alphaChanges: [
                { path: "site/.git", old: null, new: untracked },
                { path: "site/node_modules", new: untracked },
            ],
            betaChanges: [{ path: "site", old: directory, new: null }],
        };
        expect(healConflictOf(conflict, ignored)).toEqual({
            path: "site",
            local: "created",
            sandbox: "deleted",
            nature: "both-edited",
            untracked: ["site/.git", "site/node_modules"],
        });
    });

    it("names nothing once one real change sits among them", () => {
        const conflict = {
            root: "site",
            alphaChanges: [
                { path: "site/.git", new: untracked },
                { path: "site/notes.md", new: { kind: "file" } },
            ],
            betaChanges: [{ path: "site", old: directory }],
        };
        expect(healConflictOf(conflict, ignored)).not.toHaveProperty("untracked");
    });

    // Mutagen empties a session's state when it disconnects or is paused; an empty list then means "not looked yet".
    it("believes a listing only from a running session that has reconciled since it connected", () => {
        expect(sessionCycled({ paused: false, successfulCycles: 3 })).toBe(true);
        expect(sessionCycled({ successfulCycles: 1 })).toBe(true);
        // Protobuf leaves the zero out, which is what a paused or reconnecting session prints.
        expect(sessionCycled({ paused: true })).toBe(false);
        expect(sessionCycled({})).toBe(false);
        expect(sessionCycled({ paused: true, successfulCycles: 5 })).toBe(false);
    });
});

// (2026-10-05) WHO OWNS A SESSION, said by the session itself. One Mutagen daemon serves every Mutagen client of a user,
// and "ours" was a name prefix and nothing more.
describe("session ownership labels", () => {
    const OWNER = "m-0123-windows";

    it("reads a session's owner as ours, another's, or one made before labels", () => {
        expect(ownershipOf({ "intentic-owner": OWNER }, OWNER)).toBe("ours");
        expect(ownershipOf({ "intentic-owner": "m-9999-Ubuntu" }, OWNER)).toBe("theirs");
        expect(ownershipOf(undefined, OWNER)).toBe("unlabelled");
        expect(ownershipOf({ "intentic-owner": "" }, OWNER)).toBe("unlabelled");
    });

    it("reads a listing's tokens as name, owner and identifier, and an older listing's as bare names", () => {
        expect(listedSessions(`intentic-x@${OWNER}@sync_A intentic-y@@sync_B someone-else\n`)).toEqual([
            { name: "intentic-x", owner: OWNER, identifier: "sync_A" },
            { name: "intentic-y", owner: undefined, identifier: "sync_B" },
            { name: "someone-else", owner: undefined, identifier: undefined },
        ]);
    });

    // Never touch sessions labelled with another owner, whatever their names say.
    it("sweeps this owner's orphans and unlabelled ones under the prefix, and never another owner's", () => {
        const listed = [
            `intentic-kept@${OWNER}@sync_1`,
            `intentic-gone@${OWNER}@sync_2`,
            "intentic-legacy@@sync_3",
            "intentic-theirs@m-9999-Ubuntu@sync_4",
            "my-own-project@@sync_5",
        ].join(" ");
        expect(parseOrphanSyncNames(listed, ["intentic-kept"], OWNER)).toEqual(["intentic-gone", "intentic-legacy"]);
        // Terminated by identifier, so another owner's session under one of those names would never go with them.
        expect(terminateTargetsIn(`${listed} intentic-gone@m-9999-Ubuntu@sync_6`, ["intentic-gone", "intentic-legacy"], "intentic-", OWNER)).toEqual([
            "sync_2",
            "sync_3",
        ]);
        const forwards = [`intentic-fwd-a-5173@${OWNER}@fwd_1`, "intentic-fwd-b-3000@m-9999-Ubuntu@fwd_2", "intentic-fwd-c-8080@@fwd_3"].join(" ");
        expect(parseOrphanForwardNames(forwards, [], OWNER)).toEqual(["intentic-fwd-a-5173", "intentic-fwd-c-8080"]);
    });

    it("terminates a replaced session by its identifiers, by name only when the listing carried none", () => {
        expect(terminationTargets([{ identifier: "sync_1" }, { identifier: "sync_2" }], "intentic-x")).toEqual(["sync_1", "sync_2"]);
        expect(terminationTargets([{ identifier: "sync_1" }, {}], "intentic-x")).toEqual(["intentic-x"]);
    });
});

// A session made before labels is everything the spec says but its owner: recreated for that only where safe, and paced.
describe("convergePlan and labels", () => {
    const OWNER = "m-0123-windows";
    const pairing: Pairing & { readonly localDir: string } = {
        sandboxUrl: "https://x.example.dev/",
        sandboxId: "x",
        mode: "sync",
        localDir: "/home/u/code/app",
        remoteDir: `${WORKSPACE_ROOT}/app`,
        project: true,
    };
    const spec = sessionSpec(pairing, "portable", OWNER);
    const live = (labels?: Record<string, string>): LiveSession => ({
        name: spec.name,
        mode: "one-way-safe",
        alpha: { path: "/home/u/code/app" },
        beta: { host: "intentic-sync-x", path: `${WORKSPACE_ROOT}/app`, watch: { mode: "force-poll", pollingInterval: 2 } },
        ignore: { paths: [...PROJECT_IGNORES] },
        ...(labels === undefined ? {} : { labels }),
    });

    it("keeps a labelled session, relabels an unlabelled one, and compares no labels for a spec that carries none", () => {
        expect(convergePlan([live({ "intentic-owner": OWNER })], spec)).toBe("keep");
        expect(convergePlan([live()], spec)).toBe("relabel");
        expect(convergePlan([live()], sessionSpec(pairing, "portable"))).toBe("keep");
        // A drifted one is a replacement whatever its labels, and the replacement carries them.
        expect(convergePlan([{ ...live(), mode: "two-way-safe" }], spec)).toBe("replace");
    });
});

// A daemon of another version refuses every client: restarted with this agent's copy, and not every pass.
describe("restartsDaemonFor", () => {
    const mismatch = "Error: unable to connect to daemon: client/daemon version mismatch (daemon restart recommended)";

    it("restarts the daemon for a version mismatch, at most once per half hour", () => {
        expect(restartsDaemonFor(mismatch, 10 * 60 * 60_000, Number.NEGATIVE_INFINITY)).toBe(true);
        expect(restartsDaemonFor(mismatch, 10 * 60 * 60_000, 10 * 60 * 60_000 - 60_000)).toBe(false);
        expect(restartsDaemonFor(mismatch, 10 * 60 * 60_000, 10 * 60 * 60_000 - 30 * 60_000)).toBe(true);
    });
});

describe("startsDaemonFor", () => {
    const down = "Error: unable to connect to daemon: connection timed out (is the daemon running?)";

    it("starts a daemon that is down from the watcher alone, at most once a minute", () => {
        expect(startsDaemonFor(down, true, 600_000, Number.NEGATIVE_INFINITY)).toBe(true);
        expect(startsDaemonFor(down, true, 600_000, 570_000)).toBe(false);
        expect(startsDaemonFor(down, true, 600_000, 540_000)).toBe(true);
        // status, a report, a one-shot command: the daemon stays down and is read as down.
        expect(startsDaemonFor(down, false, 600_000, Number.NEGATIVE_INFINITY)).toBe(false);
    });

    it("leaves a version mismatch to the restart, and every other failure alone", () => {
        const mismatch = "Error: unable to connect to daemon: client/daemon version mismatch (daemon restart recommended)";
        expect(startsDaemonFor(mismatch, true, 0, Number.NEGATIVE_INFINITY)).toBe(false);
        expect(startsDaemonFor("Error: unable to locate requested sessions", true, 0, Number.NEGATIVE_INFINITY)).toBe(false);
    });
});

// The move off Mutagen's shared data directory (mutagen-move.ts) and the environment every Mutagen of this agent runs with
// (mutagen-env.ts).
const owner = "pc-1/native";

describe("mutagenEnv", () => {
    it("points every Mutagen of this agent at its own data directory, with autostart off", () => {
        const env = mutagenEnv({ PATH: "/bin", MUTAGEN_DATA_DIRECTORY: "/home/me/.mutagen" });
        expect(env).toEqual({ PATH: "/bin", MUTAGEN_DATA_DIRECTORY: join(baseDir, "mutagen"), MUTAGEN_DISABLE_AUTOSTART: "1" });
        expect(mutagenDataDir).toBe(join(baseDir, "mutagen"));
    });

    it("is applied to a Mutagen binary alone, unless the caller hands its own", () => {
        expect(childEnv("C:\\Users\\dev\\bin\\mutagen.exe")?.["MUTAGEN_DISABLE_AUTOSTART"]).toBe("1");
        expect(childEnv("/usr/bin/git")).toBeUndefined();
        const own = { PATH: "/bin" };
        expect(childEnv("/usr/local/bin/mutagen", own)).toBe(own);
    });
});

describe("movePlan", () => {
    const sync: StoredSession[] = [
        { name: "intentic-sbx1", identifier: "sync_a", labels: { "intentic-owner": owner } },
        { name: "intentic-sbx1-state", identifier: "sync_b", paused: true },
        { name: "intentic-sbx2", identifier: "sync_c", labels: { "intentic-owner": "other-pc/native" } },
        { name: "my-own-project", identifier: "sync_d" },
    ];
    const forwards: StoredSession[] = [{ name: "intentic-fwd-sbx1-5173", identifier: "fwd_a" }];

    it("moves this agent's sessions and forwards, and never another owner's session nor the user's own", () => {
        expect(movePlan(sync, forwards, owner)).toEqual({
            sync: [
                { name: "intentic-sbx1", target: "sync_a", identifier: "sync_a", paused: false },
                { name: "intentic-sbx1-state", target: "sync_b", identifier: "sync_b", paused: true },
            ],
            terminateForwards: ["fwd_a"],
            othersRemain: true,
        });
    });

    it("stops the old daemon only when it is empty, or when the move started it", () => {
        expect(stopsOldDaemon({ othersRemain: false }, false)).toBe(true);
        expect(stopsOldDaemon({ othersRemain: true }, false)).toBe(false);
        expect(stopsOldDaemon({ othersRemain: true }, true)).toBe(true);
    });
});

// A Mutagen whose shared-directory answers are scripted by the call's leading words (anything else succeeds empty), whose
// own daemon holds `own`, and which can carry the state of `carriable`. Every call is kept, in order.
// `ownAnswers` scripts this agent's own daemon by the call's leading words, successive answers in order (the last repeats);
// unscripted, a listing fails (the daemon is down once stopped) and anything else succeeds.
const fakeMutagen = (
    answers: Record<string, MutagenCall> = {},
    own: readonly string[] = [],
    carriable: readonly string[] = [],
    ownAnswers: Record<string, readonly boolean[]> = {},
) => {
    const calls: string[] = [];
    const asked = new Map<string, number>();
    let sighted: readonly string[] | undefined;
    const ok: MutagenCall = { ok: true, stdout: "", stderr: "" };
    const ran = (line: string): void => {
        calls.push(line);
    };
    const seams: MoveSeams = {
        shared: (args, autostart = false) => {
            const line = `${autostart ? "shared+start" : "shared"} ${args.join(" ")}`;
            ran(line);
            const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
            return (key === undefined ? undefined : answers[key]) ?? ok;
        },
        own: (args) => {
            const line = `own ${args.join(" ")}`;
            ran(line);
            const key = Object.keys(ownAnswers).find((prefix) => line.startsWith(prefix));
            if (key === undefined) {
                return !line.startsWith("own sync list");
            }
            const nth = asked.get(key) ?? 0;
            asked.set(key, nth + 1);
            const said = ownAnswers[key] ?? [];
            return said[Math.min(nth, said.length - 1)] ?? true;
        },
        startOwn: () => {
            ran("own daemon start");
            return true;
        },
        ownSessions: (names) => names.filter((name) => own.includes(name)),
        carry: async (identifier) => {
            ran(`carry ${identifier}`);
            return await Promise.resolve(carriable.includes(identifier));
        },
        restartTheirs: () => {
            ran("theirs daemon start");
            return true;
        },
        settle: async () => {
            ran("settle");
            await Promise.resolve();
        },
        pausedBefore: async (names) => {
            // The first try's sighting, kept as the disk keeps it (mutagen-move.ts `firstSighting`).
            sighted ??= names;
            return await Promise.resolve(sighted);
        },
        declarePaused: async (names) => {
            ran(`declare paused ${names.join(" ")}`);
            await Promise.resolve();
        },
    };
    return { calls, seams };
};

describe("moveSessions", () => {
    const plan = movePlan(
        [
            { name: "intentic-a", identifier: "sync_a", labels: { "intentic-owner": owner } },
            { name: "intentic-a-state", identifier: "sync_b", paused: true },
        ],
        [{ name: "intentic-fwd-a-5173", identifier: "fwd_a" }],
        owner,
    );

    // The watcher resumes what was running (holds.ts): the move only says which pauses were the owner's, so the one
    // session it paused itself to copy is never mistaken for one somebody paused (70c5294392's carried sessions left
    // paused for good once the move's own resume was refused).
    it("pauses, carries the state, ends the old sessions, declares the pauses it found, then reloads this agent's daemon", async () => {
        const { calls, seams } = fakeMutagen({}, [], ["sync_a", "sync_b"]);
        const moved = await moveSessions(seams, plan);
        expect(moved).toMatchObject({ ended: true, remade: [] });
        expect(moved.carried.map((session) => session.name)).toEqual(["intentic-a", "intentic-a-state"]);
        expect(calls).toEqual([
            // The state's session was paused before the move, so its pause is the owner's; the main session's is the move's own.
            // Declared before the move pauses anything, so no cut-short move can leave it unsaid.
            "declare paused intentic-a-state",
            "shared sync pause sync_a",
            "own daemon start",
            "carry sync_a",
            "carry sync_b",
            "shared sync terminate sync_a sync_b",
            "shared forward terminate fwd_a",
            "own daemon stop",
            // Gone at the first look.
            "own sync list",
            "own daemon start",
        ]);
    });

    // A move cut short after its own pause (the old daemon refused the terminate) is tried again at the next start, and
    // then lists the session it paused itself as paused. Read off that listing, its pause was declared the owner's and
    // the folder's sync stayed paused for good; the first look's sighting is what the retry declares.
    it("declares on a retry only the pauses its first look found, never the ones it made itself", async () => {
        const { calls, seams } = fakeMutagen({ "shared sync terminate": { ok: false, stdout: "", stderr: "Error" } }, [], ["sync_a", "sync_b"]);
        expect((await moveSessions(seams, plan)).ended).toBe(false);
        const retried = movePlan(
            [
                { name: "intentic-a", identifier: "sync_a", labels: { "intentic-owner": owner }, paused: true },
                { name: "intentic-a-state", identifier: "sync_b", paused: true },
            ],
            [],
            owner,
        );
        await moveSessions(seams, retried);
        expect(calls.filter((line) => line.startsWith("declare paused"))).toEqual(["declare paused intentic-a-state", "declare paused intentic-a-state"]);
    });

    it("waits out a daemon still stopping before it starts this agent's own", async () => {
        const { calls, seams } = fakeMutagen({}, [], ["sync_a", "sync_b"], { "own sync list": [true, true, false] });
        await moveSessions(seams, plan);
        expect(calls.slice(calls.indexOf("own daemon stop"))).toEqual(["own daemon stop", "own sync list", "settle", "own sync list", "settle", "own sync list", "own daemon start"]);
    });

    it("makes again what it cannot carry, and carries nothing beside a session of that name this agent already holds", async () => {
        const { calls, seams } = fakeMutagen({}, ["intentic-a"], ["sync_b"]);
        const moved = await moveSessions(seams, plan);
        expect(moved.carried.map((session) => session.name)).toEqual(["intentic-a-state"]);
        expect(moved.remade.map((session) => session.name)).toEqual(["intentic-a"]);
        expect(calls).not.toContain("carry sync_a");
    });

    it("carries nothing when the old daemon would not pause its sessions, and still ends them", async () => {
        const { calls, seams } = fakeMutagen({ "shared sync pause": { ok: false, stdout: "", stderr: "Error" } }, [], ["sync_a", "sync_b"]);
        const moved = await moveSessions(seams, plan);
        expect(moved.carried).toEqual([]);
        expect(calls.some((line) => line.startsWith("carry"))).toBe(false);
        expect(calls).toContain("shared sync terminate sync_a sync_b");
        expect(calls).not.toContain("own daemon stop");
    });
});

describe("openShared", () => {
    const list = (sessions: readonly StoredSession[]): MutagenCall => ({ ok: true, stdout: JSON.stringify(sessions), stderr: "" });
    const mismatch: MutagenCall = { ok: false, stdout: "", stderr: "Error: unable to connect to daemon: client/daemon version mismatch (daemon restart recommended)" };

    it("reads a running daemon as it is, starting nothing", () => {
        const { calls, seams } = fakeMutagen({ "shared sync list": list([{ name: "intentic-a" }]), "shared forward list": list([]) });
        expect(openShared(seams)).toMatchObject({ startedByMove: false, displaced: false, sync: [{ name: "intentic-a" }] });
        expect(calls.some((line) => line.startsWith("shared+start"))).toBe(false);
    });

    it("stops a daemon of another version and reads the directory with this agent's own, rather than giving up on it", () => {
        const { calls, seams } = fakeMutagen({
            "shared sync list": mismatch,
            "shared+start sync list": list([{ name: "intentic-a" }]),
            "shared forward list": list([]),
        });
        expect(openShared(seams)).toMatchObject({ startedByMove: true, displaced: true });
        expect(calls.slice(0, 3)).toEqual(["shared sync list --template {{json .}}", "shared daemon stop", "shared+start sync list --template {{json .}}"]);
    });

    it("starts a daemon that was down, and gives up on one that answered with anything else", () => {
        const down: MutagenCall = { ok: false, stdout: "", stderr: "Error: unable to connect to daemon: connection refused (is the daemon running?)" };
        const started = fakeMutagen({ "shared sync list": down, "shared+start sync list": list([]), "shared forward list": list([]) });
        expect(openShared(started.seams)).toMatchObject({ startedByMove: true, displaced: false });
        const odd = fakeMutagen({ "shared sync list": { ok: false, stdout: "", stderr: "Error: something else" } });
        expect(openShared(odd.seams)).toBeUndefined();
        expect(odd.calls.some((line) => line.includes("daemon stop") || line.startsWith("shared+start"))).toBe(false);
    });
});

describe("registrationIsOurs", () => {
    const own = "C:\\Users\\dev\\.intentic\\machine\\bin\\mutagen.exe";

    it("is Mutagen's own registration only where it starts this agent's copy", () => {
        expect(registrationIsOurs(`"${own.toUpperCase()}" daemon run`, own, "win32")).toBe(true);
        expect(registrationIsOurs('"C:\\Program Files\\Mutagen\\mutagen.exe" daemon run', own, "win32")).toBe(false);
        expect(registrationIsOurs(undefined, own, "win32")).toBe(false);
        const mac = "/Users/dev/.intentic/machine/bin/mutagen";
        expect(registrationIsOurs(`<string>${mac}</string>`, mac, "darwin")).toBe(true);
        expect(registrationIsOurs("<string>/opt/homebrew/bin/mutagen</string>", mac, "darwin")).toBe(false);
    });
});
