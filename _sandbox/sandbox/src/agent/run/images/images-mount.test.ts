import { WORKSPACE_ROOT } from "@intentic/constants";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { unstubbed } from "@intentic/testing";
import { turnRole } from "../../../roles/roles.js";
import type { TurnContext } from "../../providers/adapter.js";
import { listedTools } from "../../tools/loading/sdk-server.testing.js";
import { type HarnessServersDeps, imagesServerFor } from "../harness/harness-servers.js";

// When a turn is handed `make_image`: something of this sandbox can draw, and the turn is not one whose own loop draws
// (a native Codex turn has its own picture tool), nor a core-tools turn, nor a role that may touch no files.

const OPEN = turnRole({ roles: [], actsAs: undefined, unattended: false });
const READY = () => true;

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

const filesRole = (files: "none" | "read") => ({ ...OPEN, powers: { ...OPEN.powers, files } });

test.each([
    ["a Claude turn", turnOf({ agent: "claude", harness: "native" }), true],
    ["a Codex model on another loop, which has no picture tool", turnOf({ agent: "codex", harness: "claude-code" }), true],
    ["a native Codex turn, whose own loop draws", turnOf({ agent: "codex", harness: "native" }), false],
    ["a core-tools turn", turnOf({}, contextOf("lean")), false],
    ["a role that may touch no files", turnOf({}, contextOf(), filesRole("none")), false],
    ["a role that reads files", turnOf({}, contextOf(), filesRole("read")), true],
] as const)("make_image once something can draw, %s", async (_who, turn, offered) => {
    const server = imagesServerFor(DEPS, turn, READY);
    expect(server === undefined ? [] : (await listedTools(server)).map((tool) => tool.name)).toEqual(offered ? ["make_image"] : []);
    // Nothing that draws can run: no turn is handed it.
    expect(imagesServerFor(DEPS, turn, () => false)).toBeUndefined();
});
