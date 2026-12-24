import { rewindConversation, type RewindDeps, type RewindRefusal } from "./rewind.js";
import type { TurnCheckpoint } from "../../store/journals/turn-checkpoints.js";

const CONVERSATION = "conv-1";
// The message the rewind means: the third in the record, as the reader saw it there.
const TARGET = { index: 2, messageId: "m-3" };

// Only the services rewind touches, each recording what it was asked; these tests are about order and the lease guard,
// not what git or the filesystem actually do.
const deps = (overrides: {
    readonly running?: boolean;
    // null ⇒ the message has no checkpoint at all; omitted ⇒ the ordinary main-tree checkpoint.
    readonly checkpoint?: TurnCheckpoint | null;
    readonly restored?: boolean;
    readonly entry?: boolean;
    // Which repos of a worktree checkpoint refuse to reset: the checkout that is no longer there.
    readonly resetFails?: readonly string[];
    // The id of the message the record holds at the target's position; omitted ⇒ the one the reader saw there.
    readonly held?: string;
}) => {
    const calls: string[] = [];
    let leaseHeld = false;
    const services = {
        conversations: {
            withRewindLease: async <T>(_id: string, fn: () => Promise<T>): Promise<T | undefined> => {
                if (overrides.running === true) {
                    return undefined;
                }
                leaseHeld = true;
                try {
                    return await fn();
                } finally {
                    leaseHeld = false;
                }
            },
            // The rewind's one event is the cleared session.
            send: (_id: string, event: { readonly kind: string }) => {
                // Every step asserts the lease is still held; releasing early would let turns run again mid-rewind.
                expect(leaseHeld).toBe(true);
                calls.push(event.kind === "session-cleared" ? "clearSession" : event.kind);
                return { reply: undefined, settled: Promise.resolve(undefined) };
            },
        },
        agents: {
            entry: () => (overrides.entry === false ? undefined : { id: CONVERSATION, provider: "claude", harness: "native" }),
        },
        turnCheckpoints: {
            of: async () => {
                expect(leaseHeld).toBe(true);
                calls.push("of");
                return overrides.checkpoint === null ? undefined : (overrides.checkpoint ?? { kind: "tree", snapshot: "snap-1" });
            },
            truncate: async (_id: string, from: number) => {
                expect(leaseHeld).toBe(true);
                calls.push(`forgetCheckpoints:${from}`);
            },
        },
        agentWorktrees: { worktreeDir: (_id: string, repo: string) => `/history/worktrees/${CONVERSATION}/${repo}` },
        history: {
            restore: async () => {
                expect(leaseHeld).toBe(true);
                calls.push("restore");
                return overrides.restored ?? true;
            },
        },
        transcripts: {
            // One row at the position asked for, as the record's page answers it.
            page: async (_agent: unknown, window: { readonly before: number }) => {
                expect(leaseHeld).toBe(true);
                calls.push("read");
                return {
                    rows: [{ role: "user", text: "tidy the docs", messageId: overrides.held ?? TARGET.messageId }],
                    from: window.before - 1,
                    more: true,
                };
            },
            truncate: async (_agent: unknown, keep: number) => {
                expect(leaseHeld).toBe(true);
                calls.push(`truncate:${keep}`);
                return 4;
            },
        },
        logger: { warn: jest.fn() },
    } as unknown as RewindDeps;
    // Stands in for git in the isolated arm: records each command per repo, and fails for named repos to express a
    // missing checkout.
    const git = async (dir: string, args: readonly string[]): Promise<{ stdout: string; stderr: string }> => {
        expect(leaseHeld).toBe(true);
        const repo = dir.split("/").at(-1) ?? "";
        if (overrides.resetFails?.includes(repo) === true) {
            throw new Error(`no checkout at ${dir}`);
        }
        calls.push(`${args[0]}:${repo}`);
        return { stdout: "", stderr: "" };
    };
    return { services, calls, git };
};

test("restores, truncates and clears the session: in that order, all under the lease", async () => {
    const { services, calls } = deps({});
    expect(await rewindConversation(services, CONVERSATION, TARGET)).toEqual({ snapshot: "snap-1", dropped: 4 });
    // Files before transcript, so a failed restore leaves the conversation intact rather than an unrecoverable
    // transcript cut.
    expect(calls).toEqual(["read", "of", "restore", "truncate:2", "forgetCheckpoints:3", "clearSession"]);
});

const GONE: TurnCheckpoint = { kind: "worktree", repos: [{ repo: "gone", base: "sha-gone" }] };

// Each refusal stops before the transcript is touched.
test.each<[string, Parameters<typeof deps>[0], RewindRefusal, readonly string[]]>([
    ["a running turn", { running: true }, "busy", []],
    // Another window rewound and a turn ran since, so the third message is now a different one, and its checkpoint would
    // restore the wrong point.
    ["a position that now holds another message", { held: "m-after-another-rewind" }, "stale", ["read"]],
    ["a message with no checkpoint", { checkpoint: null }, "no-checkpoint", ["read", "of"]],
    ["a checkpoint that vanishes between lookup and restore", { restored: false }, "no-checkpoint", ["read", "of", "restore"]],
    ["an isolated conversation with no checkout left", { checkpoint: GONE, resetFails: ["gone"] }, "no-checkpoint", ["read", "of"]],
])("%s refuses the rewind", async (_what, overrides, refusal, touched) => {
    const { services, calls, git } = deps(overrides);
    expect(await rewindConversation(services, CONVERSATION, TARGET, git)).toBe(refusal);
    expect(calls).toEqual([...touched]);
});

// An unknown conversation still restores: files are what matters, and there's no transcript to shorten.
test("an unknown conversation restores with nothing dropped", async () => {
    const { services, calls } = deps({ entry: false });
    expect(await rewindConversation(services, CONVERSATION, TARGET)).toEqual({ snapshot: "snap-1", dropped: 0 });
    expect(calls).toEqual(["read", "of", "restore", "forgetCheckpoints:3", "clearSession"]);
});

// An isolated conversation goes back to the commits its branch stood on: the workspace timeline has no row for it, so no
// `snapshot`. A repo whose checkout is gone is skipped, and the rest still go back.
test("an isolated conversation resets its own checkout, per repo, and names no timeline point", async () => {
    const { services, calls, git } = deps({
        checkpoint: {
            kind: "worktree",
            repos: [
                { repo: "root", base: "sha-root" },
                { repo: "gone", base: "sha-gone" },
                { repo: "intent", base: "sha-intent" },
            ],
        },
        resetFails: ["gone"],
    });

    expect(await rewindConversation(services, CONVERSATION, TARGET, git)).toEqual({ dropped: 4 });
    expect(calls).toEqual(["read", "of", "reset:root", "clean:root", "reset:intent", "clean:intent", "truncate:2", "forgetCheckpoints:3", "clearSession"]);
});
