import { type Grants, memoryGrants } from "../grants/grants.js";
import { addStackSecrets } from "../secrets/stack-grants/stack-grants.js";
import { revokeGrant, standingGrants } from "./standing-grants.js";

// The yeses still standing, as Access ▸ Allowed lists them: one row each, newest first, and each taken back alone, by its
// id or by what it covers. An editor from before the list reads the same yeses by conversation.

const everyone = () => true;
const depsOver = (grants: Pick<Grants, "read" | "revoke">) => ({ grants, revokeHookSet: async () => false, revokeExtension: async () => false });

test("every yes comes back with what it covers, newest first, and by conversation for an editor from before", async () => {
    const grants = memoryGrants();
    const by = "ada@acme.dev";
    const rule = { capability: "github", what: '{"path":"/repos/*"}', said: "GET api.github.com/repos/x with GitHub" };
    await grants.give({ kind: "secret", conversationId: "conv-1", what: "vendor/token", at: 100, by });
    await grants.give({ kind: "release", conversationId: "conv-2", what: "reddit-work", at: 200, by: "bob@acme.dev" });
    await grants.give({ kind: "rule", conversationId: "conv-1", ...rule, at: 300, by });
    await grants.give({ kind: "hook-set", what: "digest", hooks: [{ source: "project", event: "PreToolUse", matcher: "Bash", type: "command", run: "./guard.sh" }], at: 400 });
    const server = { source: "project" as const, declaredIn: "$CLAUDE_PROJECT_DIR/.mcp.json", event: "McpServer", matcher: "db", type: "stdio", run: "node ./db.js" };
    await grants.give({ kind: "hook-set", what: "servers", hooks: [server], at: 500 });
    // The owner's own, listed on their page alone (browser/tools/apps/screen-browser.routes.ts).
    await grants.give({ kind: "screen-browser", access: { paused: false, sites: [{ site: "github.com", addedAt: "2026-12-08T00:00:00.000Z" }] } });

    const listed = await standingGrants(depsOver(grants), everyone);
    expect(listed.grants?.map(({ id: _id, ...grant }) => grant)).toEqual([
        { kind: "hook-set", what: "servers", covers: ["MCP server db: node ./db.js"], at: 500 },
        { kind: "hook-set", what: "digest", covers: ["PreToolUse (Bash): ./guard.sh"], at: 400 },
        { kind: "rule", conversationId: "conv-1", ...rule, at: 300, by },
        { kind: "release", conversationId: "conv-2", what: "reddit-work", at: 200, by: "bob@acme.dev" },
        { kind: "secret", conversationId: "conv-1", what: "vendor/token", at: 100, by },
    ]);
    const none = { installs: false, secrets: [], tools: [], everything: false, autoApprove: false, rules: [], releases: [] };
    expect({ ...listed, grants: undefined }).toEqual({
        grants: undefined,
        conversations: [
            { ...none, conversationId: "conv-1", secrets: ["vendor/token"], rules: [{ capability: "github", rule: rule.what, said: rule.said }], by, updatedAt: 300 },
            { ...none, conversationId: "conv-2", releases: [{ subject: "reddit-work", approvedBy: "bob@acme.dev", at: 200 }] },
        ],
        ownerWide: [
            { kind: "hook-set", digest: "servers", hooks: ["MCP server db: node ./db.js"], at: 500 },
            { kind: "hook-set", digest: "digest", hooks: ["PreToolUse (Bash): ./guard.sh"], at: 400 },
        ],
        stacks: [],
        unreadable: [],
    });
});

// Each kind a conversation is given, taken back as an editor from before names it, beside another yes of the same name.
test.each(["install", "everything", "auto-approve", "tool"] as const)("a conversation's %s yes is taken back alone, by its id or by what it covers", async (kind) => {
    const grants = memoryGrants();
    const deps = depsOver(grants);
    const what = kind === "tool" ? "shell" : "";
    const give = () => (kind === "tool" ? grants.give({ kind, conversationId: "conv-1", what: "shell" }) : grants.give({ kind, conversationId: "conv-1", what: "" }));
    await grants.give({ kind: "secret", conversationId: "conv-1", what: "shell" });
    await give();
    expect(await revokeGrant(deps, { conversationId: "conv-1", kind, what }, everyone)).toBe(true);
    // Nothing of that name left to take back: said, not pretended.
    expect(await revokeGrant(deps, { conversationId: "conv-1", kind, what }, everyone)).toBe(false);

    await give();
    const id = (await standingGrants(deps, everyone)).grants?.find((grant) => grant.kind === kind)?.id ?? "";
    expect(await revokeGrant(deps, { id }, everyone)).toBe(true);
    expect(await revokeGrant(deps, { id }, everyone)).toBe(false);
    expect((await grants.read()).grants.map((grant) => grant.kind)).toEqual(["secret"]);
});

test("a rule is taken back only with the capability whose it is", async () => {
    const grants = memoryGrants();
    await grants.give({ kind: "rule", conversationId: "conv-1", capability: "github", what: "rule", said: "GET x with GitHub" });
    const rule = { conversationId: "conv-1", kind: "rule", what: "rule" } as const;
    expect(await revokeGrant(depsOver(grants), rule, everyone)).toBe(false);
    expect(await revokeGrant(depsOver(grants), { ...rule, capability: "github" }, everyone)).toBe(true);
});

test("a yes of a conversation this reader may not see is neither listed nor taken back, and nor are the owner's sites", async () => {
    const grants = memoryGrants();
    const deps = depsOver(grants);
    await grants.give({ kind: "release", conversationId: "hidden", what: "reddit-work", by: "bob@acme.dev" });
    await grants.give({ kind: "screen-browser", access: { paused: true, sites: [] } });
    const seen = (conversationId: string) => conversationId !== "hidden";
    expect(await standingGrants(deps, seen)).toMatchObject({ grants: [], conversations: [] });
    for (const { id } of (await grants.read()).grants) {
        expect(await revokeGrant(deps, { id }, seen)).toBe(false);
    }
    expect((await grants.read()).grants).toHaveLength(2);
});

test("a ledger this build cannot read lists nothing, and names every kind an editor from before asks about", async () => {
    const deps = depsOver({ read: async () => ({ grants: [], unreadable: true }), revoke: async () => undefined });
    expect(await standingGrants(deps, everyone)).toMatchObject({ grants: [], ownerWide: [], unreadable: ["command-policy", "hook-set", "extension"] });
});

// The Deployments board and a deploy card both write these; the one list takes them back.
test("the secrets each managed stack may receive are listed and taken back by stack and computer", async () => {
    const grants = memoryGrants();
    const deps = depsOver(grants);
    const web = { repo: "shop", stack: "web", device: "rog" };
    await addStackSecrets(grants, web, ["DB_URL"], "ada@acme.dev");
    const listed = await standingGrants(deps, everyone);
    expect(listed.grants).toMatchObject([{ kind: "stack", ...web, covers: ["DB_URL"], by: "ada@acme.dev" }]);
    expect(listed.stacks).toMatchObject([{ ...web, secrets: ["DB_URL"], grantedBy: "ada@acme.dev", grantedAt: expect.stringMatching(/^\d{4}-/u) }]);
    expect(await revokeGrant(deps, { kind: "stack", ...web, device: "omen" }, everyone)).toBe(false);
    expect(await revokeGrant(deps, { kind: "stack", ...web }, everyone)).toBe(true);
    expect((await grants.read()).grants).toEqual([]);
});
