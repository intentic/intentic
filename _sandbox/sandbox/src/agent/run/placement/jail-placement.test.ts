import { HISTORY_ROOT, WORKSPACE_ROOT } from "@intentic/constants";
import type { IsolationPlan } from "../../../conversations/worktrees/isolation.js";
import { jailPlanOf } from "../../../conversations/worktrees/turn-sandbox.js";
import { jailDecision, jailMayRun, type JailReason } from "./jail-placement.js";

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
        expect(await jailDecision(asks(reason), codex)).toEqual({ refused: expect.stringContaining("only Claude Code can run in one so far"), code: "isolation-unsupported" });
        expect(await jailDecision(asks(reason, false), claude)).toEqual({
            refused: expect.stringContaining("cannot build one (bubblewrap with user namespaces)"),
            code: "isolation-unavailable",
        });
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

interface House {
    readonly mode?: "everyone" | "chooses" | "private";
    readonly sealed?: number;
    readonly tiers?: readonly ("maintainer" | "collaborator" | "viewer")[];
    readonly unreadable?: "house" | "roster";
}

const mayRun = async ({ mode, sealed = 0, tiers = [], unreadable }: House): Promise<JailReason | undefined> =>
    jailMayRun({
        sealHouse: { read: async () => (unreadable === "house" ? Promise.reject(new Error("unreadable")) : { mode, defaults: {} }) },
        orgPolicy: { current: async () => undefined },
        agents: { sealedCount: () => sealed },
        ownerEmail: async () => "owner@example.com",
        members: {
            list: async () => (unreadable === "roster" ? Promise.reject(new Error("unreadable")) : tiers.map((tier) => ({ email: `${tier}@example.com`, tier }))),
        },
        services: { list: async () => [] },
        logger: { warn: () => undefined },
    } as unknown as Parameters<typeof jailMayRun>[0]);

test("no turn may be jailed while everyone reads everything and everybody here has Full access", async () => {
    expect(await mayRun({})).toBeUndefined();
    expect(await mayRun({ mode: "everyone", tiers: ["maintainer"] })).toBeUndefined();
});

test("one may be while conversations can be private, while one still is, and while someone here is below Full access", async () => {
    expect(await mayRun({ mode: "chooses" })).toBe("private");
    expect(await mayRun({ mode: "private", tiers: ["viewer"] })).toBe("private");
    expect(await mayRun({ sealed: 1 })).toBe("private");
    expect(await mayRun({ tiers: ["maintainer", "collaborator"] })).toBe("invitee");
});

test("a house rule or a roster that cannot be read is taken as letting one be jailed", async () => {
    expect(await mayRun({ unreadable: "house" })).toBe("private");
    expect(await mayRun({ unreadable: "roster" })).toBe("invitee");
});
