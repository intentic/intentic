import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { conversationAfter, conversationEntry } from "../../../conversations/registry/agents-store.testing.js";
import { opt } from "../../../opt.js";
import { CHILD_NOTE_HEADER, CHILD_NOTE_TITLE } from "../../../sessions/vocabulary/prompt-envelope.js";
import { workspaceMemoryFiles } from "../../prompt/workspace-memory.js";
import type { TurnContext } from "../../providers/adapter.js";
import { planTurn } from "../../run/turn/turn-plan.js";
import { base, codexServices, context, turn, wire } from "../../run/turn/turn-plan.testing.js";
import { DISPATCHED_CHILD_NOTES } from "../../../runners/held-turns/dispatched-child-notes.js";
import { type ChildTurn, childArtifactsDir, childNoteFor } from "../starting/child-preamble.js";
import { withBrief } from "../starting/child-brief.js";
import { CHILDREN } from "../child-records.js";
import { childRecordOf } from "../child-spec.js";
import { noteSpawnedChild, openSpawnedChild, settleSpawnedChild } from "../subagents.js";

// What the sandbox tells every spawned child with its brief (child-preamble.ts): made of facts read as the turn is
// planned, on the turns that carry the brief and only those, once each.

const PARENT = "conv-lead";
const BRIEF = "Port the renderer to wgpu and keep the golden images passing.";
const CODEX = { provider: "codex", model: "gpt-5.1-codex" } as const;

// A workspace with standing rules at its root and a repository whose own rules are below where the child starts.
const workspace = async (): Promise<string> => {
    const root = await mkdtemp(join(tmpdir(), "child-preamble-"));
    await writeFile(join(root, "AGENTS.md"), "Never run the whole suite.\n");
    await mkdir(join(root, "game"));
    await writeFile(join(root, "game", "AGENTS.md"), "Never build with --release.\n");
    await writeFile(join(root, "game", "CLAUDE.md"), "Claude's own.\n");
    return root;
};

// A parent with this child, and siblings on its roster as the spawn engine leaves them.
const family = (brief = BRIEF) => {
    const conversations = memoryFleet().conversations;
    const kid = childRecordOf({ prompt: brief, ...CODEX }, 1);
    conversations.holdings(CHILDREN).hold(PARENT, "sub-kid", kid, "sub-kid");
    const roster = { conversationId: PARENT, conversations, subagentsDir: undefined };
    openSpawnedChild(roster, { id: "sub-kid", description: "Port the renderer", ...CODEX, spawnDepth: 1 });
    openSpawnedChild(roster, { id: "sub-net", description: "Netcode rollback", ...CODEX, spawnDepth: 1 });
    openSpawnedChild(roster, { id: "sub-old", description: "Asset audit", ...CODEX, spawnDepth: 1 });
    settleSpawnedChild(conversations, "sub-old", { status: "completed", report: "Audited." });
    openSpawnedChild(roster, { id: "sub-ui", description: "Lobby screen", ...CODEX, spawnDepth: 1 });
    noteSpawnedChild(conversations, "sub-ui", { status: "pending", summary: "Waiting after `sub-kid`.", waits: { on: "siblings", ids: ["sub-kid"] } });
    conversations
        .holdings(CHILDREN)
        .hold(
            PARENT,
            "sub-ui",
            { ...childRecordOf({ prompt: "Lobby", ...CODEX }, 1), after: ["sub-kid"] },
            "sub-ui",
        );
    const inFlight = { pathsOf: (id: string) => (id === "sub-net" ? ["game/net/rollback.rs"] : []) };
    // The parent works in a checkout of its own here, so the child's work comes back into it.
    const agents = {
        entry: (id: string) =>
            id === PARENT ? conversationEntry({ id, placement: { kind: "worktree", branch: "agent/lead", repos: [] } }) : undefined,
    };
    return { conversations, kid, deps: { conversations, agents, inFlight, memoryFiles: workspaceMemoryFiles } };
};

const childTurn = (root: string, over: Partial<ChildTurn> = {}): ChildTurn => ({
    conversationId: "sub-kid",
    prompt: BRIEF,
    sessionId: undefined,
    root,
    start: root,
    runtime: "codex",
    outputCleaners: "",
    ...over,
});

describe("the note a spawned child's turn opens with", () => {
    it("is read off the sandbox: the files on its path, where its work lands, and its siblings, live ones first", async () => {
        const root = await workspace();
        const text = (await childNoteFor(family().deps, childTurn(root)))?.text ?? "";
        expect(text).toContain("`AGENTS.md` is already in your instructions. Repository instruction files not included here: `game/AGENTS.md`.");
        expect(text).toContain("the sandbox brings your changes into your parent's checkout");
        // This child itself is not its own sibling, and one waiting after it says so.
        expect([...text.matchAll(/^ {2}- `(sub-\w+)`.*$/gmu)].map((line) => line[1]).toSorted()).toEqual(["sub-net", "sub-old", "sub-ui"]);
        expect(text).toContain("running; changed, not landed: `game/net/rollback.rs`\n");
        expect(text).toContain("pending, starts after you\n");
        expect(text.indexOf("`sub-old`")).toBeGreaterThan(Math.max(text.indexOf("`sub-net`"), text.indexOf("`sub-ui`")));
        // A code task's brief asks for no evidence, so no folder is offered for any; one that asks is told where it goes.
        expect(text).not.toContain(childArtifactsDir("sub-kid"));
        const asking = "Restyle the lobby and attach a screenshot of each state.";
        expect((await childNoteFor(family(asking).deps, childTurn(root, { prompt: asking })))?.text).toContain(childArtifactsDir("sub-kid"));
    });

    it("tells a child that only answers that it was given no files, and nothing of builds it cannot run", async () => {
        const root = await workspace();
        await writeFile(join(root, "Makefile"), "all:\n");
        const { deps, kid } = family();
        kid.spec = { ...kid.spec, paths: ["game"] };
        expect((await childNoteFor(deps, childTurn(root)))?.text).toContain("- Checkout scope: only `game` and repository root-level files are present.");
        kid.spec = { ...kid.spec, paths: [] };
        const text = (await childNoteFor(deps, childTurn(root)))?.text ?? "";
        expect(text).toContain("without a copy of the workspace's files, to answer from the task alone");
        expect(text).not.toContain("Checkout scope");
        expect(text).not.toContain("Builds and tests");
    });

    it("rides every turn that carries the brief, a re-sent one included, and no other", async () => {
        const root = await workspace();
        const { deps, kid } = family();
        // The brief re-sent ahead of the parent's message, no model having read it yet (child-brief.ts).
        expect(await childNoteFor(deps, childTurn(root, { prompt: withBrief(kid, "There is room now: carry on.") }))).toMatchObject({
            title: CHILD_NOTE_TITLE,
        });
        // A re-run opening a fresh session on the turn that carried it: that session never read it.
        kid.briefRead = true;
        expect(await childNoteFor(deps, childTurn(root))).toMatchObject({ title: CHILD_NOTE_TITLE });
        // The same re-run resuming the session that read it, and a follow-up after it: nothing.
        expect(await childNoteFor(deps, childTurn(root, { sessionId: "thread-1" }))).toBeUndefined();
        expect(await childNoteFor(deps, childTurn(root, { prompt: "Also the shadow pass.", sessionId: "thread-1" }))).toBeUndefined();
        // A conversation no parent spawned.
        expect(await childNoteFor(deps, childTurn(root, { conversationId: "conv-lead" }))).toBeUndefined();
    });

    // A runner holds no record of the child: its parent's sandbox writes the note and sends it with the dispatched turn
    // (runner-child-note.ts), and the runner's plan takes it once (runner-service.ts files it).
    it("on a runner, is the one its parent sent with the turn, taken by that turn alone", async () => {
        const root = await workspace();
        const parentSide = family();
        const sent = await childNoteFor(parentSide.deps, childTurn(root));
        if (sent === undefined) {
            throw new Error("expected the parent to write a note");
        }
        const runner = { ...family().deps, conversations: memoryFleet().conversations };
        expect(await childNoteFor(runner, childTurn(root))).toBeUndefined();
        runner.conversations.holdings(DISPATCHED_CHILD_NOTES).hold("sub-kid", "sub-kid", sent);
        expect(await childNoteFor(runner, childTurn(root))).toEqual(sent);
        expect(await childNoteFor(runner, childTurn(root, { prompt: "Also the shadow pass.", sessionId: "thread-1" }))).toBeUndefined();
    });
});

describe("a child's planned turn", () => {
    it("carries the note once, right above its brief, on its first turn and on a brief re-sent; never on a follow-up", async () => {
        const root = await workspace();
        const { conversations, kid } = family();
        const services = codexServices({
            conversations,
            workspace: unstubbed<Services["workspace"]>("workspace", { root }),
            agents: unstubbed<Services["agents"]>("agents", { entry: (id: string) => (id === "sub-kid" ? conversationAfter(0, { id }) : undefined) }),
            inFlight: unstubbed<Services["inFlight"]>("inFlight", { turnNote: () => undefined, pathsOf: () => [] }),
        });
        // The turn as the port hands it over: its words on the request too, where a session is resumed its id.
        const planned = async (prompt: string, sessionId?: string): Promise<string> => {
            const spec = { ...base.spec, prompt, cwd: root, ...opt("sessionId", sessionId) };
            const at: TurnContext = { ...context, base: { ...base, spec }, localCwd: root, effectiveCwd: root };
            return wire(await planTurn(services, turn({ agent: "codex", conversationId: "sub-kid", prompt }), at));
        };
        const notesIn = (text: string): number => text.split(CHILD_NOTE_HEADER).length - 1;

        const first = await planned(BRIEF);
        expect(notesIn(first)).toBe(1);
        expect(first.indexOf(CHILD_NOTE_HEADER)).toBeLessThan(first.indexOf(BRIEF));
        expect(first.split(BRIEF)).toHaveLength(2);

        const resent = await planned(withBrief(kid, "There is room now: carry on."));
        expect(notesIn(resent)).toBe(1);
        expect(resent.split(BRIEF)).toHaveLength(2);

        kid.briefRead = true;
        expect(notesIn(await planned("Also the shadow pass.", "thread-1"))).toBe(0);
        expect(notesIn(await planned(BRIEF, "thread-1"))).toBe(0);
    });
});
