import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The CLI as an agent runs it, a subprocess whose stderr it throws away: every refusal must reach stdout, and its exit
// code must not be the 1 a search tool uses for "found nothing". Only the paths that answer before any compiler starts.
const CLI = fileURLToPath(new URL("./cli.ts", import.meta.url));

test.each([
    [[], 2, "usage:"],
    [["diag", "--help"], 0, "usage:"],
    [["refactor"], 2, "lsp: unknown command: refactor"],
    [["rename", "a.ts"], 2, "lsp: rename needs <file> <symbol> <newName>"],
    [["diagnostics"], 2, "lsp: diag needs at least one <file>"],
    [["diag", "--from", "/", "a.ts"], 2, "lsp: diag --from needs the directory of a package with a tsconfig and at least one <file>"],
])("lsp %p exits %d and says why on stdout", (argv, code, said) => {
    const run = spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8" });
    expect({ code: run.status, said: run.stdout.split("\n")[0], stderr: run.stderr }).toEqual({ code, said, stderr: "" });
});
