import { WORKSPACE_ROOT } from "@intentic/constants";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { turnRole } from "../../../roles/roles.js";
import type { TurnContext } from "../../providers/adapter.js";
import { listedTools } from "../../tools/loading/sdk-server.testing.js";
import { type HarnessServersDeps, imagesOffered, imagesServerFor } from "../harness/harness-servers.js";

// When a turn is handed `make_image`: something of this sandbox can draw, and the turn is not one whose own loop draws
// (a native Codex turn has its own picture tool), nor a core-tools turn, nor a role that may touch no files.

const OPEN = turnRole({ roles: [], actsAs: undefined, unattended: false });
const READY = () => true;
const NOTHING_DRAWS = () => false;

const contextOf = (harnessProfile: NonNullable<TurnContext["harnessProfile"]> = "strong"): TurnContext =>
    unstubbed<TurnContext>("context", {
        harnessProfile,
        effectiveCwd: WORKSPACE_ROOT,
        localCwd: WORKSPACE_ROOT,
        base: unstubbed<TurnContext["base"]>("base", { signal: new AbortController().signal }),
    });

const turnOf = (over: { readonly agent?: string; readonly harness?: string } = {}, context = contextOf(), role = OPEN) => ({
    input: AgentTurnSchema.parse({ prompt: "draw me a fox", conversationId: "conv-1", ...over }),
    context,
    role,
});

const DEPS = unstubbed<HarnessServersDeps>("deps", {
    conversations: unstubbed<HarnessServersDeps["conversations"]>("conversations", {}),
    agents: unstubbed<HarnessServersDeps["agents"]>("agents", { entry: () => undefined }),
    config: unstubbed<HarnessServersDeps["config"]>("config", { historyRoot: WORKSPACE_ROOT }),
    workspace: unstubbed<HarnessServersDeps["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
    drawPicture: async () => ({ ok: true, output: "made" }),
});

test("a turn on any other loop is handed make_image once something can draw", async () => {
    for (const over of [{}, { agent: "claude", harness: "native" }, { agent: "codex", harness: "claude-code" }, { agent: "codex", harness: "opencode" }, { agent: "kimi", harness: "codex" }]) {
        expect(imagesOffered(turnOf(over), READY)).toBe(true);
    }
    const server = imagesServerFor(DEPS, turnOf(), READY);
    expect(server === undefined ? [] : (await listedTools(server)).map((tool) => tool.name)).toEqual(["make_image"]);
});

test("a native Codex turn is not: its own loop draws, with its own tool", () => {
    expect(imagesOffered(turnOf({ agent: "codex", harness: "native" }), READY)).toBe(false);
    expect(imagesOffered(turnOf({ agent: "codex", harness: "codex" }), READY)).toBe(false);
});

test("nothing that draws can run: no turn is handed it", () => {
    expect(imagesOffered(turnOf(), NOTHING_DRAWS)).toBe(false);
    expect(imagesServerFor(DEPS, turnOf(), NOTHING_DRAWS)).toBeUndefined();
});

test("a core-tools turn and a role that may touch no files are not handed it", () => {
    expect(imagesOffered(turnOf({}, contextOf("lean")), READY)).toBe(false);
    expect(imagesOffered(turnOf({}, contextOf("standard")), READY)).toBe(true);
    expect(imagesOffered(turnOf({}, contextOf(), { ...OPEN, powers: { ...OPEN.powers, files: "none" } }), READY)).toBe(false);
    expect(imagesOffered(turnOf({}, contextOf(), { ...OPEN, powers: { ...OPEN.powers, files: "read" } }), READY)).toBe(true);
});
