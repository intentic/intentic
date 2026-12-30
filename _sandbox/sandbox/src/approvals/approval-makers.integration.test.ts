import type { ActionApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { unstubbed } from "@intentic/testing";
import { OWNER_REACH } from "../auth/actor.js";
import type { Services } from "../composition.js";
import { commitAll, commitFiles, landWorkspace, logger, sh, tempDir, write } from "../conversations/land/tests/land-workspace.testing.js";
import { conversationEntry } from "../conversations/registry/agents-store.testing.js";
import { withConversationTrailer } from "../git-identity.js";
import { approvalMakers } from "./approval-makers.js";

// Over real git, since the history a land leaves is the whole of what this reads.

const item = (id: string): ActionApprovalSummary => ({ id, kind: "action", summary: id, instructions: id, status: "proposed" });
const file = (id: string): string => `.intentic/config/approvals/${id}.json`;
const by = (conversationId: string): string => withConversationTrailer("Agent: work", conversationId);
const ada = { email: "ada@example.com", since: 0 };

const servicesOver = (dir: string, claims: Record<string, string[]> = {}) => {
    const known = new Map(["c1", "c2"].map((id) => [id, conversationEntry({ id, social: { title: { text: `chat ${id}`, source: "user" }, owner: ada, reactions: [] } })]));
    return {
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { mainDir: () => dir }),
        agentOrigins: unstubbed<Services["agentOrigins"]>("agentOrigins", { forRepo: async () => claims }),
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => known.get(id) }),
        logger,
    };
};

test("an item is the conversation's that brought its file, whoever changed it since, and nobody's where history does not say", async () => {
    const { work } = await landWorkspace();
    await commitFiles(work, { [file("post")]: "1" }, by("c1"));
    await commitFiles(work, { [file("post")]: "2" }, by("c2"));
    await commitFiles(work, { [file("own-edit")]: "1" }, "Add it");
    await commitFiles(work, { [file("forgotten")]: "1" }, by("c9"));
    // The same name used again: the first one's conversation did not make this one.
    await commitFiles(work, { [file("again")]: "1", [file("again-by-hand")]: "1" }, by("c1"));
    await Promise.all(["again", "again-by-hand"].map((id) => rm(join(work, file(id)))));
    await commitAll(work, "Settings: removed");
    await commitFiles(work, { [file("again")]: "another" }, by("c2"));
    await commitFiles(work, { [file("again-by-hand")]: "another" }, "Add it");
    // Taken away and put back out of git as it once was, by nobody a commit names: still the first one's.
    await commitFiles(work, { [file("back")]: "1" }, by("c1"));
    await commitFiles(work, { [file("back")]: "2" }, "Settings: status in back.json");
    await rm(join(work, file("back")));
    await commitAll(work, "Settings: removed");
    await commitFiles(work, { [file("back")]: "2" }, "Add it");
    // Landed, and its version commit still to come: a later conversation has changed it there already.
    await write(work, { [file("landed")]: "1" });
    expect(await sh(work, "status", "--porcelain")).not.toBe("");

    const items = ["post", "own-edit", "forgotten", "again", "again-by-hand", "back", "landed"].map(item);
    const services = servicesOver(work, { [file("landed")]: ["c2", "c1"], [file("post")]: ["c2"] });
    expect(await approvalMakers(services, items, OWNER_REACH)).toEqual({
        post: { conversationId: "c1", title: "chat c1" },
        again: { conversationId: "c2", title: "chat c2" },
        back: { conversationId: "c1", title: "chat c1" },
        landed: { conversationId: "c1", title: "chat c1" },
    });
    // The name of a conversation goes to those who may read it.
    expect(await approvalMakers(services, items, { email: "dee@example.com", tier: "guest" })).toEqual({});
});

test("a workspace git cannot read names nobody, and the queue is still answered", async () => {
    expect(await approvalMakers(servicesOver(await tempDir()), [item("post")], OWNER_REACH)).toEqual({});
});
