import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { pathExists } from "@intentic/base/fs";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { undoneRef } from "../../../git/agent-refs.js";
import { AGENT_GIT_AUTHOR } from "../../../git-identity.js";
import type { DomainEventMap, DomainEventName } from "../../../seams/domain-events.js";
import { openConversationsDb } from "../../../store/conversations-db.js";
import { createFleet } from "../../registry/agents-registry.js";
import { fleetStoreOver } from "../../registry/agents-registry.testing.js";
import { type IsolatedAgent, isIsolated } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { landAgent, type LandOutcome } from "../land.js";
import { createLandedPresences } from "../landed-presence.js";
import { createAgentOrigins } from "../origins.js";
import { createLandStandings } from "../standing.js";
import { syncBeforeLand, syncConversation } from "../sync.js";
import { commitFiles, type Files, headOf, landWorkspace, lines, logger, read, sh, write } from "../tests/land-workspace.testing.js";
import { VERSION } from "../tests/version-daemon.testing.js";
import { settleLanding } from "../version-landed.js";
import { undoableUpdates } from "./landed-updates.js";
import { redoUndone, undoLanded, UndoMovedError } from "./undo.js";
import { undoneNote } from "./undone-note.js";

// A sandbox with sessions in it, over real git and a real registry: each lands as a turn's close does (the sync, the land,
// the record), and where lands are kept in history by themselves, the version commit after it.

const PRESS = { by: { email: "ada@example.com", name: "Ada" }, signer: AGENT_GIT_AUTHOR };

const sandboxOf = async (sessions: readonly string[], { files = { "app.ts": lines(), "kept.ts": "kept\n" }, nested }: { files?: Files; nested?: Files } = {}) => {
    const { work, worktrees } = await landWorkspace({ ...files, ...(nested === undefined ? {} : { ".gitignore": "inner/\n" }) });
    const inner = join(work, "inner");
    if (nested !== undefined) {
        await mkdir(inner, { recursive: true });
        await sh(inner, "init", "-q", "--initial-branch=main");
        await commitFiles(inner, nested, "inner baseline");
    }
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    const rows: IsolatedAgent[] = [];
    for (const id of sessions) {
        const { repos } = await worktrees.ensure(id, []);
        rows.push(isolatedAgent(repos, { id, createdAt: Date.now() - 60_000, social: { title: { text: `the work of ${id}`, source: "user" }, reactions: [] } }));
    }
    store.agents.save(rows);
    const { agents, conversations } = createFleet(store, createLandStandings(worktrees), createLandedPresences(worktrees, logger, createExpiryTracker()));
    await agents.init();
    let versioned = false;
    const heard: { [K in DomainEventName]?: DomainEventMap[K][] } = {};
    const services = unstubbed<Services>("services", {
        agents,
        conversations,
        events: unstubbed<Services["events"]>("events", {
            publish: (name, event) => {
                ((heard[name] ??= []) as (typeof event)[]).push(event);
            },
        }),
        agentWorktrees: worktrees,
        agentOrigins: createAgentOrigins({ agents, logger, expiry: createExpiryTracker() }),
        // SAFETY: the version commit and the back-up push read `rules` alone off the settings.
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ mode: versioned ? "hands-off" : "hands-on", rules: versioned ? [VERSION] : [] }) as never }),
        turnEngine: unstubbed<Services["turnEngine"]>("turnEngine", { roleModelIsSet: async () => false }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", { lastSaid: async () => undefined }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => undefined }),
        history: unstubbed<Services["history"]>("history", { snapshot: async () => undefined }),
        dependencies: unstubbed<Services["dependencies"]>("dependencies", { reconcileLand: async () => undefined }),
        runBuilds: unstubbed<Services["runBuilds"]>("runBuilds", { settled: async () => undefined }),
        logger,
    });
    const entry = (id: string): IsolatedAgent => {
        const found = agents.entry(id);
        if (found === undefined || !isIsolated(found)) {
            throw new Error(`no session ${id}`);
        }
        return found;
    };
    // What a turn does: the branch brought onto the main line, the files written, and the work landed.
    const turn = async (id: string, changes: { readonly root?: Files; readonly inner?: Files }): Promise<LandOutcome> => {
        const synced = async (): Promise<IsolatedAgent> => {
            await syncBeforeLand(worktrees, { id, repos: entry(id).placement.repos }, agents.recordWorktree);
            return entry(id);
        };
        await synced();
        await write(worktrees.worktreeDir(id, "root"), changes.root ?? {});
        await write(worktrees.worktreeDir(id, "inner"), changes.inner ?? {});
        const outcome = await landAgent(worktrees, await synced());
        await agents.recordLanded(id, outcome);
        return outcome;
    };
    const listed = async (id: string) => (await undoableUpdates(services, entry(id))).map(({ shown }) => shown);
    return {
        work,
        inner,
        worktrees,
        agents,
        services,
        heard,
        entry,
        turn,
        listed,
        // The same turn in a sandbox that keeps lands in history by itself.
        commits: async (id: string, changes: Parameters<typeof turn>[1], subject?: string): Promise<void> => {
            versioned = true;
            expect((await turn(id, changes)).landed).toBe(true);
            if (subject !== undefined) {
                await agents.setLandedSubject(id, { subject });
            }
            await settleLanding(services, id);
        },
        undo: async (id: string, count = 1) => undoLanded(services, id, (await listed(id)).slice(0, count).map(({ key }) => key), PRESS),
        redo: (id: string) => redoUndone(services, id, PRESS),
        card: (id: string): AgentSummary => agents.get(id)!,
        cwd: (id: string, repo = "root") => worktrees.worktreeDir(id, repo),
        status: (dir = work) => sh(dir, "status", "--porcelain"),
        subjects: async (dir = work) => (await sh(dir, "log", "--format=%s")).split("\n"),
    };
};

describe("work nothing has committed", () => {
    test("goes out of the files, new ones with it, and the owner's own edits stay, in the same file too", async () => {
        const box = await sandboxOf(["c1"]);
        await box.turn("c1", { root: { "app.ts": lines({ 2: "AGENT" }), "new/page.ts": "new\n" } });
        await write(box.work, { "app.ts": lines({ 2: "AGENT", 11: "OWNER" }), "own.ts": "mine\n" });

        const [update, ...rest] = await box.listed("c1");
        expect(rest).toEqual([]);
        expect(update).toMatchObject({ title: "the work of c1", files: 2, repos: ["root"], committed: false });
        expect(await box.undo("c1")).toEqual({ undone: true });

        expect(await read(box.work, "app.ts")).toBe(lines({ 11: "OWNER" }));
        expect(await pathExists(join(box.work, "new"))).toBe(false);
        expect(await box.status()).toBe("M app.ts\n?? own.ts");
        expect(await box.listed("c1")).toEqual([]);
    });

    test("staged or not, nothing of it stays behind", async () => {
        const box = await sandboxOf(["c1"]);
        await box.turn("c1", { root: { "app.ts": lines({ 2: "AGENT" }), "new.ts": "new\n" } });
        await write(box.work, { "kept.ts": "kept, and staged\n" });
        await sh(box.work, "add", "-A");
        await box.undo("c1");
        expect(await box.status()).toBe("M  kept.ts");
    });

    test("is refused whole where somebody has written over it since, naming the file", async () => {
        const box = await sandboxOf(["c1"]);
        await box.turn("c1", { root: { "app.ts": lines({ 2: "AGENT" }), "new.ts": "new\n" } });
        await write(box.work, { "app.ts": lines({ 2: "OWNER OVER AGENT" }) });
        expect(await box.undo("c1")).toEqual({ undone: false, conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "workspace" }], clean: 1, mainBranch: "main" }] });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "OWNER OVER AGENT" }));
        expect(await read(box.work, "new.ts")).toBe("new\n");
        expect(box.card("c1").undoable).toBe(true);
    });

    test("one session's leaves another's in the same file, and Land again puts it back as it was", async () => {
        const box = await sandboxOf(["c1", "c2"]);
        await box.turn("c1", { root: { "app.ts": lines({ 2: "ONE" }), "one.ts": "one\n" } });
        await box.turn("c2", { root: { "app.ts": lines({ 11: "TWO" }) } });
        const landed = await box.status();
        await box.undo("c1");
        expect(await read(box.work, "app.ts")).toBe(lines({ 11: "TWO" }));
        // Nothing of c2's was taken: its Undo still has all of it to take out.
        expect(await box.listed("c2")).toMatchObject([{ files: 1 }]);

        expect(await box.redo("c1")).toEqual({ landed: true, changed: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "ONE", 11: "TWO" }));
        expect(await box.status()).toBe(landed);
        // Landed again in every reading: on its branch, on its card, and to be undone again.
        expect(await read(box.cwd("c1"), "one.ts")).toBe("one\n");
        expect(box.card("c1")).toMatchObject({ status: "landed", undoable: true });
        expect(box.card("c1").landedPresence).toBeUndefined();
        expect(await box.listed("c1")).toMatchObject([{ files: 2, committed: false }]);
        expect(await box.undo("c1")).toEqual({ undone: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 11: "TWO" }));
    });
});

describe("work already in history", () => {
    test("is reversed by a commit of its own, the newest update alone unless more are named", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "FIRST" }) } }, "feat: the first");
        await box.commits("c1", { root: { "app.ts": lines({ 2: "FIRST", 11: "SECOND" }), "new.ts": "new\n" } }, "feat: the second");
        const landed = await headOf(box.work);
        expect(await box.listed("c1")).toMatchObject([
            { title: "feat: the second", files: 2, committed: true },
            { title: "feat: the first", files: 1, committed: true },
        ]);

        expect(await box.undo("c1")).toEqual({ undone: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "FIRST" }));
        expect(await box.status()).toBe("");
        expect((await box.subjects())[0]).toBe('Revert "feat: the second"');
        expect(await sh(box.work, "log", "-1", "--format=%b")).toBe(`This reverts commit ${landed}.`);
        expect(await box.listed("c1")).toMatchObject([{ title: "feat: the first" }]);
        expect(box.card("c1")).toMatchObject({ undoable: true, landedPresence: { landed: 3, present: 1, undone: true, removedBy: { kind: "person", email: "ada@example.com", name: "Ada" } } });

        expect(await box.undo("c1")).toEqual({ undone: true });
        expect(await read(box.work, "app.ts")).toBe(lines());
        expect(box.card("c1").undoable).toBeUndefined();

        // Both come back with the one press, and can be undone again.
        expect(await box.redo("c1")).toEqual({ landed: true, changed: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "FIRST", 11: "SECOND" }));
        expect((await box.subjects()).slice(0, 2)).toEqual(['Reapply "feat: the second"', 'Reapply "feat: the first"']);
        expect(await box.listed("c1")).toMatchObject([{ title: "feat: the second" }, { title: "feat: the first" }]);
        expect(await box.undo("c1", 2)).toEqual({ undone: true });
        expect(await read(box.work, "app.ts")).toBe(lines());
    });

    test("later work on the same lines refuses it, and nothing at all is written", async () => {
        const box = await sandboxOf(["c1", "c2"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "ONE" }), "new.ts": "new\n" } });
        await box.commits("c2", { root: { "app.ts": lines({ 2: "TWO, OVER ONE" }) } });
        const head = await headOf(box.work);
        expect(await box.undo("c1")).toEqual({ undone: false, conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 1, mainBranch: "main" }] });
        expect(await headOf(box.work)).toBe(head);
        expect(await box.status()).toBe("");
        expect(box.card("c1").landedPresence).toBeUndefined();
    });

    test("an edit of the owner's in one of its files refuses it, and one elsewhere is left alone, staged or not", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "AGENT" }) } });
        await write(box.work, { "app.ts": lines({ 2: "AGENT", 11: "OWNER" }) });
        expect((await box.undo("c1")).conflicts).toMatchObject([{ paths: [{ path: "app.ts", reason: "workspace" }] }]);
        await sh(box.work, "checkout", "--", "app.ts");
        await write(box.work, { "kept.ts": "staged\n", "own.ts": "mine\n" });
        await sh(box.work, "add", "kept.ts");
        expect(await box.undo("c1")).toEqual({ undone: true });
        expect(await box.status()).toBe("M  kept.ts\n?? own.ts");
    });

    test("a commit it shares with another session names that one", async () => {
        const box = await sandboxOf(["c1", "c2"]);
        await box.turn("c1", { root: { "one.ts": "one\n" } });
        await box.turn("c2", { root: { "two.ts": "two\n" } });
        await sh(box.work, "add", "-A");
        await sh(box.work, "commit", "-q", "-m", "feat: both\n\nConversation-Id: c1\nConversation-Id: c2");
        expect(await box.listed("c1")).toMatchObject([{ title: "feat: both", files: 2, with: [{ id: "c2", title: "the work of c2" }] }]);
    });

    test("with more of it uncommitted on top, both halves go together and come back together", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "FIRST" }) } }, "feat: the first");
        await box.turn("c1", { root: { "app.ts": lines({ 2: "FIRST, AGAIN" }) } });
        expect(await box.listed("c1")).toMatchObject([{ committed: false }, { committed: true }]);
        expect(await box.undo("c1", 2)).toEqual({ undone: true });
        expect(await read(box.work, "app.ts")).toBe(lines());
        expect(await box.status()).toBe("");
        expect(await box.redo("c1")).toEqual({ landed: true, changed: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "FIRST, AGAIN" }));
    });
});

test("one land across two repositories is one update, and a repository that refuses holds the other back", async () => {
    const box = await sandboxOf(["c1"], { nested: { "lib.ts": lines() } });
    await box.commits("c1", { root: { "app.ts": lines({ 2: "AGENT" }) }, inner: { "lib.ts": lines({ 2: "AGENT" }) } }, "feat: both sides");
    expect(await box.listed("c1")).toMatchObject([{ title: "feat: both sides", files: 2, repos: ["root", "inner"] }]);
    const heads = [await headOf(box.work), await headOf(box.inner)];

    await write(box.inner, { "lib.ts": lines({ 2: "OWNER" }) });
    expect((await box.undo("c1")).conflicts).toMatchObject([{ repo: "inner", paths: [{ path: "lib.ts" }] }]);
    expect([await headOf(box.work), await headOf(box.inner)]).toEqual(heads);
    expect(await read(box.work, "app.ts")).toBe(lines({ 2: "AGENT" }));

    await sh(box.inner, "checkout", "--", "lib.ts");
    expect(await box.undo("c1")).toEqual({ undone: true });
    expect([await read(box.work, "app.ts"), await read(box.inner, "lib.ts")]).toEqual([lines(), lines()]);
    expect(box.heard["landing.reversed"]).toMatchObject([{ conversationId: "c1", repos: [{ repo: "root", from: heads[0] }, { repo: "inner", from: heads[1] }] }]);
});

test("a list that no longer stands is refused rather than read as the newest", async () => {
    const box = await sandboxOf(["c1"]);
    await box.commits("c1", { root: { "app.ts": lines({ 2: "FIRST" }) } });
    const seen = (await box.listed("c1")).map(({ key }) => key);
    await box.commits("c1", { root: { "app.ts": lines({ 2: "SECOND" }) } });
    const head = await headOf(box.work);
    await expect(undoLanded(box.services, "c1", seen, PRESS)).rejects.toBeInstanceOf(UndoMovedError);
    expect(await headOf(box.work)).toBe(head);
});

// The branch is what a next land is measured from: whatever it kept of the undone work would come back with it.
describe("the session after its work was undone", () => {
    test.each([
        { says: "uncommitted", land: "turn" as const },
        { says: "in history", land: "commits" as const },
    ])("goes on without it, $says, and its next land brings none of it back", async ({ land }) => {
        const box = await sandboxOf(["c1"]);
        await box[land]("c1", { root: { "app.ts": lines({ 2: "UNWANTED" }), "unwanted.ts": "x\n" } });
        await box.undo("c1");
        expect(await read(box.cwd("c1"), "app.ts")).toBe(lines());
        expect(await pathExists(join(box.cwd("c1"), "unwanted.ts"))).toBe(false);

        await box.turn("c1", { root: { "app.ts": lines({ 5: "WANTED" }) } });
        expect(await read(box.work, "app.ts")).toBe(lines({ 5: "WANTED" }));
        expect(await pathExists(join(box.work, "unwanted.ts"))).toBe(false);
        // What was undone is history now: Land again has nothing left to put back.
        expect(box.card("c1").landedPresence).toBeUndefined();
        expect(await box.redo("c1")).toEqual({ landed: false, changed: false });
    });

    test("work it holds past its last land stays on its branch", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "UNWANTED" }) } });
        await write(box.cwd("c1"), { "held.ts": "held\n" });
        await box.undo("c1");
        expect(await read(box.cwd("c1"), "held.ts")).toBe("held\n");
        expect(await read(box.cwd("c1"), "app.ts")).toBe(lines());
    });

    test("with its checkout gone, the next sync lets go of it", async () => {
        const box = await sandboxOf(["c1"]);
        await box.turn("c1", { root: { "app.ts": lines({ 2: "UNWANTED" }) } });
        await box.worktrees.retire("c1", box.entry("c1").placement.repos, "the work of c1");
        await box.undo("c1");
        expect(await read(box.work, "app.ts")).toBe(lines());
        const { repos } = box.entry("c1").placement;
        await box.worktrees.ensure("c1", []);
        await syncConversation(box.worktrees, "c1", repos, undefined);
        expect(await read(box.cwd("c1"), "app.ts")).toBe(lines());
    });

    test("a turn that changed nothing leaves the way back standing", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "AGENT" }) } });
        await box.undo("c1");
        await box.turn("c1", {});
        expect(box.card("c1").landedPresence).toMatchObject({ undone: true });
        expect(await box.redo("c1")).toEqual({ landed: true, changed: true });
        expect(await read(box.work, "app.ts")).toBe(lines({ 2: "AGENT" }));
    });

    test("its next turn is told once what went, and by whose hand", async () => {
        const box = await sandboxOf(["c1"]);
        await box.commits("c1", { root: { "app.ts": lines({ 2: "FIRST" }) } }, "feat: the first");
        const landed = (await headOf(box.work)).slice(0, 10);
        expect(undoneNote(box.entry("c1"))).toBeUndefined();
        await box.undo("c1");
        const note = undoneNote(box.entry("c1"));
        expect(note?.text).toContain("Ada took work you landed back out of the workspace");
        expect(note?.text).toContain(`- \`root\`: ${landed} "feat: the first", reverted by ${(await headOf(box.work)).slice(0, 10)}`);
        expect(undoneNote({ ...box.entry("c1"), answeredAt: Date.now() + 1 })).toBeUndefined();
    });

    test("what was never committed is kept where the note says", async () => {
        const box = await sandboxOf(["c1"]);
        await box.turn("c1", { root: { "new.ts": "new\n" } });
        await box.undo("c1");
        expect(undoneNote(box.entry("c1"))?.text).toContain(`1 uncommitted file, kept at \`${undoneRef("agent/c1")}\``);
        expect(await sh(box.work, "show", `${undoneRef("agent/c1")}:new.ts`)).toBe("new");
    });
});
