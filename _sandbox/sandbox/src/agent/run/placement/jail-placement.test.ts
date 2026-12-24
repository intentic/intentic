import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { IsolationPlan } from "../../../conversations/worktrees/isolation.js";
import { jailPlanOf } from "../../../conversations/worktrees/turn-sandbox.js";
import { jailDecision, type JailReason } from "./jail-placement.js";

// Pins the planning decision of the whole-workspace jail without a kernel: whether a turn is jailed, refused or placed as
// before, and what the plan it gets holds. The sandbox the plan builds is pinned as an argv in turn-sandbox.test.ts.

const claude = { agent: "claude", harness: "native" } as const;
const codex = { agent: "codex", harness: "native" } as const;

const asks = (wanted: JailReason | undefined, available = true) => ({ wanted: async () => wanted, sandboxAvailable: async () => available });

test("while the jail is not wanted a turn is placed as before, whatever its runtime", async () => {
    for (const turn of [claude, codex]) {
        expect(await jailDecision(asks(undefined, false), turn)).toEqual({ jailed: false });
    }
});

test("while it is wanted a Claude Code turn is jailed, saying why, and one that cannot be is refused rather than run open", async () => {
    for (const reason of ["private", "invitee"] as const) {
        expect(await jailDecision(asks(reason), claude)).toEqual({ jailed: true, reason });
        // A runtime the jail cannot carry, and a sandbox that cannot build one.
        expect(await jailDecision(asks(reason), codex)).toEqual({ refused: expect.stringContaining("only Claude Code can run in one so far") });
        expect(await jailDecision(asks(reason, false), claude)).toEqual({ refused: expect.stringContaining("cannot build one (bubblewrap with user namespaces)") });
    }
});

const base = (worktree: string): IsolationPlan => ({
    worktree,
    root: WORKSPACE_ROOT,
    mirrors: ["node_modules", "support/web/dist", "finance/node_modules"],
    overlays: `${HISTORY_ROOT}/overlays/abc`,
    fence: undefined,
});

test("a jailed plan is the turn's own plan fenced to the whole workspace: nothing narrowed, covered or masked", () => {
    for (const worktree of [`${HISTORY_ROOT}/worktrees/abc`, WORKSPACE_ROOT]) {
        const sessions = `${HISTORY_ROOT}/conversations/abc/jail-sessions`;
        const jail = { gits: `${HISTORY_ROOT}/gits`, sshSocket: "/run/intentic/ssh/c-abc.sock" };
        expect(jailPlanOf(base(worktree), sessions, jail)).toEqual({
            ...base(worktree),
            fence: { folders: [""], hidden: [], sessions, gitPointers: [], whole: jail },
        });
    }
});
