import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("codeql-languages.sh", import.meta.url));
const ALL = ["javascript-typescript", "rust", "actions"];

test("scans the languages a push touched, and all of them when it cannot tell", (t) => {
    const root = mkdtempSync(join(tmpdir(), "codeql-languages-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const git = (...args) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, env, encoding: "utf8" });
    let edits = 0;
    const commit = (...paths) => {
        for (const path of paths) {
            mkdirSync(dirname(join(root, path)), { recursive: true });
            edits += 1;
            writeFileSync(join(root, path), String(edits));
        }
        git("add", "-A");
        git("commit", "-qm", "x");
    };
    const languages = (...base) => JSON.parse(execFileSync("bash", [SCRIPT, ...base], { cwd: root, env, encoding: "utf8" }));
    git("init", "-q", "-b", "main");
    commit("README.md");

    const touching = [
        [["docs/a.md", "_editor/ui/theme.css"], []],
        [["_editor/web/src/App.vue"], ["javascript-typescript"]],
        [["_shared/base/package.json"], ["javascript-typescript"]],
        [["_hosts/ic/ic-client/src/plan.rs", "docs/a.md"], ["rust"]],
        [["_hosts/ic/Cargo.lock"], ["rust"]],
        [[".github/workflows/ci.yml", "_tools/x.mjs"], ["javascript-typescript", "actions"]],
        [[".github/codeql/codeql-config.yml"], ALL],
    ];
    for (const [paths, expected] of touching) {
        commit(...paths);
        assert.deepEqual(languages("HEAD^"), expected, paths.join(", "));
    }

    for (const base of [[], [""], ["0".repeat(40)], ["1".repeat(40)]]) {
        assert.deepEqual(languages(...base), ALL);
    }
});
