import { IN_MEMORY } from "@intentic/base/sqlite";
import type { Rule } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { openConversationsDb } from "../../../store/conversations-db.js";
import type { Fleet } from "../../registry/agents-registry.js";
import { fleetStoreOver, memoryFleet } from "../../registry/agents-registry.testing.js";
import { isIsolated } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { createExpiryTracker } from "../../registry/expiry.js";
import { landAgent } from "../land.js";
import { createAgentOrigins } from "../origins.js";
import { landWorkspace, logger, sh, write } from "./land-workspace.testing.js";

// What the suites over a hands-off sandbox's version commits stand on: a real main tree and conversations database that
// outlive the daemon, and a daemon booted over them as often as a test restarts it.

export const LANDED = { id: "c1", title: "write the release notes", message: "Agent: write the release notes\n\nConversation-Id: c1" };
export const VERSION: Rule = { id: "auto-version", label: "Version lands", moment: "agent.landed", action: { kind: "builtin", name: "version-landed" }, enabled: true };

export const versionedTree = async () => {
    const { work, worktrees } = await landWorkspace({ "README.md": "# readme\n" });
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    // A fresh registry loaded from the database as a boot loads it, and the services the version commit reads. No
    // commit-message model is set, so the subject is the conversation's title, as an undrafted land's is.
    const boot = async (): Promise<{ readonly agents: Fleet["agents"]; readonly services: Services }> => {
        const { agents } = memoryFleet(store);
        await agents.init();
        const services = unstubbed<Services>("services", {
            agents,
            events: unstubbed<Services["events"]>("events", { publish: () => undefined }),
            agentWorktrees: worktrees,
            agentOrigins: createAgentOrigins({ agents, logger, expiry: createExpiryTracker() }),
            // SAFETY: the version commit reads `rules` alone off the settings; the rest of the document is never touched here.
            sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ mode: "hands-off", rules: [VERSION] }) as never }),
            turnEngine: unstubbed<Services["turnEngine"]>("turnEngine", { roleModelIsSet: async () => false }),
            transcripts: unstubbed<Services["transcripts"]>("transcripts", { lastSaid: async () => undefined }),
            ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => undefined }),
            logger,
        });
        return { agents, services };
    };
    // A daemon that lands NOTES.md and dies before its settle runs: nothing of it but the database and the tree goes on.
    const landThenDie = async (): Promise<void> => {
        const { cwd, repos } = await worktrees.ensure(LANDED.id, []);
        await write(cwd, { "NOTES.md": "# notes\n" });
        store.agents.save([isolatedAgent(repos, { id: LANDED.id, social: { title: { text: LANDED.title, source: "user" }, reactions: [] } })]);
        const { agents } = await boot();
        const entry = agents.entry(LANDED.id);
        if (entry === undefined || !isIsolated(entry)) {
            throw new Error("the conversation has no checkout");
        }
        const outcome = await landAgent(worktrees, entry);
        expect(outcome.landed).toBe(true);
        await agents.recordLanded(LANDED.id, outcome);
    };
    // The main line's commits, newest first, each with its message and its files.
    const history = async (): Promise<{ message: string; files: string[] }[]> =>
        (await sh(work, "log", "--name-only", "--format=%x01%B%x02"))
            .split("\x01")
            .slice(1)
            .map((record) => {
                const [message = "", files = ""] = record.split("\x02");
                return { message: message.trim(), files: files.split("\n").filter((path) => path !== "") };
            });
    return { work, boot, landThenDie, history, status: () => sh(work, "status", "--porcelain") };
};
