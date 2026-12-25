import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { REPO_CHECKS_FILE, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../composition.js";
import { declaredRepoChecks, readRepoDeclaration, repoCheckRules } from "./repo-checks.js";

// Reading the file a repository actually carries: what a real workspace hands the daemon, including the two ways a
// repository can hand it nothing.

const setup = (): string => mkdtempSync(join(tmpdir(), "repo-checks-"));

const declare = (root: string, repo: string, body: string): void => {
    const file = repo === "root" ? join(root, REPO_CHECKS_FILE) : join(root, repo, REPO_CHECKS_FILE);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
};

test("a declaration is read from inside the repository, and the workspace's own from the root", async () => {
    const root = setup();
    mkdirSync(join(root, "intentic", ".git"), { recursive: true });
    declare(root, "intentic", JSON.stringify({ checks: [{ when: "turn", run: "pnpm verify:turn" }] }));
    // One that declares nothing is no row at all.
    mkdirSync(join(root, "docs", ".git"), { recursive: true });
    declare(root, "root", JSON.stringify({ checks: [{ when: "turn", run: "pnpm lint" }] }));
    const found = await declaredRepoChecks(root);
    // "root" leads: the workspace's own repository is the one most sandboxes work in.
    expect(found.map((declaration) => declaration.repo)).toEqual(["root", "intentic"]);
    expect(found[1]?.checks).toEqual([{ when: "turn", run: "pnpm verify:turn" }]);
});

test("a file that is not JSON, or not a declaration, reports why and declares nothing, rather than half of something", async () => {
    const root = setup();
    for (const body of ["checks: [pnpm test]", `{ "checks": [ { "when": "turn", "run": "pnpm lint" }, { "when": "whenever", "run": "pnpm test" } ] }`]) {
        declare(root, "root", body);
        expect(await readRepoDeclaration(root, "root")).toMatchObject({ checks: [], error: expect.any(String) });
    }
});

test("a declaration that exists but cannot be read is that repository's error row, and the others still read", async () => {
    const root = setup();
    mkdirSync(join(root, "intentic", ".git"), { recursive: true });
    // A directory where the file belongs: readFile fails with EISDIR, which is neither "declares nothing" nor JSON.
    mkdirSync(join(root, "intentic", REPO_CHECKS_FILE), { recursive: true });
    declare(root, "root", JSON.stringify({ checks: [{ when: "turn", run: "pnpm lint" }] }));
    const found = await declaredRepoChecks(root);
    expect(found.map(({ repo, checks, error }) => ({ repo, checks: checks.length, error }))).toEqual([
        { repo: "root", checks: 1, error: undefined },
        { repo: "intentic", checks: 0, error: "the file could not be read (EISDIR)" },
    ]);
});

test("what the owner adopted in settings.json is what stands as rules", async () => {
    const root = setup();
    mkdirSync(join(root, "intentic", ".git"), { recursive: true });
    declare(root, "intentic", JSON.stringify({ checks: [{ when: "edit", run: "pnpm lint {file}" }, { when: "land", run: "pnpm verify" }] }));
    const declaration = await readRepoDeclaration(root, "intentic");

    const rules = await repoCheckRules({
        workspace: unstubbed<Services["workspace"]>("workspace", { root }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => SandboxSettingsSchema.parse({ adoptedChecks: { intentic: declaration?.fingerprint } }),
        }),
        logger: unstubbed<Services["logger"]>("logger", {}),
    });
    expect(rules).toMatchObject([{ moment: "file.edited", when: { repo: "intentic" }, action: { kind: "command", command: "pnpm lint {file}" } }]);
});
