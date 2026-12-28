import { IN_MEMORY } from "@intentic/base/sqlite";
import { observeGitCommands } from "@intentic/base/git";
import type { ActivityEvent } from "@intentic/sandbox-contract/schemas/activity";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../composition.js";
import type { Said } from "../../seams/turn-starter.js";
import { openConversationsDb } from "../../store/conversations-db.js";
import { NO_QUEUE } from "../actor/conversation-queue.js";
import { createFilesInFlight } from "../files-in-flight.js";
import { unlandedPaths } from "../land/branch/unlanded-paths.js";
import { commitFiles, headOf, landConversation, lines, logger, sh } from "../land/tests/land-workspace.testing.js";
import { fleetStoreOver, memoryFleet } from "../registry/agents-registry.testing.js";
import type { IsolatedAgent } from "../registry/agents-store.js";
import { isolatedAgent } from "../registry/agents-store.testing.js";
import { landMarksOf } from "../registry/land-marks.js";
import { createDriftWatch, type DriftDeps } from "./branch-drift.js";
import { DRIFT_OPENING } from "./branch-drift-news.js";

// Pins held work found no longer merging into the line it lands on when that line moves, not at its land: tried only
// where the move touched one of its files, told once per finding, and a resolve turn asked once per drift, only where
// the conversation's work lands by itself.

// A workspace with one conversation whose finished work (line two of app.ts) waits on its branch.
const setup = async (overrides: Partial<IsolatedAgent> = {}, runner?: string) => {
    const { work, worktrees, cwd, conversation } = await landConversation({ "app.ts": lines(), "other.ts": "other\n" });
    await commitFiles(cwd, { "app.ts": lines({ 2: "the agent's" }) });

    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    const placed = isolatedAgent(conversation.repos, { id: "c1", ...overrides });
    if (runner !== undefined) {
        placed.placement = { ...placed.placement, runner };
    }
    store.agents.save([placed]);
    const { agents } = memoryFleet(store);
    await agents.init();
    const inFlight = createFilesInFlight({ agents, read: (entry) => unlandedPaths(worktrees, entry), logger });

    const notices: string[] = [];
    const activity: string[] = [];
    const wakes: Said[] = [];
    const deps = unstubbed<DriftDeps>("services", {
        logger,
        agents: unstubbed<Services["agents"]>("agents", { ids: agents.ids, entry: agents.entry, amendLandMarks: agents.amendLandMarks }),
        conversations: unstubbed<Services["conversations"]>("conversations", { state: () => undefined, queued: () => NO_QUEUE, running: () => false }),
        agentWorktrees: worktrees,
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            append: async (_agent: unknown, rows: readonly TranscriptRow[]) => void notices.push(...rows.map((row) => row.text)),
        }),
        activity: unstubbed<Services["activity"]>("activity", { append: async (event: Omit<ActivityEvent, "id" | "at">) => void activity.push(event.content ?? "") }),
        turns: unstubbed<Services["turns"]>("turns", {
            say: async (said: Said) => {
                wakes.push(said);
                return { delivered: "started" as const };
            },
        }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => SandboxSettingsSchema.parse({}) }),
        inFlight,
    });
    // Every merge a pass tries, by the commit it tried onto.
    const merges: string[] = [];
    observeGitCommands(({ args }) => {
        if (args.includes("merge-tree")) {
            merges.push(args.at(-2) ?? "");
        }
    });
    const watch = createDriftWatch(deps);
    const pass = async () => {
        await inFlight.refreshLive();
        await watch.pass();
        return landMarksOf(agents.entry("c1")).drift;
    };
    return { work, cwd, notices, activity, wakes, merges, pass };
};

// A commit on the main line's own line two, as a land's version commit names the conversation it landed for.
const landOnMain = (work: string, line: string, by: string): Promise<string> => commitFiles(work, { "app.ts": lines({ 2: line }) }, `landed\n\nConversation-Id: ${by}`);

test("a move that touches none of the branch's files is not tried; one that clashes is said once, and clears when it merges", async () => {
    const { work, cwd, notices, activity, wakes, merges, pass } = await setup();
    expect(await pass()).toBeUndefined();
    // The main line moves elsewhere: the last verdict stands at the new commit, with no merge tried.
    await commitFiles(work, { "other.ts": "moved\n" });
    expect(await pass()).toBeUndefined();
    expect(merges).toHaveLength(0);

    // Another conversation lands a change to the same line: tried, found, kept on the record and said, once.
    const onto = await landOnMain(work, "theirs", "c2");
    const drift = await pass();
    expect(merges).toHaveLength(1);
    expect(drift?.repos).toEqual([{ repo: "root", onto, paths: [{ path: "app.ts", by: ["c2"] }] }]);
    expect(drift?.asked).toBeUndefined();
    expect(notices).toEqual([expect.stringContaining("`c2`")]);
    expect(activity).toHaveLength(1);
    // Its work is held, not landing by itself: nothing starts a turn for it.
    expect(wakes).toHaveLength(0);

    // The line moves again on the same file: the record follows quietly, nothing is said twice.
    await landOnMain(work, "theirs again", "c3");
    expect((await pass())?.repos[0]?.paths).toEqual([{ path: "app.ts", by: ["c3", "c2"] }]);
    expect(notices).toHaveLength(1);

    // The agent takes the main line in: the branch merges again, and the mark goes.
    await sh(cwd, "merge", "-q", "-X", "ours", "-m", "take main", await headOf(work));
    expect(await pass()).toBeUndefined();
});

test("work that lands by itself is asked to resolve, once per drift; a resolve that did not take is only said", async () => {
    const { work, cwd, notices, wakes, pass } = await setup({ postures: { autoLand: true } });
    await landOnMain(work, "theirs", "c2");
    expect((await pass())?.asked).toBe(true);
    expect(wakes).toMatchObject([{ voice: "sandbox", turn: { conversationId: "c1", errand: "land-conflict" } }]);
    expect(wakes[0]?.turn.prompt.startsWith(DRIFT_OPENING)).toBe(true);
    expect(wakes[0]?.turn.prompt).toContain("app.ts (changed by `c2`, landed)");
    // The asking turn opened on its own words: no notice besides them.
    expect(notices).toHaveLength(0);

    // Its turn committed more and still clashes: said again, never asked again until it merges.
    await commitFiles(cwd, { "app.ts": lines({ 2: "the agent's second go" }) });
    await pass();
    expect(wakes).toHaveLength(1);
    expect(notices).toHaveLength(1);
});

test("a runner conversation's settled mirror is tried against the moving main line", async () => {
    const { work, notices, pass } = await setup({}, "omen");
    await landOnMain(work, "theirs", "c2");
    expect((await pass())?.repos[0]?.paths).toEqual([{ path: "app.ts", by: ["c2"] }]);
    expect(notices).toEqual([expect.stringContaining("`c2`")]);
});
