import { IN_MEMORY } from "@intentic/base/sqlite";
import { managedRule } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { services } from "../../../harness/route-services.testing.js";
import { openConversationsDb } from "../../../store/conversations-db.js";
import { createFleet } from "../../registry/agents-registry.js";
import { fleetStoreOver } from "../../registry/agents-registry.testing.js";
import { isIsolated } from "../../registry/agents-store.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { landByHandLeased } from "../land-by-hand.js";
import { createLandStandings } from "../standing.js";
import { noPresences } from "../tests/landed-presence.testing.js";
import { commitAll, commitFiles, landConversation, lines, logger, perf, read, write } from "../tests/land-workspace.testing.js";
import { landOnceCleared } from "./cleared-land.js";

// The whole of it over real git and the real board: a land refused on an uncommitted edit, the edit committed, the
// change reported by the feed, the standing read again, and the work in the tree with nobody pressing Accept.

test("work refused on an uncommitted edit goes in by itself once the edit is committed, and its card never waits for a press", async () => {
    const { work, worktrees, cwd, entry } = await landConversation();
    await commitFiles(cwd, { "app.ts": lines({ 5: "the conversation's line" }) });
    // Lands finished work by itself, and leaves the owner's edits to them: the refusal is theirs to clear, by a commit.
    const settings = SandboxSettingsSchema.parse({ rules: [managedRule("land")] });
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    store.agents.save([isolatedAgent(entry.placement.repos, { id: "c1" })]);
    const fleet = createFleet(store, createLandStandings(worktrees), noPresences(), {
        refusalRecheckMs: 5,
        settings: { get: async () => settings, onSet: () => () => undefined },
    });
    const { agents } = fleet;
    await agents.init();
    const daemon = services({
        ...fleet,
        agentWorktrees: worktrees,
        logger,
        perf,
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => settings }),
        ruleFirings: unstubbed<Services["ruleFirings"]>("ruleFirings", { stamp: async () => {} }),
    });
    let moved = (): void => {};
    agents.watchStandings((changed) => {
        moved = () => changed("refs");
        return () => {};
    });
    const stop = landOnceCleared(daemon);

    await write(work, { "app.ts": lines({ 3: "typed by the owner" }) });
    const finished = agents.entry("c1");
    if (finished === undefined || !isIsolated(finished)) {
        throw new Error("the conversation has no checkout");
    }
    expect(await landByHandLeased(daemon, finished, "check", "outstanding")).toMatchObject({ landed: false });
    expect(agents.get("c1")).toMatchObject({ status: "conflict", conflictCauses: ["workspace"] });

    await commitAll(work, "the owner's commit");
    moved();
    await waitFor(() => expect(agents.get("c1")?.status).toBe("landed"));
    expect(await read(work, "app.ts")).toBe(lines({ 3: "typed by the owner", 5: "the conversation's line" }));
    expect(agents.entry("c1")?.landing.conflicts).toBeUndefined();
    stop();
});
