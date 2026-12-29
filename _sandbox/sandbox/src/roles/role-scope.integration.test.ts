import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HookInput } from "@anthropic-ai/claude-agent-sdk";
import type { Fence } from "@intentic/sandbox-contract/policy/fence-paths";
import { MAIN_MOUNT, type WorktreeMapping } from "../workload/worktree-paths.js";
import { type RoleScope, roleScopeHooks } from "./role-scope.js";

// Where a role's folders meet the disk: a link inside a folder is judged by where it leads, in the checkout the turn runs in.

let base: string;
let root: string;

const file = async (path: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, "x");
};
const link = async (target: string, path: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await symlink(target, path);
};

beforeAll(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), "role-scope-")));
    root = join(base, "work");
    await Promise.all(
        ["support/a.md", "finance/pay.md", "node_modules/.pnpm/zod/index.d.ts", "teams/desk/a.md", "public/index.html"].map((path) =>
            file(join(root, path)),
        ),
    );
    await link("../finance", join(root, "support/books"));
    await link(join(root, "finance"), join(root, "support/ledger"));
    await link("books", join(root, "support/twice"));
    await link("../finance/new.md", join(root, "support/new.md"));
    await link("loop", join(root, "support/loop"));
    await link("/etc", join(root, "support/etc"));
    await link("../public", join(root, "support/site"));
    await link("../../node_modules/.pnpm/zod", join(root, "support/node_modules/zod"));
    await link("../../finance", join(root, "support/node_modules/finance"));
    await link("teams/desk", join(root, "desk"));
    await link(".", join(root, "all"));
});

afterAll(() => rm(base, { recursive: true, force: true }));

const scope = (fence: Fence = ["support"], extra: Partial<RoleScope> = {}): RoleScope => ({
    cwd: root,
    start: join(root, "support"),
    fence,
    sandbox: true,
    ...extra,
});

// The refusal of one call, asked as the Claude CLI asks its hook, from the folder the turn starts in.
const refusalOf = async (held: RoleScope, tool_name: string, tool_input: Record<string, unknown>): Promise<string | undefined> => {
    // SAFETY: the hook reads the event's name, the tool, its input and its cwd, all of them here.
    const event = { hook_event_name: "PreToolUse", tool_name, tool_input, cwd: held.start } as unknown as HookInput;
    const answer = await roleScopeHooks(held).PreToolUse?.[0]?.hooks[0]?.(event, undefined, { signal: new AbortController().signal });
    return (answer as { hookSpecificOutput?: { permissionDecisionReason?: string } } | undefined)?.hookSpecificOutput?.permissionDecisionReason;
};
const read = (path: string, held: RoleScope = scope()): Promise<string | undefined> => refusalOf(held, "Read", { file_path: path });

test.each<[what: string, tool: string, input: Record<string, unknown>, refusal: string | undefined]>([
    ["a file inside", "Read", { file_path: "a.md" }, undefined],
    ["a file that does not exist yet", "Write", { file_path: "drafts/b.md" }, undefined],
    [
        "a file through a link out",
        "Read",
        { file_path: "books/pay.md" },
        "support/books/pay.md (a link to finance/pay.md): This role works inside support",
    ],
    ["through an absolute link out", "Read", { file_path: "ledger/pay.md" }, "finance/pay.md"],
    ["through a link to a link", "Read", { file_path: "twice/pay.md" }, "finance/pay.md"],
    ["a new file under a link out", "Write", { file_path: "books/2027/new.md" }, "finance/2027/new.md"],
    // Written through, the link would make the file it names: its nearest existing parent alone is the folder it sits in.
    ["a link to a file that does not exist yet", "Write", { file_path: "new.md" }, "finance/new.md"],
    ["a link that leads nowhere", "Read", { file_path: "loop/a.md" }, "support"],
    ["a search of a link out", "Grep", { pattern: "x", path: "books" }, "finance"],
    ["a glob through a link out", "Glob", { pattern: "books/*.md" }, "finance"],
    ["a listing of a link out", "LS", { path: "books" }, "finance"],
    ["a climb the kernel makes from where the link leads", "Edit", { path: "books/../finance/pay.md" }, "finance/pay.md"],
    ["a link out of the workspace", "Read", { file_path: "etc/hostname" }, undefined],
    // pnpm links every package of a folder into the workspace's own node_modules, which a fenced person's sandbox carries too.
    ["an installed dependency", "Read", { file_path: "node_modules/zod/index.d.ts" }, undefined],
    ["a change to one", "Edit", { file_path: "node_modules/zod/index.d.ts" }, "node_modules/.pnpm/zod"],
    ["a dependency that is a folder of the workspace", "Read", { file_path: "node_modules/finance/pay.md" }, "finance/pay.md"],
    ["the dependencies themselves, by their own path", "Read", { file_path: "../node_modules/.pnpm/zod/index.d.ts" }, "node_modules/.pnpm/zod"],
])("%s", async (_what, tool, input, refusal) => {
    expect(await refusalOf(scope(), tool, input)).toEqual(refusal === undefined ? undefined : expect.stringContaining(refusal));
});

test("a folder that is itself a link holds what it leads to, and one that leads to the workspace itself holds nothing", async () => {
    expect(await read(join(root, "desk/a.md"), scope(["desk"]))).toBeUndefined();
    // A CLI started in the folder names its real path.
    expect(await read(join(root, "teams/desk/a.md"), scope(["desk"]))).toBeUndefined();
    expect(await read(join(root, "finance/pay.md"), scope(["desk"]))).toContain("inside desk");
    expect(await read(join(root, "all/finance/pay.md"), scope(["all"]))).toContain("inside all");
});

test("a write through a link into the public outbox is a change to the sandbox", async () => {
    const held = scope(["support", "public"], { sandbox: false });
    expect(await refusalOf(held, "Write", { file_path: "site/x.html" })).toContain("public outbox");
    expect(await refusalOf(held, "Read", { file_path: "site/index.html" })).toBeUndefined();
});

test("a turn in its own checkout is judged by that checkout's links, and by every name the workspace goes by there", async () => {
    const worktree = join(base, "worktrees/c1");
    await file(join(worktree, "support/ledger/a.md"));
    await link(join(root, "finance"), join(worktree, "support/own"));
    const checkout: WorktreeMapping = { root, worktree, mirrors: [] };
    const held = scope(["support"], { checkout });

    // The main tree's `support/ledger` leads out; this checkout's is a folder.
    expect(await read(join(root, "support/ledger/a.md"), held)).toBeUndefined();
    expect(await read(join(root, "support/own/pay.md"), held)).toContain("finance/pay.md");
    expect(await read(join(worktree, "finance/pay.md"), held)).toContain("finance/pay.md");
    expect(await read(join(worktree, "support/a.md"), held)).toBeUndefined();
    expect(await read(`${MAIN_MOUNT}/finance/pay.md`, held)).toContain("finance/pay.md");
    expect(await read(`${MAIN_MOUNT}/support/books/pay.md`, held)).toContain("finance/pay.md");
    // A runtime kept in its checkout only by its working directory can still name the shared tree.
    const byCwd = scope(["support"], { cwd: worktree, start: join(worktree, "support"), root });
    expect(await read("a.md", byCwd)).toBeUndefined();
    expect(await read(join(root, "finance/pay.md"), byCwd)).toContain("finance/pay.md");
    expect(await refusalOf(byCwd, "Grep", { pattern: "x", path: base })).toContain(`${worktree}/support`);
});

test("a link to where the workspace is held again is judged as that place, wherever the link is", async () => {
    const history = join(base, "history");
    const kept = join(history, "logs/raw-output/mcp-c1-9f1c7c1e-6f0e-4b39-9f0a-1d2e3f405162.log");
    await Promise.all([file(join(history, "worktrees/c2/finance/pay.md")), file(kept)]);
    await link(join(history, "worktrees/c2"), join(root, "support/other"));
    await link(kept, join(root, "support/kept.log"));
    await link(join(history, "worktrees"), join(base, "aside"));
    await file(join(root, ".agents/skills/desk/SKILL.md"));
    await link(join(root, ".agents/skills/desk"), join(base, "home/skills/desk"));
    await file(join(root, ".intentic/records/sessions/a.jsonl"));
    await link(join(root, ".intentic/records/sessions"), join(base, "home/sessions"));
    await link(join(root, "finance"), join(base, "elsewhere"));
    const held = scope(["support"], { copies: { history, conversationId: "c1" } });

    expect(await read("other/finance/pay.md", held)).toContain("support/other/finance/pay.md (a link to");
    expect(await refusalOf(held, "Grep", { pattern: "x", path: "other" })).toContain("inside support");
    expect(await refusalOf(held, "Glob", { pattern: "other/**" })).toContain("inside support");
    expect(await refusalOf(held, "Write", { file_path: "other/finance/new.md" })).toContain("inside support");
    expect(await read("kept.log", held)).toBeUndefined();
    expect(await read(join(base, "aside/c2/finance/pay.md"), held)).toContain("inside support");
    // The daemon's own link into the workspace, a skill's folder, stays as it was; another, or a climb from where one of the
    // daemon's leads, is the folder it ends in.
    expect(await read(join(base, "home/skills/desk/SKILL.md"), held)).toBeUndefined();
    expect(await read(join(base, "elsewhere/pay.md"), held)).toContain("finance/pay.md: This role works inside support");
    expect(await read(`${base}/home/sessions/../../../finance/pay.md`, held)).toContain("finance/pay.md: This role works inside support");
    expect(await read(`${base}/home/sessions/../../../support/a.md`, held)).toBeUndefined();
});

// A hosted machine keeps both on its one volume, /data, and links /work and /history there (docker-entrypoint.sh).
test("the workspace and the history volume are judged by where they are kept, too, when they are links there", async () => {
    const data = join(base, "data");
    await Promise.all(
        ["work/support/a.md", "work/finance/pay.md", "history/worktrees/c1/support/a.md", "history/worktrees/c2/support/a.md"].map((path) =>
            file(join(data, path)),
        ),
    );
    await link("../finance", join(data, "history/worktrees/c1/support/books"));
    const [work, history] = [join(base, "linked/work"), join(base, "linked/history")];
    await link(join(data, "work"), work);
    await link(join(data, "history"), history);
    const held = scope(["support"], {
        cwd: work,
        start: join(work, "support"),
        checkout: { root: work, worktree: join(history, "worktrees/c1"), mirrors: [] },
        copies: { history, conversationId: "c1" },
    });

    expect(await read(join(data, "work/support/a.md"), held)).toBeUndefined();
    expect(await read(join(data, "work/finance/pay.md"), held)).toContain("finance/pay.md: This role works inside support");
    expect(await read(join(data, "work/support/books/pay.md"), held)).toContain("a link to finance/pay.md");
    expect(await read(join(data, "history/worktrees/c1/support/a.md"), held)).toBeUndefined();
    expect(await read(join(data, "history/worktrees/c1/finance/pay.md"), held)).toContain("finance/pay.md: This role works inside support");
    expect(await read(join(data, "history/worktrees/c2/support/a.md"), held)).toContain("inside support");
    expect(await read(join(history, "worktrees/c2/support/a.md"), held)).toContain("inside support");
    expect(await refusalOf(held, "Grep", { pattern: "x", path: data })).toContain("inside support");
    expect(await refusalOf(held, "Grep", { pattern: "x", path: join(data, "work/support") })).toBeUndefined();
});
