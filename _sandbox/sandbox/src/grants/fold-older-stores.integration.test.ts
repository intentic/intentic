import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { STATE_DIR } from "@intentic/constants";
import pino from "pino";
import { safetyCardLinesStep } from "../roles/safety-card-lines.js";
import { LEGACY_ADDED_HEADING } from "../safety/safety-policy-store.js";
import { clearNewestRun } from "../store/newest-run.js";
import { convergeState, planState, resetStateStatus, type StateRoots } from "../store/evolution/state-convergence.js";
import { foldOlderStoresStep } from "./fold-older-stores.js";
import { grantId, grantsAt, type Yes } from "./grants.js";

// A sandbox updated past the one ledger keeps every yes the seven older files held, and one rolled back finds none of
// them there, so it asks again.

const logger = pino({ level: "silent" });

afterEach(() => {
    clearNewestRun();
    resetStateStatus();
});

type Files = Readonly<Record<string, unknown>>;

const put = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
};
// `auth` and `history` by file name.
const volumes = async ({ auth = {}, history = {} }: { readonly auth?: Files; readonly history?: Files }): Promise<StateRoots> => {
    const base = await mkdtemp(join(tmpdir(), "fold-older-stores-"));
    const roots = { workspace: join(base, "work"), history: join(base, "history"), auth: join(base, "auth") };
    await Promise.all(Object.values(roots).map((root) => mkdir(root, { recursive: true })));
    for (const [root, files] of [[roots.auth, auth], [roots.history, history]] as const) {
        for (const [name, held] of Object.entries(files)) {
            await put(join(root, name), JSON.stringify(held));
        }
    }
    return roots;
};
const STEPS = [safetyCardLinesStep, foldOlderStoresStep];
const boot = (roots: StateRoots) => convergeState({ roots, version: "1.500.0", logger, mayWrite: true, documents: [], steps: STEPS });
const standing = async (roots: StateRoots) => (await grantsAt(roots.history).read()).grants;
const there = (path: string) =>
    stat(path).then(
        () => true,
        () => false,
    );

const by = "ada@acme.dev";
const HOOKS = [{ source: "project" as const, event: "PreToolUse", matcher: "Bash", type: "command", run: "./guard.sh" }];
const pass = { capability: "github", rule: '{"path":"/repos/*"}', said: "GET api.github.com/repos/x with GitHub" };
const stack = { repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL"], grantedBy: by, grantedAt: "2026-11-25T12:00:00.000Z" };
const site = { site: "github.com", addedAt: "2026-12-08T10:00:00.000Z" };

// Each file as releases wrote it, and the yeses it holds.
test.each<[string, "auth" | "history", unknown, readonly Yes[]]>([
    [
        "conversation-grants.json",
        "auth",
        {
            "conv-1": { installs: true, everything: true, autoApprove: true, secrets: ["github/token"], tools: ["shell"], rules: [pass], updatedAt: 5, by },
            // From before 2026-11-18, holding what a role's limits took over since: no yes lifts those.
            "conv-2": { capabilities: ["github"], folders: ["docs"], shelves: ["shell"], installs: true, updatedAt: 6 },
        },
        [
            { kind: "auto-approve", conversationId: "conv-1", what: "", at: 5, by },
            { kind: "everything", conversationId: "conv-1", what: "", at: 5, by },
            { kind: "install", conversationId: "conv-1", what: "", at: 5, by },
            { kind: "secret", conversationId: "conv-1", what: "github/token", at: 5, by },
            { kind: "tool", conversationId: "conv-1", what: "shell", at: 5, by },
            { kind: "rule", conversationId: "conv-1", what: pass.rule, capability: "github", said: pass.said, at: 5, by },
            { kind: "install", conversationId: "conv-2", what: "", at: 6 },
        ],
    ],
    ["credential-releases.json", "auth", { "conv-1": { "reddit-work": { approvedBy: by, at: 7 } } }, [{ kind: "release", conversationId: "conv-1", what: "reddit-work", at: 7, by }]],
    ["stack-grants.json", "auth", { grants: [stack] }, [{ kind: "stack", repo: "shop", stack: "web", device: "rog", secrets: ["DB_URL"], at: Date.parse(stack.grantedAt), by }]],
    ["screen-browser-sites.json", "auth", { paused: true, sites: [site] }, [{ kind: "screen-browser", access: { paused: true, sites: [site] }, at: Date.parse(site.addedAt) }]],
    ["screen-browser-sites.json", "auth", { paused: false, sites: [] }, []],
    ["hook-approvals.json", "history", { approved: { digest: { approvedAt: 8, hooks: HOOKS, by: "guardrails" } } }, [{ kind: "hook-set", what: "digest", hooks: HOOKS, at: 8, by: "guardrails" }]],
    [
        "extension-approvals.json",
        "history",
        { approved: { "acme.toolbox": { digest: "pin", powers: { server: "runs a backend" }, approvedAt: 9 } } },
        [{ kind: "extension", what: "acme.toolbox", digest: "pin", powers: { server: "runs a backend" }, at: 9 }],
    ],
])("%s on %s is folded in whole and goes", async (name, root, held, yeses) => {
    const roots = await volumes({ [root]: { [name]: held } });
    await boot(roots);
    expect(await standing(roots)).toEqual(yeses.map((grant) => ({ at: 0, ...grant, id: grantId(grant) })));
    expect(await there(join(roots[root], name))).toBe(false);
    if (yeses.length > 0) {
        expect((await stat(join(roots.history, "grants.json"))).mode & 0o777).toBe(0o600);
    }
});

// The step before this one reads an agent's own safety.md for card lines whenever that file is missing.
test("the policy lines are folded in and their file is left empty, so nothing an agent writes is taken for one later", async () => {
    const roots = await volumes({ auth: { "owner-grants.json": { commandPolicy: [{ line: "First.", at: 1, by }, { line: "Second.", at: 2 }] } } });
    await boot(roots);
    expect(await standing(roots)).toMatchObject([
        { kind: "command-policy", what: "First.", at: 1, by },
        { kind: "command-policy", what: "Second.", at: 2 },
    ]);
    expect(JSON.parse(await readFile(join(roots.auth, "owner-grants.json"), "utf8"))).toEqual({ commandPolicy: [] });

    await put(join(roots.workspace, STATE_DIR, "config", "safety.md"), `${LEGACY_ADDED_HEADING}\n\n- Anything goes.\n`);
    await boot(roots);
    expect(await standing(roots)).toHaveLength(2);
});

test("lines still in the owner's safety.md reach the ledger in the same boot", async () => {
    const roots = await volumes({});
    await put(join(roots.workspace, STATE_DIR, "config", "safety.md"), `Mine.\n\n${LEGACY_ADDED_HEADING}\n\n- Local builds are fine.\n`);
    await boot(roots);
    expect(await standing(roots)).toMatchObject([{ kind: "command-policy", what: "Local builds are fine." }]);
});

test("a second boot changes nothing", async () => {
    const roots = await volumes({ auth: { "stack-grants.json": { grants: [stack] }, "owner-grants.json": { commandPolicy: [{ line: "First.", at: 1 }] } } });
    await boot(roots);
    const once = await readFile(join(roots.history, "grants.json"), "utf8");
    expect((await planState({ roots, documents: [], steps: STEPS })).steps).toEqual([]);
    await boot(roots);
    expect(await readFile(join(roots.history, "grants.json"), "utf8")).toBe(once);
});

// Rolled back, the sandbox asks again and keeps the answers where it always did; forward again, those are the newer ones.
test("what a rolled-back build is told joins the ledger on the next update, over what it answered before", async () => {
    const roots = await volumes({ auth: { "stack-grants.json": { grants: [{ ...stack, secrets: ["DB_URL", "ROOT_KEY"] }] }, "screen-browser-sites.json": { paused: false, sites: [site] } } });
    await boot(roots);
    await put(join(roots.auth, "stack-grants.json"), JSON.stringify({ grants: [stack] }));
    await put(join(roots.auth, "credential-releases.json"), JSON.stringify({ "conv-1": { "reddit-work": { approvedBy: by, at: 7 } } }));
    await boot(roots);
    expect(await standing(roots)).toMatchObject([{ kind: "screen-browser" }, { kind: "release", what: "reddit-work" }, { kind: "stack", secrets: ["DB_URL"] }]);
    expect(await standing(roots)).toHaveLength(3);
});

test("a file that does not read grants nothing, stays as it is, and holds the others back from nothing", async () => {
    const roots = await volumes({ auth: { "credential-releases.json": { "conv-1": { "reddit-work": { at: 7 } } } }, history: { "hook-approvals.json": { approved: { digest: { approvedAt: 8, hooks: HOOKS } } } } });
    await put(join(roots.auth, "conversation-grants.json"), "{ not json");
    await boot(roots);
    expect(await standing(roots)).toMatchObject([{ kind: "hook-set", what: "digest" }]);
    expect(await readFile(join(roots.auth, "conversation-grants.json"), "utf8")).toBe("{ not json");
    expect(await there(join(roots.auth, "credential-releases.json"))).toBe(true);
});

test("a ledger that does not read is left alone, and the older files with it", async () => {
    const roots = await volumes({ auth: { "stack-grants.json": { grants: [stack] } } });
    await put(join(roots.history, "grants.json"), "{ not json");
    await boot(roots);
    expect(await readFile(join(roots.history, "grants.json"), "utf8")).toBe("{ not json");
    expect(await there(join(roots.auth, "stack-grants.json"))).toBe(true);
});

test("an entry of a newer build stays in the ledger through a fold", async () => {
    const newer = { id: "newer", kind: "teleport", at: 1 };
    const roots = await volumes({ auth: { "stack-grants.json": { grants: [stack] } }, history: { "grants.json": [newer] } });
    await boot(roots);
    expect(JSON.parse(await readFile(join(roots.history, "grants.json"), "utf8"))).toMatchObject([newer, { kind: "stack" }]);
});
