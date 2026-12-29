import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { LandConflict } from "@intentic/sandbox-contract/schemas/agents";
import type { WorkspaceEvent } from "@intentic/sandbox-contract/schemas/automations";
import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { landConflictPrompt } from "@intentic/sandbox-contract/events/land-conflict";
import type { Services } from "../../../composition.js";
import type { ConversationWorktree } from "../../../conversations/worktrees/worktrees.js";
import { gitOut, realCheckout, recordingLogger } from "../../../harness/route-fakes.testing.js";
import { recordingTurnStores, services } from "../../../harness/route-services.testing.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { type LandBooks, type LandingHooks, landTurn } from "../../../conversations/land/turn-landing.js";
import { placedTurn, runnerPlacement } from "./turn-placement.js";
import { type WorktreeRun, worktreePlacement, type WorktreeSteps } from "./worktree-placement.js";

// The placements over real git, for the paths a whole turn through the routes does not reach: a runner's mirror, a
// pinned workflow step, a fork that starts from its source's files, and a land whose last rebase fails.

const tempDirs: string[] = [];
afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

// A real checkout, removed after the test that made it, with a conversation already begun on it.
const begun = async (id: string, change: { readonly runner?: string } = {}, extra: Parameters<typeof services>[0] = {}) => {
    const made = await realCheckout(id);
    tempDirs.push(made.root);
    const recorded = recordingTurnStores();
    const { lines, logger } = recordingLogger();
    const deps = services({ ...recorded.overrides, logger, agentWorktrees: made.worktrees, ...extra });
    await beginTurn(
        deps.conversations,
        { conversationId: id, isolated: true, prompt: "ship it", profile: { agent: "claude", harness: "native" }, ...change },
        1,
    );
    const base = await gitOut(made.work, "rev-parse", "HEAD");
    // What composing the worktree records, which is what a land reads its repos from.
    await deps.agents.recordWorktree(id, [{ repo: "root", base }]);
    const composed: ConversationWorktree = {
        cwd: made.worktree,
        branch: `agent/${id}`,
        repos: [{ repo: "root", base }],
        fence: undefined,
        elsewhere: [],
    };
    return { ...made, deps, writes: recorded.writes, lines, base, composed };
};

const drain = async (frames: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const out: AgentEvent[] = [];
    for await (const frame of frames) {
        out.push(frame);
    }
    return out;
};

const body = (frames: readonly AgentEvent[]) =>
    async function* (): AsyncGenerator<AgentEvent> {
        yield* frames;
    };

// The worktree's steps with the land's hand-offs recorded; `run` is what receives the worktree the turn runs in.
const stepsOf = (composed: ConversationWorktree, runs: WorktreeRun[], bases: unknown[] = []): WorktreeSteps => ({
    compose: async (base) => {
        bases.push(base);
        return composed;
    },
    versionMain: async () => [],
    run: (worktree) => {
        runs.push(worktree);
        return body([{ kind: "done" }])();
    },
    settleLanding: () => {},
    resolveConflict: () => {},
});

const HOOKS: LandingHooks = { settleLanding: () => {}, resolveConflict: () => {} };

test("a runner's mirror is announced under its runner, anchored for a rewind, and settled in `measure` after the remote turn", async () => {
    const { deps, writes, worktree, work, composed, base } = await begun("mirror", { runner: "r-1" });
    // What the runner delivered, still sitting in the mirror.
    await writeFile(join(worktree, "app.ts"), "line one\nthe runner's work\n");
    const dispatched: ConversationWorktree[] = [];
    const placement = runnerPlacement(
        deps,
        { input: { prompt: "ship it" }, conversationId: "mirror", snapshot: { conversationId: "mirror", index: 2 }, runner: "r-1" },
        {
            ...HOOKS,
            compose: async () => composed,
            dispatch: (mirror) => {
                dispatched.push(mirror);
                return body([{ kind: "delta", text: "remote" }, { kind: "done" }])();
            },
        },
    );

    const frames = await drain(placedTurn(deps.conversations, "mirror", placement));

    expect(frames).toStrictEqual([
        { kind: "worktree", branch: "agent/mirror", base: base.slice(0, 7), remote: "r-1" },
        { kind: "checkpoint", id: "worktree:2", index: 2 },
        { kind: "delta", text: "remote" },
        { kind: "done" },
    ]);
    expect(dispatched).toStrictEqual([composed]);
    const anchor = await gitOut(worktree, "rev-parse", "HEAD");
    expect(writes.checkpoints).toStrictEqual([
        { conversationId: "mirror", index: 2, checkpoint: { kind: "worktree", repos: [{ repo: "root", base: anchor }] } },
    ]);
    expect(await gitOut(worktree, "log", "-1", "--format=%s")).toBe("Agent: before this turn");
    expect(writes.spans.filter(({ name }) => name === "agent.land")).toStrictEqual([
        { name: "agent.land", attrs: { id: "mirror", mode: "measure", span: "outstanding" } },
    ]);
    expect(await gitOut(work, "status", "--porcelain")).toBe("");
});

// A RUNNER'S FINISHED WORK LANDS AS A LOCAL TURN'S DOES. Until 2026-12-27 it always waited for a press, so a hands-off
// sandbox asked for Accept on every conversation it had placed on another machine (cart-r4pe).
describe("a runner's finished turn", () => {
    const FINISHED: AgentEvent = { kind: "landed", landed: false, held: true };
    const REMOTE: readonly AgentEvent[] = [{ kind: "delta", text: "remote" }, { kind: "done" }];

    const commitIn = async (dir: string, message: string): Promise<void> => {
        await gitOut(dir, "add", "-A");
        await gitOut(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", message);
    };

    interface Remote {
        readonly rules?: readonly Rule[];
        // The conversation's own answer to landing by itself.
        readonly autoLand?: boolean;
        readonly prompt?: string;
        readonly frames?: readonly AgentEvent[];
        readonly signal?: AbortSignal;
        // What the turn did in its checkout, committed on the runner; its own line in app.ts unless said.
        readonly works?: (worktree: string) => Promise<void>;
        // What happened on the main line while the turn ran.
        readonly meanwhile?: (work: string) => Promise<void>;
    }

    const itsLine = async (worktree: string): Promise<void> => {
        await writeFile(join(worktree, "app.ts"), "line one\nthe runner's work\n");
        await commitIn(worktree, "the runner's commit");
    };

    const onRunner = (id: string, { rules = handsOffRules([]) }: Remote = {}) =>
        begun(id, { runner: "r-1" }, { sandboxSettings: { get: async () => ({ rules }) as Awaited<ReturnType<Services["sandboxSettings"]["get"]>> } });

    const ran = async (id: string, remote: Remote = {}) => {
        const made = await onRunner(id, remote);
        if (remote.autoLand !== undefined) {
            await made.deps.agents.setAutoLand(id, remote.autoLand);
        }
        return turnOn(made, id, remote);
    };

    const turnOn = async (
        made: Awaited<ReturnType<typeof onRunner>>,
        id: string,
        { prompt = "ship it", frames = [...REMOTE, FINISHED], signal, works = itsLine, meanwhile }: Remote = {},
    ) => {
        const settled: string[] = [];
        const handedBack: (readonly LandConflict[] | undefined)[] = [];
        const emitted: WorkspaceEvent[] = [];
        made.deps.events.subscribe("workspace", (event) => void emitted.push(event));
        const placement = runnerPlacement(
            made.deps,
            { input: { prompt }, conversationId: id, snapshot: { conversationId: id, index: 0 }, runner: "r-1", signal },
            {
                settleLanding: (conversationId) => void settled.push(conversationId),
                resolveConflict: (_id, conflicts) => void handedBack.push(conflicts),
                compose: async () => made.composed,
                dispatch: () =>
                    (async function* (): AsyncGenerator<AgentEvent> {
                        // Committed on the runner and delivered into the mirror before the turn's end is relayed.
                        await works(made.worktree);
                        await meanwhile?.(made.work);
                        yield* frames;
                    })(),
            },
        );
        const heard = await drain(placedTurn(made.deps.conversations, id, placement));
        return {
            ...made,
            settled,
            handedBack,
            emitted: emitted.filter(({ event }) => event === "agent.landed"),
            landed: heard.filter(({ kind }) => kind === "landed"),
            tree: await gitOut(made.work, "status", "--porcelain"),
            // What the card reads of the branch: the measured work, and what a refused land clashed on.
            onCard: made.deps.agents.entry(id)?.landing,
        };
    };

    test("lands by itself where the sandbox lands finished work, rebased onto what the main line gained, and is saved", async () => {
        const turn = await ran("lands", {
            meanwhile: async (work) => {
                await writeFile(join(work, "other.ts"), "someone else's work\n");
                await commitIn(work, "meanwhile");
            },
        });
        // Said once, by this sandbox: the runner's own "held" is never relayed.
        expect(turn.landed).toMatchObject([{ landed: true }]);
        expect(turn.tree).toBe("M app.ts");
        expect(turn.settled).toStrictEqual(["lands"]);
        const main = await gitOut(turn.work, "rev-parse", "HEAD");
        expect(await gitOut(turn.worktree, "merge-base", "HEAD", main)).toBe(main);
        expect(turn.emitted).toMatchObject([{ agentId: "lands", branch: "agent/lands", repos: [{ repo: "root", from: main }] }]);
        // Landed once: the close measures nothing a second time.
        expect(turn.writes.spans.filter(({ name }) => name === "agent.land").map(({ attrs }) => attrs)).toStrictEqual([{ id: "lands", mode: "check", span: "outstanding" }]);
    });

    test.each<[string, Remote]>([
        ["its conversation is kept separate", { autoLand: false }],
        ["the sandbox lands nothing by itself", { rules: [] }],
    ])("waits on its branch, said so once, where %s", async (_why, remote) => {
        const turn = await ran("held", remote);
        expect(turn.landed).toStrictEqual([{ kind: "landed", landed: false, held: true }]);
        expect(turn).toMatchObject({ tree: "", settled: [], onCard: { diff: { files: 1 } } });
    });

    test.each<[string, Remote]>([
        ["failed", { frames: [{ kind: "error", message: "died" }, { kind: "done" }, FINISHED] }],
        ["was stopped", { signal: AbortSignal.abort() }],
        // Its own job goes on there, or its work never arrived: the dispatch relays no `landed` frame for either.
        ["was never said to be finished", { frames: REMOTE }],
    ])("lands nothing when it %s, and its work still reads on the card", async (_how, remote) => {
        const turn = await ran("unlanded", remote);
        expect(turn).toMatchObject({ landed: [], tree: "", settled: [], onCard: { diff: { files: 1 } } });
    });

    const clash = async (work: string): Promise<void> => {
        await writeFile(join(work, "app.ts"), "line one\nthe owner's line\n");
        await commitIn(work, "the same line, meanwhile");
    };
    const CLASHED: LandConflict[] = [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0 }];

    test("hands a clash with the main line back to its conversation once, and leaves the tree alone", async () => {
        const first = await ran("clashes", { meanwhile: clash });
        expect(first.landed).toMatchObject([{ landed: false, conflicts: [{ repo: "root" }] }]);
        expect(first.handedBack).toHaveLength(1);
        expect(first).toMatchObject({ tree: "", settled: [], onCard: { conflicts: [{ repo: "root" }] } });

        const again = await ran("clashes-again", { meanwhile: clash, prompt: landConflictPrompt(CLASHED) });
        expect(again).toMatchObject({ handedBack: [], tree: "", onCard: { conflicts: [{ repo: "root" }] } });
    });

    // 2026-12-29 (cosmos-pfa7): the resolve was done as asked while two other conversations landed in the same files, and
    // their clash waited on the card for a person to press Resolve a second time.
    test("hands a resolve turn's clash back too when the main line moved again under what it resolved, never one it left standing", async () => {
        const id = "keeps-moving";
        const made = await onRunner(id);
        const mainLine = (line: string) => async (work: string): Promise<void> => {
            await writeFile(join(work, "app.ts"), `line one\n${line}\n`);
            await commitIn(work, line);
        };
        // The agent's half of a resolve: its branch on the main line as it stands, holding both sides.
        const resolves = async (worktree: string): Promise<void> => {
            await gitOut(worktree, "reset", "-q", "--hard", "main");
            await itsLine(worktree);
        };
        const prompt = landConflictPrompt(CLASHED);
        expect((await turnOn(made, id, { meanwhile: mainLine("the owner's line") })).handedBack).toHaveLength(1);
        expect((await turnOn(made, id, { prompt, works: resolves, meanwhile: mainLine("another conversation's line") })).handedBack).toMatchObject([
            [{ repo: "root", paths: [{ path: "app.ts" }] }],
        ]);
        // A turn that resolved nothing meets the clash it was sent for, however far the main line went on meanwhile.
        const stuck = await turnOn(made, id, { prompt, works: async () => {}, meanwhile: mainLine("a third line") });
        expect(stuck).toMatchObject({ handedBack: [], tree: "", onCard: { conflicts: [{ repo: "root" }] } });
        // Resolved with nothing new in the way, it lands.
        expect(await turnOn(made, id, { prompt, works: resolves })).toMatchObject({ handedBack: [], landed: [{ landed: true }], tree: "M app.ts" });
    });
});

test("a pinned workflow step runs on its run's snapshot, and is never rebased onto the main line", async () => {
    const { deps, writes, work, composed, base } = await begun("pinned");
    // The main line moves; the step must not follow it.
    await writeFile(join(work, "other.ts"), "someone else's work\n");
    await gitOut(work, "add", "-A");
    await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "meanwhile");
    const runs: WorktreeRun[] = [];
    const bases: unknown[] = [];
    const emitted: WorkspaceEvent[] = [];
    deps.events.subscribe("workspace", (event) => void emitted.push(event));
    const snapshot = [{ repo: "root", base }];
    const placement = worktreePlacement(
        deps,
        {
            input: { prompt: "step", conversationId: "pinned", worktreeBase: snapshot, autoLand: false },
            conversationId: "pinned",
            snapshot: { conversationId: "pinned", index: 0 },
            signal: undefined,
        },
        stepsOf(composed, runs, bases),
    );

    const frames = await drain(placedTurn(deps.conversations, "pinned", placement));

    expect(bases).toStrictEqual([snapshot]);
    expect(frames[0]).toStrictEqual({ kind: "worktree", branch: "agent/pinned", base: base.slice(0, 7), unenforced: true });
    expect(runs.map(({ id, cwd, fence, synced }) => ({ id, cwd, fence, synced }))).toStrictEqual([
        { id: "pinned", cwd: composed.cwd, fence: undefined, synced: [] },
    ]);
    expect(await runs[0]?.resync()).toBeUndefined();
    expect(writes.spans.filter(({ name }) => name === "agent.sync")).toStrictEqual([]);
    expect(emitted).toStrictEqual([
        {
            event: "turn.settled",
            agentId: "pinned",
            title: "Ship it",
            branch: "agent/pinned",
            outcome: "idle",
            repos: [{ repo: "root", from: base, dir: composed.cwd }],
        },
    ]);
});

// 2026-12-29: every repository's lock was taken as a turn opened, to find that nearly none held an edit of the owner's.
test("a turn opening asks for a version commit only where the main tree holds something to commit", async () => {
    const { deps, work, composed } = await begun("versioned");
    const asked: (readonly string[])[] = [];
    const open = async (): Promise<void> => {
        const turn = {
            input: { prompt: "go on", conversationId: "versioned", autoLand: false },
            conversationId: "versioned",
            snapshot: { conversationId: "versioned", index: 0 },
            signal: undefined,
        };
        const steps = { ...stepsOf(composed, []), versionMain: async (repos: readonly string[]) => asked.push(repos) };
        await drain(placedTurn(deps.conversations, "versioned", worktreePlacement(deps, turn, steps)));
    };
    await open();
    expect(asked).toEqual([]);

    await writeFile(join(work, "notes.md"), "the owner's\n");
    await open();
    expect(asked).toEqual([["root"]]);

    await gitOut(work, "add", "-A");
    await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "notes");
    await open();
    expect(asked).toHaveLength(1);

    // The daemon's own git reads no executable bits; the commit records one gained.
    await chmod(join(work, "app.ts"), 0o755);
    await open();
    expect(asked).toHaveLength(2);
});

// A rebase by hand leaves the last land's recorded tip off the branch's history; the land check once measured from such a
// tip and charged the land with everything main had gained since. The span starts where the branch sits on main instead.
test("a last land's tip the branch no longer descends from is not where the turn's span starts", async () => {
    const { deps, worktree, composed, base } = await begun("orphaned");
    await writeFile(join(worktree, "gone.ts"), "a land a rebase by hand rewrote\n");
    await gitOut(worktree, "add", "-A");
    await gitOut(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "landed, then rewritten");
    const orphan = await gitOut(worktree, "rev-parse", "HEAD");
    await gitOut(worktree, "reset", "-q", "--hard", base);
    await deps.agents.recordWorktree("orphaned", [{ repo: "root", base, landedTip: orphan }]);
    const emitted: WorkspaceEvent[] = [];
    deps.events.subscribe("workspace", (event) => void emitted.push(event));
    const placement = worktreePlacement(
        deps,
        {
            input: { prompt: "p", conversationId: "orphaned", worktreeBase: [{ repo: "root", base }], autoLand: false },
            conversationId: "orphaned",
            snapshot: { conversationId: "orphaned", index: 0 },
            signal: undefined,
        },
        stepsOf(composed, []),
    );

    await drain(placedTurn(deps.conversations, "orphaned", placement));

    expect(emitted.filter((event) => event.event === "turn.settled").map((event) => event.repos)).toStrictEqual([[{ repo: "root", from: base, dir: composed.cwd }]]);
});

test("a fork wanting its source's files composes from the source's own anchored commits", async () => {
    const source = [{ repo: "root", base: "d".repeat(40) }];
    const { turnCheckpoints } = services(recordingTurnStores().overrides);
    const { deps, composed } = await begun(
        "forked",
        {},
        {
            turnCheckpoints: {
                ...turnCheckpoints,
                of: async (id: string, index: number) => (id === "source" && index === 3 ? { kind: "worktree" as const, repos: source } : undefined),
            },
        },
    );
    const bases: unknown[] = [];
    const placement = worktreePlacement(
        deps,
        {
            input: { prompt: "again", conversationId: "forked", forkOf: { conversationId: "source", keep: 3, files: "then" }, autoLand: false },
            conversationId: "forked",
            snapshot: { conversationId: "forked", index: 0 },
            signal: undefined,
        },
        stepsOf(composed, [], bases),
    );

    await drain(placedTurn(deps.conversations, "forked", placement));

    expect(bases).toStrictEqual([source]);
});

// What happened to ci-fix-intentic-36461135033-attempt2: asked for a second fix, the agent cut a branch of its own from
// the remote and committed there. Land read agent/<id>, which had stopped moving, so the work was stranded on a branch
// nobody lands. The turn's close now carries it back, and the copy stays where the agent put it.
test("a turn that moved its copy to a branch cut from the remote still lands what it committed there", async () => {
    const { deps, work, worktree, composed } = await begun("strayed");
    await writeFile(join(work, "remote-only.ts"), "on origin, not the owner's tree\n");
    await gitOut(work, "add", "-A");
    await gitOut(work, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "remote only");
    await gitOut(work, "update-ref", "refs/remotes/origin/main", "HEAD");
    await gitOut(work, "reset", "-q", "--hard", "HEAD~1");
    const placement = worktreePlacement(
        deps,
        {
            input: { prompt: "and fix the perf job", conversationId: "strayed", autoLand: true },
            conversationId: "strayed",
            snapshot: { conversationId: "strayed", index: 0 },
            signal: undefined,
        },
        {
            ...stepsOf(composed, []),
            run: () =>
                (async function* (): AsyncGenerator<AgentEvent> {
                    await gitOut(worktree, "checkout", "-q", "-B", "agent/perf-chat-typing", "origin/main");
                    await writeFile(join(worktree, "app.ts"), "line one\nthe perf fix\n");
                    await gitOut(worktree, "add", "-A");
                    await gitOut(worktree, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "fix perf");
                    yield { kind: "done" };
                })(),
        },
    );

    await drain(placedTurn(deps.conversations, "strayed", placement));

    expect(await gitOut(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe("agent/perf-chat-typing");
    expect(await gitOut(work, "log", "-1", "--format=%s", "agent/strayed")).toBe("fix perf");
    expect(await gitOut(work, "status", "--porcelain")).toBe("M app.ts");
    expect(await gitOut(work, "diff")).toContain("+the perf fix");
});

test("a land whose last rebase fails still lands, on the old base, and says why", async () => {
    const { deps, lines, worktree, writes } = await begun("stale");
    await writeFile(join(worktree, "app.ts"), "line one\nthe agent's work\n");
    const books: LandBooks = { span: [{ repo: "root", from: "a", dir: worktree }], branch: "agent/stale", outcome: undefined, reconciled: false };
    const turn = {
        conversationId: "stale",
        prompt: "ship it",
        autoLand: false,
        failed: false,
        aborted: false,
        wake: "none" as const,
        sync: async () => {
            throw new Error("rebase refused");
        },
    };

    const frames = await drain(landTurn(deps, { settleLanding: () => {}, resolveConflict: () => {} }, turn, books));

    expect(frames).toStrictEqual([{ kind: "landed", landed: false, held: true }]);
    expect(books).toMatchObject({ reconciled: true, outcome: "ready" });
    expect(
        lines.filter(({ message }) => message === "agents: pre-land sync failed, landing on the old base").map(({ level, id }) => ({ level, id })),
    ).toStrictEqual([{ level: "warn", id: "stale" }]);
    expect(writes.spans.filter(({ name }) => name === "agent.land")).toStrictEqual([
        { name: "agent.land", attrs: { id: "stale", mode: "measure", span: "outstanding" } },
    ]);
});
