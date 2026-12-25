import { type ConversationGrants, memoryConversationGrants } from "../roles/conversation-grants.js";
import { createCredentialGrants } from "../secrets/credential-grants.js";
import { memoryStackGrants } from "../secrets/stack-grants/stack-grants.js";
import { notifyingCredentialGrants } from "../secrets/secrets-slice.js";
import { type OwnerApprovals, revokeGrant, standingGrants } from "./standing-grants.js";
import { standingDeps } from "./standing-grants.testing.js";

// The yeses still standing, as Needs you lists them: one row per conversation, carrying both what was allowed inside its
// access and what a named person released to it, the most recently changed first; and each one taken back alone.

const harness = () => {
    let clock = 100;
    const conversationGrants = memoryConversationGrants(() => clock);
    const credentialGrants = createCredentialGrants();
    return { deps: standingDeps({ conversationGrants, credentialGrants }), tick: (to: number) => (clock = to) };
};

test("a conversation's grants and its releases come back as one row, newest change first", async () => {
    const { deps, tick } = harness();
    await deps.conversationGrants.add("conv-old", { subject: "secret", what: "vendor/token" }, "ada@acme.dev");
    tick(300);
    await deps.conversationGrants.add("conv-new", { subject: "secret", what: "github/token" }, "ada@acme.dev");
    await deps.conversationGrants.allowEverything("conv-new", "bob@acme.dev");
    deps.credentialGrants.grant("conv-released", "reddit-work", { approvedBy: "bob@acme.dev", at: 200 });

    expect(await standingGrants(deps)).toEqual({
        conversations: [
            { conversationId: "conv-new", installs: false, secrets: ["github/token"], tools: [], everything: true, autoApprove: false, rules: [], by: "bob@acme.dev", updatedAt: 300, releases: [] },
            {
                conversationId: "conv-released",
                installs: false,
                secrets: [], tools: [],
                everything: false,
                autoApprove: false,
                rules: [],
                releases: [{ subject: "reddit-work", approvedBy: "bob@acme.dev", at: 200 }],
            },
            { conversationId: "conv-old", installs: false, secrets: ["vendor/token"], tools: [], everything: false, autoApprove: false, rules: [], by: "ada@acme.dev", updatedAt: 100, releases: [] },
        ],
        ownerWide: [],
        unreadable: [],
        stacks: [],
    });
});

test("taking one back leaves the rest, and a conversation with nothing left drops out", async () => {
    const { deps } = harness();
    await deps.conversationGrants.add("conv-1", { subject: "secret", what: "github/token" }, "ada@acme.dev");
    await deps.conversationGrants.add("conv-1", { subject: "secret", what: "docs/token" }, "ada@acme.dev");
    deps.credentialGrants.grant("conv-2", "reddit-work", { approvedBy: "bob@acme.dev", at: 5 });

    expect(await revokeGrant(deps, { conversationId: "conv-1", kind: "secret", what: "github/token" })).toBe(true);
    expect(await revokeGrant(deps, { conversationId: "conv-2", kind: "release", what: "reddit-work" })).toBe(true);
    // Nothing of that name to take back: said, not pretended.
    expect(await revokeGrant(deps, { conversationId: "conv-1", kind: "secret", what: "github/token" })).toBe(false);
    expect(await revokeGrant(deps, { conversationId: "conv-2", kind: "release", what: "reddit-work" })).toBe(false);

    expect((await standingGrants(deps)).conversations).toEqual([
        { conversationId: "conv-1", installs: false, secrets: ["docs/token"], tools: [], everything: false, autoApprove: false, rules: [], by: "ada@acme.dev", updatedAt: 100, releases: [] },
    ]);
    expect(deps.credentialGrants.has("conv-2", "reddit-work")).toBeUndefined();
});

// The auto-approve mark, put on from a conversation's card (POST /agents/auto-approve): listed beside "everything", which
// it is wider than, and taken back alone from the same list.
// Each yes a card's other buttons give, beside a secret's pass: listed with it, and taken back alone.
test.each<["install" | "everything" | "auto-approve" | "tool", (grants: ConversationGrants) => Promise<unknown>, object, object, string]>([
    ["install", (grants) => grants.allowInstalls("conv-1", undefined), { installs: true }, { installs: false }, ""],
    ["everything", (grants) => grants.allowEverything("conv-1", undefined), { everything: true }, { everything: false }, ""],
    ["auto-approve", (grants) => grants.markAutoApprove("conv-1", undefined), { autoApprove: true }, { autoApprove: false }, ""],
    // Named like the secret, and another yes all the same.
    ["tool", (grants) => grants.add("conv-1", { subject: "tool", what: "shell" }, undefined), { tools: ["shell"] }, { tools: [] }, "shell"],
])("a conversation's %s yes is listed with its others and taken back on its own", async (kind, allow, given, gone, what) => {
    const { deps } = harness();
    await deps.conversationGrants.add("conv-1", { subject: "secret", what: "shell" }, "ada@acme.dev");
    await allow(deps.conversationGrants);
    expect((await standingGrants(deps)).conversations).toMatchObject([{ conversationId: "conv-1", secrets: ["shell"], ...given }]);

    expect(await revokeGrant(deps, { conversationId: "conv-1", kind, what })).toBe(true);
    expect(await revokeGrant(deps, { conversationId: "conv-1", kind, what })).toBe(false);
    expect((await standingGrants(deps)).conversations).toMatchObject([{ conversationId: "conv-1", secrets: ["shell"], ...gone }]);
    // Its last yes gone, the conversation drops out.
    await revokeGrant(deps, { conversationId: "conv-1", kind: "secret", what: "shell" });
    expect((await standingGrants(deps)).conversations).toEqual([]);
});

// Releases are announced by wrapping their store, so the Allowed list moves when one is made, taken back or forgotten;
// a take-back or a forgetting that found nothing is no news.
test("a release, its take-back and its conversation's forgetting are each announced once", () => {
    const heard: string[] = [];
    const releases = notifyingCredentialGrants(createCredentialGrants(), (conversationId) => heard.push(conversationId));
    releases.grant("conv-1", "github", { approvedBy: "ada@acme.dev", at: 1 });
    releases.grant("conv-2", "linear", { approvedBy: "ada@acme.dev", at: 2 });
    expect(releases.revoke("conv-1", "github")).toBe(true);
    expect(releases.revoke("conv-1", "github")).toBe(false);
    releases.forget("conv-2");
    releases.forget("conv-2");
    expect(heard).toEqual(["conv-1", "conv-2", "conv-1", "conv-2"]);
    expect(releases.all()).toEqual([]);
});

test("a record this build cannot read is named, and what it would have listed is not", async () => {
    const { deps } = harness();
    const approvals: OwnerApprovals = {
        ...deps.approvals,
        hookSets: async () => ({ sets: [], unreadable: true }),
        extensions: async () => ({ extensions: [], unreadable: true }),
    };
    const ownerGrants = { ...deps.ownerGrants, read: async () => ({ commandPolicy: [], unreadable: true }) };
    expect(await standingGrants({ ...deps, approvals, ownerGrants })).toMatchObject({ ownerWide: [], unreadable: ["command-policy", "hook-set", "extension"] });
});

// The Deployments board and a deploy card both write these; the one list takes them back.
test("the secrets each managed stack may receive are listed newest first and taken back by stack and computer", async () => {
    const web = { repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL"], grantedAt: "2026-11-24T00:00:00.000Z" };
    const jobs = { ...web, stack: "jobs", grantedAt: "2026-11-25T00:00:00.000Z" };
    const stackGrants = memoryStackGrants([web, jobs]);
    const deps = standingDeps({ conversationGrants: memoryConversationGrants(), credentialGrants: createCredentialGrants(), stackGrants });
    expect((await standingGrants(deps)).stacks).toEqual([jobs, web]);

    expect(await revokeGrant(deps, { kind: "stack", repo: "shop", stack: "web", device: "omen" })).toBe(false);
    expect(await revokeGrant(deps, { kind: "stack", repo: "shop", stack: "web", device: "rog" })).toBe(true);
    expect((await standingGrants(deps)).stacks).toEqual([jobs]);
});

test("a record of stacks that cannot be read leaves them out instead of failing the list", async () => {
    const stackGrants = { list: async () => { throw new Error("not JSON"); }, revoke: async () => false };
    const deps = standingDeps({ conversationGrants: memoryConversationGrants(), credentialGrants: createCredentialGrants(), stackGrants });
    expect(await standingGrants(deps)).toEqual({ conversations: [], ownerWide: [], unreadable: [] });
});
