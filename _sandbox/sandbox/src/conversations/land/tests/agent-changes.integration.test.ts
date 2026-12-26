import { existsSync } from "node:fs";
import { join } from "node:path";
import { observeGitCommands } from "@intentic/base/git";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { discardPaths } from "../../../git/changes/changes-index.js";
import { useCheckoutFeed } from "../../../git/feed/checkout-feed.js";
import { type AgentArchiveDeps, sweepHeldCheckouts } from "../../registry/archive.js";
import type { IsolatedAgent } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import type { AgentWorktrees } from "../../worktrees/worktrees.js";
import { agentRepoReview, presentInMain } from "../agent-changes.js";
import { landAgent } from "../land.js";
import { createReviewReader } from "../review/review-cache.js";
import { reviewOf } from "../review/review.js";
import { commitAll, commitFiles, landConversation, lines, logger, read, sh, write } from "./land-workspace.testing.js";

// What a review says of work against the main tree: accept moves main's HEAD, discard moves nothing, and the agent branch
// is untouched by either, so which of a land's files are still there is read off content, never a sha.

// What the review route reads. No row here touches a workspace extension, so the approvals ledger is never read.
const reviewDeps = (agentWorktrees: AgentWorktrees) => ({
    agentWorktrees,
    branchCheckouts: unstubbed<Services["branchCheckouts"]>("branchCheckouts", {}),
    agents: unstubbed<Services["agents"]>("agents", {}),
    logger,
    config: { historyRoot: "" },
});

// Both review steps together: the rows, and how each stands against the main tree.
const review = async (worktrees: AgentWorktrees, entry: IsolatedAgent): Promise<{ rows: string[]; landed: string[]; absorbed: string[] }> => {
    const composed = entry.placement.repos[0]!;
    const paths = (await agentRepoReview(worktrees, entry, composed)).changes.map((change) => change.path);
    const present = await presentInMain(worktrees, entry, composed, paths);
    const rows = paths.filter((path) => !present.absorbed.has(path)).sort();
    return { rows, landed: rows.filter((path) => present.inWorkspace.has(path)), absorbed: [...present.absorbed].sort() };
};

// The review as the route serves it: which paths it lists and which of them it calls landed.
const served = async (worktrees: AgentWorktrees, entry: IsolatedAgent): Promise<{ rows: string[]; landed: string[] }> => {
    const changes = (await reviewOf(reviewDeps(worktrees), entry)).repos.flatMap((row) => row.changes);
    return { rows: changes.map((change) => change.path).sort(), landed: changes.flatMap((change) => (change.landed ? [change.path] : [])).sort() };
};

test("landed work is in the workspace until it is accepted into history or discarded, file by file", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), "other.ts": lines() });
    // An untracked add beside the tracked edits: `git diff` cannot see it, being in neither commit nor index.
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "other.ts": lines({ 2: "AGENT" }), "added.ts": "new file\n" });
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    const all = ["added.ts", "app.ts", "other.ts"];
    expect(await review(worktrees, landed)).toEqual({ rows: all, landed: all, absorbed: [] });

    await sh(work, "add", "app.ts", "added.ts");
    await sh(work, "commit", "-q", "-m", "keep two");
    await discardPaths(work, ["other.ts"]);
    expect(await review(worktrees, landed)).toEqual({ rows: ["other.ts"], landed: [], absorbed: ["added.ts", "app.ts"] });
});

test("what the agent wrote after its land is outstanding again, committed or not, though main has a file of that name", async () => {
    const { worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "added.ts": "first draft\n" });
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);

    await commitFiles(cwd, { "added.ts": "second draft\n" }, "turn two");
    await write(cwd, { "app.ts": lines({ 4: "AGENT" }), "draft.ts": "half a thought\n" });
    expect(await review(worktrees, landed)).toEqual({ rows: ["added.ts", "app.ts", "draft.ts"], landed: [], absorbed: [] });
});

test("a branch git cannot read hides nothing: no row claims to be in the tree or in history", async () => {
    const { worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    const { repos } = await landAgent(worktrees, entry);
    const unreadable = { ...entry, placement: { ...entry.placement, repos, branch: "agent/does-not-exist" } };
    const present = await presentInMain(worktrees, unreadable, repos[0]!, ["app.ts"]);
    expect([present.absorbed.size, present.inWorkspace.size]).toEqual([0, 0]);
});

test("a landed file others built on since is still landed, with nothing to land, until the agent writes it again", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);

    // The owner edits it further, uncommitted, then commits: app.ts in main is no longer the agent's copy.
    await write(work, { "app.ts": lines({ 1: "AGENT", 5: "OWNER" }) });
    expect(await served(worktrees, landed)).toEqual({ rows: ["app.ts"], landed: ["app.ts"] });
    await commitAll(work);
    expect(await served(worktrees, landed)).toEqual({ rows: ["app.ts"], landed: ["app.ts"] });
    expect((await landAgent(worktrees, landed)).changed).toBe(false);

    await commitFiles(cwd, { "app.ts": lines({ 1: "AGENT", 9: "AGENT" }) }, "turn two");
    expect(await served(worktrees, landed)).toEqual({ rows: ["app.ts"], landed: [] });
});

// What the owner most wants is often what the repository ignores (a render in `out/`): no land carries it, so the review
// names it apart, judged against the main tree as it stands.
test("cached reviews refresh ignored deliverables without a checkout event and tracked rows with a generation change", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ ".gitignore": "out/\nnode_modules/\n", "app.ts": lines() });
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "out/draft.mp4": "draft", "node_modules/dep/index.js": "module.exports = 1;\n" });
    await write(work, { "out/draft.mp4": "draft" });
    let generation = 1;
    useCheckoutFeed({ generation: async () => generation });
    const readReview = createReviewReader(reviewDeps(worktrees)).review;
    const paths = async (): Promise<string[]> => (await readReview(entry)).repos.flatMap((repo) => repo.changes.map((change) => change.path)).sort();
    expect(await paths()).toEqual(["app.ts"]);
    // Inside a folder an ignore rule names, which the feed does not watch: no count moves, and the walk still finds it.
    await write(cwd, { "out/film.mp4": "render" });
    expect((await readReview(entry)).ignored).toEqual([{ repo: "root", paths: [{ path: "out/film.mp4", kind: "new", bytes: 6 }] }]);
    await write(work, { "out/film.mp4": "render" });
    expect(await readReview(entry)).not.toHaveProperty("ignored");
    // An ignored entry new to a watched folder moves the count (checkout-feed-netd.integration.test.ts).
    await write(cwd, { ".gitignore": "out/\nnode_modules/\nreport.pdf\n", "report.pdf": "report" });
    generation += 1;
    expect((await readReview(entry)).ignored).toEqual([{ repo: "root", paths: [{ path: "report.pdf", kind: "new", bytes: 6 }] }]);
    await write(cwd, { "feature.ts": "export {};\n" });
    generation += 1;
    expect(await paths()).toEqual([".gitignore", "app.ts", "feature.ts"]);
});

// What the panel asks of a finished conversation: its review, which says every file is committed, then where they went.
// Neither checkout is counted here, as a copy nobody read lately is not, so nothing but the commits can vouch for the pass.
test("where committed work went is told from the pass its review took, until main or the branch moves", async () => {
    const { work, worktrees, cwd, entry } = await landConversation({ "app.ts": lines(), "other.ts": lines() });
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }), "other.ts": lines({ 2: "AGENT" }) });
    const landed = isolatedAgent((await landAgent(worktrees, entry)).repos);
    await sh(work, "add", "app.ts");
    await sh(work, "commit", "-q", "-m", "take app");
    useCheckoutFeed({ generation: async () => undefined });
    const reader = createReviewReader(reviewDeps(worktrees));
    const went = async (): Promise<string[]> =>
        (await reader.history(landed)).repos.flatMap(({ commits }) => commits.map(({ subject, changes }) => `${subject}: ${changes.map(({ path }) => path).join(" ")}`));

    const reviewed = await reader.review(landed);
    expect([reviewed.absorbed, reviewed.repos.flatMap(({ changes }) => changes.map(({ path }) => path))]).toEqual([1, ["other.ts"]]);
    const asked: string[] = [];
    observeGitCommands(({ args }) => void asked.push(args.find((arg) => /^[a-z]/.test(arg)) ?? ""));
    expect(await went()).toEqual(["take app: app.ts"]);
    expect(asked.filter((command) => command === "log")).toHaveLength(1);
    expect(asked.filter((command) => ["diff", "status", "ls-files"].includes(command))).toEqual([]);

    await commitAll(work, "take other");
    expect(await went()).toEqual(["take other: other.ts", "take app: app.ts"]);
});

// The review is where a dependency the work adds is approved, so it names exactly what the project takes on: names, not
// versions, per manifest, and nothing claimed from one that cannot be read (manifest-dependencies.test.ts).
test("the review names the dependencies each manifest gains, live or retired, and says nothing where there are none", async () => {
    const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
    const { worktrees, cwd, entry, conversation } = await landConversation({
        "app.ts": lines(),
        "package.json": json({ name: "app", dependencies: { hono: "^4.0.0" }, devDependencies: { typescript: "^5.0.0" } }),
    });
    const root = async () => (await reviewOf(reviewDeps(worktrees), entry)).repos[0];
    await write(cwd, { "app.ts": lines({ 1: "AGENT" }) });
    expect(await root()).toMatchObject({ changes: [{ path: "app.ts", revision: expect.any(String) }] });
    expect(await root()).not.toHaveProperty("addedDependencies");

    await write(cwd, {
        // A bumped version and a name moved to another block are not new; the other two are.
        "package.json": json({ name: "app", dependencies: { hono: "^4.6.0", remotion: "^4.0.0" }, peerDependencies: { react: "*", typescript: "^5.0.0" } }),
        "video/package.json": json({ name: "video", optionalDependencies: { sharp: "^0.33.0" } }),
        "broken/package.json": "{ not json",
        "tools/package.json": json({ name: "tools" }),
    });
    const added = [
        { path: "package.json", added: ["react", "remotion"] },
        { path: "video/package.json", added: ["sharp"] },
    ];
    expect((await root())?.addedDependencies).toEqual(added);
    await worktrees.retire("c1", conversation.repos, "add them");
    expect((await root())?.addedDependencies).toEqual(added);
});

test("a held ready checkout is reclaimed without losing review, land or the next turn", async () => {
    const { work, historyRoot, worktrees, cwd, conversation, entry } = await landConversation();
    // SAFETY: the sweep reads a card's id and status alone.
    const card = { id: "c1", status: "ready", updatedAt: 0, attention: {} } as AgentSummary;
    const overlay = join(historyRoot, "overlays", "c1");
    await write(overlay, { dependency: "installed" });
    await write(cwd, { "added.ts": "held work\n" });
    const deps = unstubbed<AgentArchiveDeps>("archive", {
        agents: unstubbed<AgentArchiveDeps["agents"]>("agents", { list: () => [card], get: (id) => (id === card.id ? card : undefined), entry: () => entry }),
        conversations: unstubbed<AgentArchiveDeps["conversations"]>("conversations", { running: () => false, state: () => undefined }),
        turns: { stop: async () => ({ stopped: false }) },
        reaper: { reapConversation: async () => undefined },
        // A card that spawned nothing.
        turnEngine: unstubbed<NonNullable<AgentArchiveDeps["turnEngine"]>>("engine", { familyOf: () => ({ heads: ["c1"], members: [], records: new Map() }) }),
        agentWorktrees: worktrees,
        logger,
    });
    const window = 14 * 24 * 60 * 60_000;
    expect(await sweepHeldCheckouts(deps, window - 1, window, () => 0)).toEqual([]);
    expect(await sweepHeldCheckouts(deps, window, window, () => 0)).toEqual(["c1"]);
    expect([existsSync(cwd), existsSync(overlay)]).toEqual([false, false]);
    expect(await worktrees.presence("c1")).toBe("restorable");

    expect(await review(worktrees, entry)).toEqual({ rows: ["added.ts"], landed: [], absorbed: [] });
    const landed = await landAgent(worktrees, entry);
    expect(await read(work, "added.ts")).toBe("held work\n");
    expect(await review(worktrees, isolatedAgent(landed.repos))).toEqual({ rows: ["added.ts"], landed: ["added.ts"], absorbed: [] });
    const restored = await worktrees.ensure("c1", conversation.repos);
    expect(await read(restored.cwd, "added.ts")).toBe("held work\n");
    expect(await worktrees.attached("c1", "root")).toBe(true);
});
