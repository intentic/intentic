import { cp, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runtimeGeneration } from "../seams/runtime-feed.js";
import { type Grant, grantId, grantsAt, memoryGrants } from "./grants.js";

// The ledger of standing yeses: one per thing it covers, kept across restarts, answered from memory where a gate cannot
// wait, granting nothing where it cannot be read, and never written over then.

const volume = (): Promise<string> => mkdtemp(join(tmpdir(), "grants-"));
const fileOf = (root: string): string => join(root, "grants.json");
// The ledger as the next process opens it: the same file, with nothing in memory.
const restarted = async (root: string) => {
    const next = await volume();
    await cp(root, next, { recursive: true });
    const grants = grantsAt(next);
    await grants.ready;
    return grants;
};

const LINE = "Deleting build directories under /work is fine.";
const RELEASE = { kind: "release", conversationId: "conv-1", what: "reddit-work" } as const;
const RULE = { kind: "rule", conversationId: "conv-1", capability: "github", what: '{"method":"GET","path":"/repos/*"}' } as const;

test("a yes outlasts the process that heard it, and so does taking it back", async () => {
    const root = await volume();
    const grants = grantsAt(root);
    await grants.give({ kind: "command-policy", what: LINE, at: 100, by: "ada@acme.dev" });
    await grants.give({ ...RELEASE, by: "ada@acme.dev", at: 10 });

    const after = await restarted(root);
    expect((await after.read()).grants).toEqual([
        { id: grantId({ kind: "command-policy", what: LINE }), kind: "command-policy", what: LINE, at: 100, by: "ada@acme.dev" },
        { id: grantId(RELEASE), ...RELEASE, at: 10, by: "ada@acme.dev" },
    ]);
    // From memory, for the exits that cannot wait.
    expect(after.held(RELEASE)?.by).toBe("ada@acme.dev");

    expect((await grants.revoke(grantId(RELEASE)))?.kind).toBe("release");
    expect(await grants.revoke(grantId(RELEASE))).toBeUndefined();
    expect(grants.held(RELEASE)).toBeUndefined();
    expect((await restarted(root)).held(RELEASE)).toBeUndefined();
});

test("a yes covers exactly what it names", async () => {
    const grants = memoryGrants();
    await grants.give({ ...RULE, said: "GET api.github.com/repos/x with GitHub" });
    expect(grants.held(RULE)?.said).toBe("GET api.github.com/repos/x with GitHub");
    expect(grants.held({ ...RULE, capability: "linear" })).toBeUndefined();
    expect(grants.held({ ...RULE, conversationId: "conv-2" })).toBeUndefined();
    // One without its capability is nobody's, and a secret named like a tool is another yes.
    expect(grantId({ kind: "rule", conversationId: "conv-1", what: RULE.what })).not.toBe(grantId(RULE));
    await grants.give({ kind: "secret", conversationId: "conv-1", what: "shell" });
    expect(await grants.find({ kind: "tool", conversationId: "conv-1", what: "shell" })).toBeUndefined();
});

test("one that already stands keeps who gave it, and one with another pin replaces it", async () => {
    const grants = memoryGrants(() => 1);
    expect(await grants.give({ kind: "command-policy", what: LINE, by: "ada@acme.dev" })).toBe(true);
    expect(await grants.give({ kind: "command-policy", what: LINE, by: "bob@acme.dev" })).toBe(false);
    const extension = { kind: "extension", what: "acme.toolbox" } as const;
    await grants.give({ ...extension, digest: "a", powers: {} });
    expect(await grants.give({ ...extension, digest: "b", powers: { server: "runs a backend" } })).toBe(true);
    expect((await grants.read()).grants.map(({ kind, by }) => [kind, by])).toEqual([
        ["command-policy", "ada@acme.dev"],
        ["extension", undefined],
    ]);
    expect((await grants.find(extension))?.digest).toBe("b");
});

test("a conversation that is gone takes its yeses with it, and nobody else's", async () => {
    const grants = memoryGrants();
    await grants.give({ ...RELEASE, by: "ada@acme.dev" });
    await grants.give({ kind: "install", conversationId: "conv-1", what: "" });
    await grants.give({ kind: "install", conversationId: "conv-2", what: "" });
    await grants.give({ kind: "command-policy", what: LINE });
    await grants.forget("conv-1");
    expect((await grants.read()).grants.map((grant) => ("conversationId" in grant ? grant.conversationId : grant.kind))).toEqual(["conv-2", "command-policy"]);
    expect(grants.held(RELEASE)).toBeUndefined();
});

test("each write that changed something is told once, after it landed, and one that changed nothing is not", async () => {
    const grants = memoryGrants();
    const heard: string[] = [];
    const told = runtimeGeneration("grants");
    // A listener that throws neither fails the write nor keeps the others from hearing it.
    grants.onChange(() => {
        throw new Error("a broken view");
    });
    const stop = grants.onChange((changed) => heard.push(changed.map((grant: Grant) => `${grant.kind}${grants.held(grant) === undefined ? " gone" : ""}`).join(",")));

    await grants.give({ kind: "everything", conversationId: "conv-1", what: "" });
    await grants.give({ kind: "everything", conversationId: "conv-1", what: "" });
    await grants.revoke(grantId({ kind: "everything", conversationId: "conv-1" }));
    await grants.forget("conv-1");
    expect(heard).toEqual(["everything", "everything gone"]);
    stop();
    await grants.give({ kind: "everything", conversationId: "conv-1", what: "" });
    expect(heard).toHaveLength(2);
    // The Allowed list hears each from the feed.
    expect(runtimeGeneration("grants")).toBeGreaterThan(told);
});

test("a ledger that cannot be read grants nothing, says so, and is never written over", async () => {
    const root = await volume();
    await writeFile(fileOf(root), "{ not json");
    const grants = grantsAt(root);
    await grants.ready;
    expect(await grants.read()).toEqual({ grants: [], unreadable: true });
    await expect(grants.give({ ...RELEASE, by: "ada@acme.dev" })).rejects.toThrow("grants.json could not be read");
    expect(grants.held(RELEASE)).toBeUndefined();
    expect(await grants.revoke(grantId(RELEASE))).toBeUndefined();
    expect(await readFile(fileOf(root), "utf8")).toBe("{ not json");
});

test("one entry this build cannot read grants nothing by itself, and stays for the build that wrote it", async () => {
    const root = await volume();
    const newer = { id: "from-a-newer-build", kind: "teleport", what: "anywhere", at: 1 };
    // A release nobody is named on is not one.
    const nameless = { id: grantId(RELEASE), ...RELEASE, at: 2 };
    await writeFile(fileOf(root), JSON.stringify([newer, nameless]));
    const grants = grantsAt(root);
    await grants.ready;
    expect(await grants.read()).toEqual({ grants: [], unreadable: false });
    expect(grants.held(RELEASE)).toBeUndefined();
    await grants.give({ kind: "command-policy", what: LINE, at: 3 });
    expect(JSON.parse(await readFile(fileOf(root), "utf8"))).toEqual(expect.arrayContaining([newer, nameless, expect.objectContaining({ what: LINE })]));
});

test("the file is the daemon's alone to read", async () => {
    const root = await volume();
    await grantsAt(root).give({ kind: "command-policy", what: LINE });
    expect((await stat(fileOf(root))).mode & 0o777).toBe(0o600);
    // Every handle on one volume is the same ledger, so a yes given through one answers through all.
    expect(grantsAt(root)).toBe(grantsAt(root));
});
