import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { INDEX_RUN_FILE_LIMIT, type IndexRun } from "@intentic/sandbox-contract/schemas/git/index-run";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { createApp } from "../app.js";
import type { CompositionCore } from "../composition.js";
import { testConfig } from "../env.config.testing.js";
import { clientFor, errorCode } from "../harness/route-client.testing.js";
import { services } from "../harness/route-services.testing.js";
import { workspacePaths } from "../workspace/workspace.js";
import { gitSlice } from "./git-slice.js";
import { newRepo, sh, tempDir, write } from "./git.testing.js";

// The stage and commit runs over real git, driven over the daemon's HTTP surface as the Changes panel drives them: the
// guardrail on a tree past its line, dependency dirs left out, a commit's answer, and a cancel that kills a hung commit.

// The slice builds over nothing of the core; a stub that throws on any read says so.
const realGit = gitSlice.build(unstubbed<CompositionCore>("core", {})).git;

// A workspace holding one committed project repo, `app`, and a client on it.
const workspace = async () => {
    const root = await tempDir();
    const app = await newRepo(join(root, "app"), { "README.md": "# app\n", "gen/.gitkeep": "" });
    const { git } = clientFor(createApp(services({ workspace: workspacePaths(root), git: realGit })));
    const settled = (): Promise<IndexRun> =>
        waitFor(async () => {
            const run = await git.indexRunState({ repo: "app" });
            if (run.status === "running") {
                throw new Error(`still ${run.phase ?? "running"}`);
            }
            return run;
        }, SETTLES);
    return { app, git, settled };
};

test("a stage-all past the guardrail holds before touching the index, names the dirs, and stages once confirmed, never a dependency dir", async () => {
    const { app, git, settled } = await workspace();
    const generated = INDEX_RUN_FILE_LIMIT + 50;
    await write(app, Object.fromEntries(Array.from({ length: generated }, (_, index) => [`gen/f${index}.txt`, "x\n"])));
    // Dependency trees at the top and nested: the project excludes keep both out of what a stage-all counts or takes.
    await write(app, { "main.py": "print('hi')\n", "node_modules/pkg/index.js": "\n", "tools/venv/lib/site.py": "\n" });
    const staged = () => sh(app, "diff", "--cached", "--name-only");

    await git.indexRunStart({ repo: "app", op: "stage" });
    const held = await settled();
    expect(held).toMatchObject({ status: "error", held: { files: generated + 1, dirs: [{ dir: "gen", files: generated }, { dir: "", files: 1 }] } });
    expect(await staged()).toBe("");

    await git.indexRunStart({ repo: "app", op: "stage", confirmed: true });
    expect(await settled()).toMatchObject({ status: "passed", files: { total: generated + 1, done: generated + 1 } });
    const paths = (await staged()).split("\n");
    expect(paths).toHaveLength(generated + 1);
    expect(paths.filter((path) => /node_modules|venv/.test(path))).toEqual([]);
});

test("while a commit hangs in its hook, the same start joins it, a stage is refused, and cancel kills it with nothing recorded", async () => {
    const { app, git, settled } = await workspace();
    // Held until cleanup, so a slow Changes scan cannot outlast the hook and miss the running commit.
    await write(app, { "a.ts": "export const a = 1;\n", ".git/hooks/pre-commit": "#!/bin/sh\nwhile [ -d .git ] && [ ! -f .git/release-hook ]; do sleep 0.05; done\nexit 1\n" });
    await chmod(join(app, ".git", "hooks", "pre-commit"), 0o755);
    const head = await sh(app, "rev-parse", "HEAD");
    const commit = { repo: "app", op: "commit", target: {}, message: "feat: hung" } as const;
    try {
        const first = await git.indexRunStart(commit);
        await waitFor(async () => expect((await git.indexRunState({ repo: "app" })).phase).toBe("committing"), SETTLES);
        expect((await git.indexRunStart(commit)).id).toBe(first.id);
        expect(await errorCode(git.indexRunStart({ repo: "app", op: "stage" }))).toBe("CONFLICT");
        // The Changes response says the repo is committing, as it does for the one-request commit.
        expect((await git.changes()).committing).toEqual(["app"]);
        await git.indexRunCancel({ repo: "app" });
        expect(await settled()).toMatchObject({ status: "cancelled", id: first.id });
        expect(await sh(app, "rev-parse", "HEAD")).toBe(head);
    } finally {
        await write(app, { ".git/release-hook": "" });
    }
});

// Who pressed Commit is who the commit names, by the identity they set, under the owner's policy; until 2026-11-04 every
// panel commit was `intentic` whoever pressed it. The one person of a sandbox nobody signs in to is this test's caller.
test("a panel commit is authored by the person who pressed it under `person`, and committed by intentic", async () => {
    const root = await tempDir();
    const app = await newRepo(join(root, "app"));
    const client = clientFor(
        createApp(
            services({
                workspace: workspacePaths(root),
                git: realGit,
                config: { ...testConfig, historyRoot: await tempDir() },
                sandboxSettings: { get: async () => SandboxSettingsSchema.parse({ commitAttribution: "person" }) },
            }),
        ),
    );
    await client.settings.setCommitIdentity({ identity: { name: "Ada Lovelace", email: "ada@example.com" } });
    await write(app, { "main.py": "print('hi')\n" });
    // Nothing left to show: the answer drops the row.
    expect(await client.git.commit({ repo: "app", stage: {}, message: "feat: greet" })).toEqual({ committed: true });
    expect(await sh(app, "log", "-1", "--format=%an <%ae> | %cn <%ce> | %s")).toBe("Ada Lovelace <ada@example.com> | intentic <agent@intentic.dev> | feat: greet");

    // Forgotten, the next commit names nobody again.
    await client.settings.setCommitIdentity({ identity: null });
    await write(app, { "main.py": "print('bye')\n" });
    await client.git.indexRunStart({ repo: "app", op: "commit", target: {}, message: "feat: part" });
    const run = await waitFor(async () => {
        const state = await client.git.indexRunState({ repo: "app" });
        expect(state.status).not.toBe("running");
        return state;
    }, SETTLES);
    expect(run).toMatchObject({ status: "passed", result: { committed: true } });
    expect(await sh(app, "log", "-1", "--format=%an <%ae>")).toBe("intentic <agent@intentic.dev>");
});
