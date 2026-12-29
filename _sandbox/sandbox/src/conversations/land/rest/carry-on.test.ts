import type { LandResult } from "@intentic/sandbox-contract/schemas/agents";
import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type Rule, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { pino } from "pino";
import { childActor } from "../../../auth/principal.js";
import type { Services } from "../../../composition.js";
import { fakeTurns } from "../../../seams/turn-starter.testing.js";
import { expectTurn } from "../../actor/conversation-holdings.js";
import { type ConversationState, idleConversation } from "../../actor/conversation-state.js";
import { NO_QUEUE } from "../../actor/conversation-queue.js";
import { memoryFleet } from "../../registry/agents-registry.testing.js";
import type { IsolatedAgent, PersistedAgent } from "../../registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "../../registry/agents-store.testing.js";
import type { LandStanding } from "../standing.js";
import { carryOn, type CarryOnDeps, carryOnSettled } from "./carry-on.js";

// Pins what a parent at rest does with work it took from its child: hands it on to the agent above it, as its own turn's
// close would have, and only where no turn of its own is coming to do that.

const ROOT = [{ repo: "root", base: "b0" }];
const top = isolatedAgent(ROOT, { id: "top" });
const middle = (over: Partial<IsolatedAgent> = {}): IsolatedAgent => isolatedAgent(ROOT, { id: "mid", identity: { startedBy: childActor("top") }, ...over });
const leaf = (): IsolatedAgent => {
    const agent = isolatedAgent(ROOT, { id: "leaf", identity: { startedBy: childActor("mid") } });
    return { ...agent, placement: { ...agent.placement, landedInto: "mid" } };
};

interface World {
    readonly entries?: readonly PersistedAgent[];
    readonly standing?: LandStanding;
    readonly state?: ConversationState;
    readonly actors?: ReturnType<typeof memoryFleet>["conversations"];
    // The sandbox's landing rules: none (hands-on) unless given.
    readonly rules?: readonly Rule[];
}

const LANDS = handsOffRules([]);

const servicesOf = ({ entries = [top, middle(), leaf()], standing = "ready", state = idleConversation(), actors = memoryFleet().conversations, rules = [] }: World = {}): CarryOnDeps =>
    unstubbed<CarryOnDeps>("services", {
        logger: pino({ level: "silent" }),
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => entries.find((entry) => entry.id === id), standingOf: () => standing }),
        conversations: unstubbed<Services["conversations"]>("conversations", { holdings: actors.holdings, state: () => state, queued: () => NO_QUEUE }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { attached: async () => true, worktreeDir: () => "/nowhere" }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ ...SandboxSettingsSchema.parse({}), rules: [...rules] }) }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => undefined }),
    });

const landing = () => {
    const landed: string[] = [];
    const land = async (entry: IsolatedAgent): Promise<LandResult> => {
        landed.push(entry.id);
        return { landed: true, changed: true };
    };
    return { land, landed };
};

describe("work a resting parent took from its child", () => {
    it("goes on to the agent above, for a press and for a child's turn whose report wakes nobody", async () => {
        const { land, landed } = landing();
        await carryOn(servicesOf(), "mid", land);
        await carryOnSettled(servicesOf(), "leaf", land);
        expect(landed).toEqual(["mid", "mid"]);
    });

    it("goes on into the main tree where the agent above works there", async () => {
        const { land, landed } = landing();
        await carryOn(servicesOf({ entries: [conversationEntry({ id: "top" }), middle()] }), "mid", land);
        expect(landed).toEqual(["mid"]);
    });

    it("waits for the owner on the conversation at the top where the rules hold it, and for a parent that judges its children's work first", async () => {
        const { land, landed } = landing();
        await carryOn(servicesOf(), "top", land);
        const separate = isolatedAgent(ROOT, { id: "top", postures: { autoLand: false } });
        await carryOn(servicesOf({ entries: [separate, middle()], rules: LANDS }), "top", land);
        await carryOn(servicesOf({ entries: [isolatedAgent(ROOT, { id: "top", identity: { home: true } }), middle()] }), "mid", land);
        expect(landed).toEqual([]);
    });

    // 2026-12-25: in a sandbox that lands everything by itself, work that reached a resting conversation nothing was going
    // to wake waited for a press all the same.
    it("lands from the top by itself where the sandbox lands finished work, once nothing it started is still at work", async () => {
        const { land, landed } = landing();
        const run = { id: "wfr-1", name: "Audit", calls: 9, working: 4, failed: 0, startedAt: 1 };
        await carryOn(servicesOf({ rules: LANDS, state: { ...idleConversation(), scriptRuns: [run] } }), "top", land);
        expect(landed).toEqual([]);
        await carryOn(servicesOf({ rules: LANDS }), "top", land);
        expect(landed).toEqual(["top"]);
    });

    it("goes back to the conversation at the top to resolve where it clashes with the main tree, and to no agent below it", async () => {
        const clashed = async (): Promise<LandResult> => ({ landed: false, changed: true, conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0 }] });
        const fake = fakeTurns();
        const services = { ...servicesOf({ rules: LANDS }), turns: unstubbed<Services["turns"]>("turns", fake.turns) };
        await carryOn(services, "mid", clashed);
        expect(fake.started).toEqual([]);
        await carryOn(services, "top", clashed);
        expect(fake.started).toMatchObject([{ conversationId: "top", errand: "land-conflict", speaker: { kind: "sandbox" } }]);
    });

    it("is brought on by a child's clean ending alone: a turn that failed or was stopped landed nothing", async () => {
        const { land, landed } = landing();
        for (const ending of [{ kind: "stopped" }, { kind: "interrupted" }] as const) {
            await carryOnSettled(servicesOf({ entries: [top, middle(), { ...leaf(), ending }] }), "leaf", land);
        }
        expect(landed).toEqual([]);
    });

    it("stays for the parent's own turn: one at work, one a report is on its way to, one with nothing held or that ended badly", async () => {
        const { land, landed } = landing();
        const working: ConversationState = { ...idleConversation(), phase: { kind: "running", startedAt: 1, parked: [], stopping: undefined } };
        await carryOn(servicesOf({ state: working }), "mid", land);
        const actors = memoryFleet().conversations;
        const told = expectTurn(actors, "mid", "child-report", "leaf");
        await carryOnSettled(servicesOf({ actors }), "leaf", land);
        await carryOn(servicesOf({ standing: "landed" }), "mid", land);
        await carryOn(servicesOf({ entries: [top, middle({ ending: { kind: "stopped" } })] }), "mid", land);
        expect(landed).toEqual([]);
        told();
        await carryOnSettled(servicesOf({ actors }), "leaf", land);
        expect(landed).toEqual(["mid"]);
    });

    it("never throws where the land above breaks: the press that brought it there went through", async () => {
        const broken = carryOn(servicesOf(), "mid", async () => {
            throw new Error("index.lock");
        });
        await expect(broken).resolves.toBeUndefined();
    });
});
