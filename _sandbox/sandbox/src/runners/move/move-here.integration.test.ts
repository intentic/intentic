import { RUNNER_CAPABILITIES, type RunnerHeldTurn, type RunnerSync, type RunnerSyncLine } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { ORPCError } from "@orpc/server";
import pino from "pino";
import { opt } from "../../opt.js";
import { sha256Of } from "../../workspace/files/stored/stored-artifacts.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import type { ConversationState } from "../../conversations/actor/conversation-state.js";
import type { ConversationActors } from "../../conversations/actor/conversation-actors.js";
import type { RunnerClient } from "../runner-peer.js";
import { leftBehind, moveConversationHere, type MovedBy, type MoveHereDeps } from "./move-here.js";

// zipper-a6t4 (2026-11-24) was a new conversation told to "pick up the work of" ginger-v2nz, whose runner had stopped
// taking its turns: it found the work on the runner's disk by hand. The conversation itself now comes home, its work
// first, and nothing moves while any of that work would stay behind.

const placement = { kind: "worktree" as const, branch: "agent/c1", runner: "omen", repos: [{ repo: "intentic", base: "abc" }] };

const BY: MovedBy = { kind: "person" };
const entry = () => unstubbed<PersistedAgent>("entry", { id: "c1", placement, totals: unstubbed<PersistedAgent["totals"]>("totals", { turns: 3 }) });

// SAFETY: every double supplies only the runner procedures its seam calls; anything missing fails that test.
const double = <T>(value: object): T => value as T;

const fakeServices = (options: { online?: boolean; held?: RunnerHeldTurn; push?: readonly RunnerSyncLine[]; capabilities?: readonly string[]; keptJob?: boolean; outputsFailure?: boolean; outputsUnlisted?: boolean; outputsMore?: number; root?: string; newRef?: boolean; refCut?: () => boolean; refsSkipped?: readonly string[]; older?: boolean; job?: boolean; watch?: string } = {}) => {
    // What a build without a door answers: its client is a proxy, so the procedure is there to call and the call rejects.
    const notFound = async (): Promise<never> => {
        throw new ORPCError("NOT_FOUND");
    };
    // What the move asked of the runner, in order.
    const asked: string[] = [];
    const swept: number[] = [];
    const pushes: RunnerSync[] = [];
    const placed: string[] = [];
    const sent: unknown[] = [];
    const rows: TranscriptRow[] = [];
    const client = double<RunnerClient>({
        heldTurn: async () => options.held ?? { state: "none" as const, events: 0, acked: 0 },
        syncWorkspace: async (sync: RunnerSync) => {
            pushes.push(sync);
            asked.push("push");
            return (async function* () {
                yield* options.push ?? [{ kind: "done" as const, ok: true }];
            })();
        },
        stopJob: async () => {
            asked.push("stop job");
            return { stopped: true };
        },
        stopWatching:
            options.older === true
                ? notFound
                : async () => {
                      asked.push("stop watching");
                      return { stopped: true };
                  },
        listOutputs: async ({ withinMs }: { withinMs: number }) => {
            asked.push("outputs");
            swept.push(withinMs);
            if (options.outputsUnlisted === true) {
                throw new Error("the listing was cut");
            }
            return { files: options.outputsFailure === true ? [{ repo: "root", path: "dist/report.pdf", size: 3, mtimeMs: 0, mode: 0o644 }] : [], ...opt("more", options.outputsMore) };
        },
        listReferenceShelf:
            options.older === true
                ? notFound
                : options.newRef === true
                ? async () => ({
                      entries: [
                          { kind: "file" as const, path: "ref-one/readme.txt", size: 3, mode: 0o644, sha256: sha256Of(Buffer.from("new")) },
                          { kind: "file" as const, path: "existing/readme.txt", size: 3, mode: 0o644, sha256: sha256Of(Buffer.from("new")) },
                          { kind: "file" as const, path: ".brought/from-home.txt", size: 3, mode: 0o644, sha256: sha256Of(Buffer.from("new")) },
                      ],
                      skipped: [...(options.refsSkipped ?? [])],
                  })
                : async () => ({ entries: [], skipped: [...(options.refsSkipped ?? [])] }),
        readReferenceShelfFile: async () => {
            if (options.refCut?.() === true) {
                throw new Error("the link dropped");
            }
            return { bytesBase64: Buffer.from("new").toString("base64"), size: 3, sha256: sha256Of(Buffer.from("new")) };
        },
    });
    const services: MoveHereDeps = {
        entry,
        agents: { entry },
        conversations: unstubbed<ConversationActors>("conversations", {
            state: () =>
                options.keptJob === true
                    ? unstubbed<ConversationState>("state", { runnerJobs: [{ id: "kept", label: "kept server", session: "s1", startedAt: 1, handed: true }] })
                    : options.job === true
                      ? unstubbed<ConversationState>("state", { runnerJobs: [{ id: "build", label: "a build", session: "s1", startedAt: 1 }], runnerWatches: [] })
                      : options.watch === undefined
                        ? undefined
                        : unstubbed<ConversationState>("state", { runnerJobs: [], runnerWatches: [{ id: "w1", note: options.watch, intervalSeconds: 60, deadlineAt: 1 }] }),
        }),
        workspace: { root: options.root ?? "/nowhere" },
        config: { historyRoot: "/nowhere" },
        placeHere: async (id) => void placed.push(id),
        runnerHub: {
            client: () => (options.online === false ? undefined : client),
            offline: () => "offline",
            state: () => ({ online: true, announced: { version: "1.431.0", image: "dev", capabilities: [...(options.capabilities ?? RUNNER_CAPABILITIES)] } }),
        },
        logger: pino({ level: "silent" }),
        // Git on a path that is not a repository fails, which the mirror's advance reads as nothing to move.
        agentWorktrees: { mainDir: () => "/nowhere", worktreeDir: () => "/nowhere", settleSubmodules: async () => undefined },
        withRewindLease: async (_id, work) => await work(),
        clearSession: async () => void sent.push({ kind: "session-cleared" }),
        note: async (_id, appended) => void rows.push(...appended),
    };
    return { services, pushes, placed, sent, rows, asked, swept };
};

test("a runner conversation comes here with its work: pushed, taken off the runner, its session let go, said in its record", async () => {
    const rescue: RunnerSyncLine = {
        kind: "line",
        text: "intentic: sent home",
        work: { kind: "rescue", repo: "intentic", sha: "b".repeat(40), base: "c".repeat(40), files: 194, at: 1795555026774 },
    };
    const { services, pushes, placed, sent, rows } = fakeServices({ push: [rescue, { kind: "done", ok: true }] });

    await expect(moveConversationHere(services, "c1", BY)).resolves.toEqual({ from: "omen" });

    expect(pushes).toEqual([{ op: "push", conversationId: "c1", branch: "agent/c1", repos: [{ repo: "intentic", dir: "intentic", mainBranch: "main", submodules: [] }] }]);
    expect(placed).toEqual(["c1"]);
    expect(sent).toEqual([{ kind: "session-cleared" }]);
    expect(rows.map((row) => row.text)).toEqual([expect.stringContaining('Moved here from the runner "omen"'), expect.stringContaining(`commit ${"b".repeat(12)}`)]);
});

test("Move here copies only absent top-level references and leaves existing and brought entries alone", async () => {
    const root = await mkdtemp(join(tmpdir(), "move-here-refs-"));
    try {
        await mkdir(join(root, "refs", "existing"), { recursive: true });
        await writeFile(join(root, "refs", "existing", "readme.txt"), "home");
        const { services, placed } = fakeServices({ root, newRef: true });

        await moveConversationHere(services, "c1", BY);

        expect(placed).toEqual(["c1"]);
        expect(await readFile(join(root, "refs", "ref-one", "readme.txt"), "utf8")).toBe("new");
        expect(await readFile(join(root, "refs", "existing", "readme.txt"), "utf8")).toBe("home");
        await expect(readFile(join(root, "refs", ".brought", "from-home.txt"), "utf8")).rejects.toThrow();
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a runner out of reach keeps its conversation: nothing moves", async () => {
    const { services, placed } = fakeServices({ online: false });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/offline/);
    expect(placed).toEqual([]);
});

test("a turn still running there, or one not shown here yet, keeps the conversation where it is and pushes nothing", async () => {
    for (const held of [
        { state: "live", events: 3, acked: 3 },
        { state: "finished", events: 5, acked: 2 },
    ] as const) {
        const { services, pushes, placed } = fakeServices({ held });
        await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/runner "omen"/);
        expect(pushes).toEqual([]);
        expect(placed).toEqual([]);
    }
});

test("a push that fails keeps the conversation on its runner, saying why", async () => {
    const { services, placed } = fakeServices({ push: [{ kind: "done", ok: false, detail: "the parent refused the push" }] });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/the parent refused the push/);
    expect(placed).toEqual([]);
});

test("a deliberately kept server blocks the move instead of being stranded without controls", async () => {
    const { services, pushes, placed } = fakeServices({ keptJob: true });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/kept server/);
    expect(pushes).toEqual([]);
    expect(placed).toEqual([]);
});

test("an ignored output that cannot be brought home blocks the move", async () => {
    const { services, placed } = fakeServices({ outputsFailure: true });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/ignored output/);
    expect(placed).toEqual([]);
});

test("outputs of any age are asked for, and a listing that fails blocks the move", async () => {
    const whole = fakeServices();
    await moveConversationHere(whole.services, "c1", BY);
    expect(whole.swept).toEqual([Number.MAX_SAFE_INTEGER]);
    const cut = fakeServices({ outputsUnlisted: true });
    await expect(moveConversationHere(cut.services, "c1", BY)).rejects.toThrow(/ignored output.*the listing was cut/);
    expect(cut.placed).toEqual([]);
});

test("outputs past what the runner's listing holds refuse the move instead of being stranded", async () => {
    const { services, placed } = fakeServices({ outputsMore: 7 });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/7 more/);
    expect(placed).toEqual([]);
});

test("background work is stopped only once everything else is here, and what it wrote until then is brought too", async () => {
    const refused = fakeServices({ job: true, outputsUnlisted: true });
    await expect(moveConversationHere(refused.services, "c1", BY)).rejects.toThrow(/ignored output/);
    expect(refused.asked).toEqual(["push", "outputs"]);
    const moved = fakeServices({ job: true });
    await moveConversationHere(moved.services, "c1", BY);
    expect(moved.asked).toEqual(["push", "outputs", "stop job", "stop watching", "push", "outputs"]);
    expect(moved.placed).toEqual(["c1"]);
});

test("a watch the move ends on the runner is named in the record", async () => {
    const { services, rows } = fakeServices({ watch: "ask db2ee8ca for the laptop" });
    await moveConversationHere(services, "c1", BY);
    expect(rows.map((row) => row.text)).toContainEqual(expect.stringContaining("ask db2ee8ca for the laptop"));
});

test("references cut off halfway leave nothing here, so the next Move here brings them whole", async () => {
    const root = await mkdtemp(join(tmpdir(), "move-here-refs-cut-"));
    try {
        let cut = true;
        const { services, placed } = fakeServices({ root, newRef: true, refCut: () => cut });
        await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/new reference entry.*the link dropped/);
        expect(placed).toEqual([]);
        expect(await readdir(join(root, "refs")).catch(() => [])).toEqual([]);
        cut = false;
        await moveConversationHere(services, "c1", BY);
        expect(placed).toEqual(["c1"]);
        expect(await readFile(join(root, "refs", "ref-one", "readme.txt"), "utf8")).toBe("new");
    } finally {
        await rm(root, { recursive: true, force: true });
    }
});

test("a reference that cannot travel refuses the move rather than staying behind without a later sweep", async () => {
    const { services, placed } = fakeServices({ refsSkipped: ["huge-checkout"] });
    await expect(moveConversationHere(services, "c1", BY)).rejects.toThrow(/refs\/huge-checkout/);
    expect(placed).toEqual([]);
});

test("a runner older than the shelf and the stops still gives its conversation up", async () => {
    const { services, placed } = fakeServices({ older: true });
    await moveConversationHere(services, "c1", BY);
    expect(placed).toEqual(["c1"]);
});

test("from a runner on an older build it still moves, and says what such a build leaves on the runner", async () => {
    const { services, placed, rows } = fakeServices({ capabilities: [] });
    await moveConversationHere(services, "c1", BY);
    expect(placed).toEqual(["c1"]);
    expect(rows[0]?.text).toContain("it stays on the runner");
    expect(rows[0]?.agentNotice?.level).toBe("warning");
});

test.each<[string, MovedBy, string]>([
    ["a person", { kind: "person", name: "Ada" }, 'Ada moved this chat here from the runner "omen", with its work. It goes on in this sandbox'],
    ["another chat's agent", { kind: "agent", title: "Win at Settlers", why: "it needs\nthe owner's computer" }, `The agent of "Win at Settlers" moved this chat here from the runner "omen", with its work: it needs the owner's computer. It goes on`],
    ["its own agent", { kind: "ownAgent", why: "it drives marta's screen." }, `Its own agent moved this chat here from the runner "omen", with its work: it drives marta's screen. It goes on`],
    ["the sandbox", { kind: "sandbox", why: "the runner's build is too old" }, `The sandbox moved this chat here from the runner "omen", with its work: the runner's build is too old. It goes on`],
])("the record says %s moved it, and why", async (_who, by, words) => {
    const { services, rows } = fakeServices();
    await moveConversationHere(services, "c1", by);
    expect(rows[0]?.text).toStartWith(words);
});

test("only an older build, on a conversation a turn ran of, would keep any of its work", () => {
    const { services: older } = fakeServices({ capabilities: [] });
    expect(leftBehind(older, entry())).toContain('The runner "omen"');
    expect(leftBehind(older, { placement, totals: unstubbed<PersistedAgent["totals"]>("totals", { turns: 0 }) })).toBeUndefined();
    expect(leftBehind(older, { placement: { kind: "main" }, totals: entry().totals })).toBeUndefined();
    expect(leftBehind(fakeServices().services, entry())).toBeUndefined();
});
