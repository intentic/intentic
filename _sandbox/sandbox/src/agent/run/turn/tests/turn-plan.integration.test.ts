import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { claudeStoreOf } from "../../../../sessions/session-store.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../../composition.js";
import { conversationAfter } from "../../../../conversations/registry/agents-store.testing.js";
import { testConfig } from "../../../../env.config.testing.js";
import { SKILL_CATALOG_NOTE_HEADER } from "../../../../store/loaded-skills.js";
import { SETUP_NOTICE_HEADER, workspaceSetup } from "../../../../workspace/layout/workspace-setup.js";
import type { AgentRequest } from "../../../providers/agent-request.js";
import { composeWirePrompt, sharedTreeNote } from "../../../prompt/turn-preamble.js";
import type { TurnContext } from "../../../providers/adapter.js";
import { planTurn } from "../turn-plan.js";
import { base, codexServices, context, harnessServices, servicesWith, turn, wire } from "../turn-plan.testing.js";

// What a turn is told and handed of a workspace on disk. Every runtime learns the tree is behind, but the delivery
// differs: a full runtime gets readiness tools and hooks, native runtimes (with no such seam) the prose note instead.

// The harness arm's credential resolution is a question about the owner's accounts rather than about the tree. The native
// arms never call it.
jest.doMock("../../../providers/harness-credentials.js", () => ({
    resolveHarnessCredentials: async () => ({ ok: true, credentials: { oauthToken: "***", account: "acc-1" } }),
}));

const freshRoot = (): Promise<string> => mkdtemp(join(tmpdir(), "turn-plan-"));

// A manifest with no install: `node_modules`'s absence is the whole signal.
const withoutDeps = async (): Promise<string> => {
    const root = await freshRoot();
    await writeFile(join(root, "package.json"), `{"name":"app","dependencies":{"left-pad":"^1.0.0"}}`);
    await writeFile(join(root, "pnpm-lock.yaml"), "");
    return root;
};

const contextIn = (root: string, localCwd = root, sessionId?: string): TurnContext => ({
    ...context,
    base: { ...base, spec: { ...base.spec, cwd: root, ...(sessionId === undefined ? {} : { sessionId }) } },
    localCwd,
    effectiveCwd: localCwd,
});

// The seams that read the workspace on disk, over `root`.
const over = (root: string, more: Partial<Services> = {}): Partial<Services> => ({
    workspace: unstubbed<Services["workspace"]>("workspace", { root }),
    dependencies: unstubbed<Services["dependencies"]>("dependencies", {
        status: () => workspaceSetup(root, unstubbed<Services["processes"]>("processes", { running: () => false })),
        issueAt: async () => undefined,
    }),
    agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { sessionStore: (entry) => claudeStoreOf(root, testConfig.historyRoot, entry) }),
    ...more,
});
const openCode = unstubbed<Services["openCode"]>("openCode", {
    shielded: async () => true,
    connected: async () => true,
    xaiModels: async () => ({ default: "grok-4", models: [{ id: "grok-4", label: "Grok 4" }] }),
});
// A conversation two turns in, whose session's own history was told everything.
const heard = { agents: unstubbed<Services["agents"]>("agents", { entry: () => conversationAfter(2) }) };

const requestOf = async (...plan: Parameters<typeof planTurn>): Promise<AgentRequest> => {
    const planned = await planTurn(...plan);
    if (!planned.ok) {
        throw new Error(`refused: ${planned.message}`);
    }
    return planned.request;
};

test("a Claude turn gets the readiness tools instead of the paragraph, however far behind the tree is", async () => {
    const root = await withoutDeps();
    const plan = await planTurn(harnessServices(over(root)), turn(), contextIn(root));
    expect(wire(plan)).not.toContain(SETUP_NOTICE_HEADER);
    const { spec, tools } = (plan as { request: AgentRequest }).request;
    // And the daemon's own records, so "why did that fail" is a tool call, not a rebuild of the instrumentation.
    expect(Object.keys(tools.sdkServers ?? {})).toEqual(expect.arrayContaining(["deps", "diagnostics"]));
    // Daemon-side readers still need the real tree: the isolated turn's cwd names a worktree with empty mounts.
    expect(spec.sessionStore).toBe(await claudeStoreOf(root, testConfig.historyRoot, undefined));
});

// A role that can't read the workspace can't read the daemon's log either: withheld whole, since half an answer
// about a failure is worse than none.
test("a role whose access allows no file reads does not get the diagnostic tools", async () => {
    const root = await freshRoot();
    const services = harnessServices(
        over(root, {
            roles: unstubbed<Services["roles"]>("roles", { list: async () => [{ id: "reader", capabilities: [] }] }),
            toolCeiling: async (_conversation, _people, _services, role) => (role?.id === "reader" ? { files: "none", shell: false } : undefined),
        }),
    );
    expect((await requestOf(services, turn({ actsAs: "reader" }), contextIn(root))).tools.sdkServers).not.toHaveProperty("diagnostics");
});

// A card that starts a conversation inside one folder used to be at the mercy of the runtime's own discovery, which stops
// at a nested repo on some loops and does not exist at all on others.
test("a role starting in a nested folder is told the workspace's rules and that folder's", async () => {
    const root = await freshRoot();
    await mkdir(join(root, "shop"), { recursive: true });
    await writeFile(join(root, "AGENTS.md"), "No legacy support.");
    await writeFile(join(root, "shop/AGENTS.md"), "Prices are integers, in cents.");
    const list = async () => [{ id: "shopkeeper", capabilities: [], workspace: { startIn: "shop" } }];
    const services = harnessServices(over(root, { roles: unstubbed<Services["roles"]>("roles", { list }) }));
    const { spec } = await requestOf(services, turn({ actsAs: "shopkeeper" }), contextIn(root));
    expect(spec.cwd).toBe(join(root, "shop"));
    expect(spec.systemAppend).toContain("No legacy support.");
    expect(spec.systemAppend).toContain("Prices are integers, in cents.");
});

test("a native turn is told the tree's dependencies are missing, once per session", async () => {
    const root = await withoutDeps();
    const codex = wire(await planTurn(codexServices(over(root)), turn({ agent: "codex" }), contextIn(root)));
    expect(codex).toContain(SETUP_NOTICE_HEADER);
    // A main-tree turn whose role may install is told what its own install would do, not sent to the owner.
    expect(codex).toContain("needs `pnpm install`. Run it there if the task needs it: this turn works in the main tree");
    expect(codex.endsWith("do the thing")).toBe(true);
    // The note belongs to the tree, not to the runtime.
    expect(wire(await planTurn(servicesWith(over(root, { openCode })), turn({ agent: "grok" }), contextIn(root)))).toContain(SETUP_NOTICE_HEADER);

    const followup = await planTurn(codexServices(over(root, heard)), turn({ agent: "codex" }), contextIn(root, root, "codex-session-1"));
    expect(wire(followup)).toBe("do the thing");
});

test("an opening turn on a tree with nothing to install is told only where its files live", async () => {
    const root = await freshRoot();
    const plan = await planTurn(codexServices(over(root)), turn({ agent: "codex" }), contextIn(root));
    expect(wire(plan)).toBe(composeWirePrompt([sharedTreeNote(root)], "do the thing"));
});

// The probe must ask about the tree the turn itself resolves through, not the daemon's view of its worktree, whose
// dependencies are empty directories: the real tree is an overlay mounted inside the turn's own namespace.
test("an isolated turn is not told its dependencies are missing just because the daemon cannot see them", async () => {
    const main = await freshRoot();
    const worktree = await withoutDeps();
    await mkdir(join(worktree, "node_modules"));
    const plan = await planTurn(codexServices(over(main)), turn({ agent: "codex" }), contextIn(main, worktree));
    expect(wire(plan)).not.toContain("pnpm install");
});

// A runtime with no skill loader for an origin gets its catalogue, once; a loader that reads it is never told a second time.
test("each runtime is told the skills its own loader does not read, once per session it holds", async () => {
    const root = await freshRoot();
    const baked = join(root, "baked");
    for (const [dir, name] of [[join(root, ".agents", "skills"), "quill"], [baked, "compass"]] as const) {
        await mkdir(join(dir, name), { recursive: true });
        await writeFile(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: Finds a ${name}.\n---\n\nDo it.\n`);
    }
    const workspace = unstubbed<Services["workspace"]>("workspace", { root });
    const given = { workspace, config: { ...codexServices().config, builtInSkillsDir: baked } };

    // Codex reads the workspace's `.agents/skills` itself, never the image's: it is told the image's alone.
    const codex = wire(await planTurn(codexServices(given), turn({ agent: "codex" }), contextIn(root)));
    expect(codex).toContain(join(baked, "compass", "SKILL.md"));
    expect(codex).not.toContain("Finds a quill");

    const told = [
        await planTurn(codexServices({ ...given, ...heard }), turn({ agent: "codex" }), contextIn(root, root, "thread-1")),
        await planTurn(servicesWith({ ...given, openCode }), turn({ agent: "grok" }), contextIn(root)),
        await planTurn(harnessServices(given), turn(), contextIn(root)),
    ].map((plan) => wire(plan).includes(SKILL_CATALOG_NOTE_HEADER));
    expect(told).toEqual([false, false, false]);
});
