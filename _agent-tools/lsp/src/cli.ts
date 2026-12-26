#!/usr/bin/env node
import { resolve } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { changedFiles } from "./changed.js";
import { checkLoose, checkProject, type RunLimits } from "./checker.js";
import { diagnoseFiles, diagnoseFrom } from "./diag.js";
import { projectsOf } from "./project.js";
import { QUEUED_RUN_TIMEOUT_MS, sandboxQueue } from "./queue.js";
import { rename } from "./rename.js";

// lsp: TypeScript rename and diagnostics for the agent; nothing stays resident.
//   lsp rename <file> <symbol> <newName> rename a declared symbol across its TS project
//   lsp diag <file...> check the projects these files are in and print what is wrong, in them and in the rest of the
//                       project (`diagnostics` is the same verb)
//   lsp diag --changed  the same for every file changed since the branch left main, untracked and deleted ones included
//   lsp diag --from <package dir> <file...>  files of other packages, checked through that package's own project
//   lsp --help | -h | help the usage, exit 0
// The agent-CLI contract (@intentic/agent-cli's run.ts): everything, errors included, goes to stdout, because an agent
// drops stderr and would read a refusal as an empty answer. Exit 0 is an answer ("no diagnostics" included), 2 is
// anything else: a usage error, an unloadable project, an internal failure. There is no "found nothing" 1.

const USAGE =
    "usage:\n  lsp rename <file> <symbol> <newName>\n  lsp diag <file...>\n  lsp diag --changed [<file...>]\n  lsp diag --from <package dir> <file...>";

// Asking for help is an answer, not a usage error: exit 0. Across 2026-09..10 agents' first call was `lsp --help` 180
// times and got "unknown command: --help" with exit 2, so the next call guessed a verb instead of reading the list.
const HELP_FLAGS = new Set(["--help", "-h"]);
// `diagnostics` is what the skill and the compiler call them; 9 to 25 calls a week typed it and were refused.
const DIAG = new Set(["diag", "diagnostics"]);

const say = (text: string): void => void process.stdout.write(text);

// A verdict someone asked for, unlike the post-edit hook's: each compiler run waits its turn in the sandbox's queue,
// saying so on stderr as every queued command does, and is then given as long as it takes on a machine short of memory.
const asked = (): RunLimits => ({ timeoutMs: QUEUED_RUN_TIMEOUT_MS, queue: sandboxQueue((text) => void process.stderr.write(text)) });

const runRename = async (args: readonly string[]): Promise<number> => {
    const [file, symbol, newName] = args;
    if (file === undefined || symbol === undefined || newName === undefined) {
        say(`lsp: rename needs <file> <symbol> <newName>\n${USAGE}\n`);
        return 2;
    }
    const path = resolve(file);
    // A rename on a half-loaded program could silently rename a subset of usages; refuse first, like diag.
    const [project] = projectsOf(path);
    const check = project === undefined ? await checkLoose([path], { limits: asked() }) : await checkProject(project, { limits: asked() });
    if ("failure" in check) {
        say(`lsp: rename unavailable, the project cannot be loaded well enough to find every usage: ${check.failure}\n`);
        return 2;
    }
    const result = await rename(path, symbol, newName);
    process.stdout.write(
        `renamed "${symbol}" → "${newName}": ${result.edits} occurrence(s) across ${result.changedFiles.length} file(s)\n${result.changedFiles
            .map((f) => `  ${f}`)
            .join("\n")}\n`,
    );
    return 0;
};

const sayLine = (line: string): void => say(`${line}\n`);

// What `--changed` checks: code and the files that configure it, not documents or assets.
const CHECKED = /\.([cm]?[jt]sx?|vue)$|(^|\/)(package\.json|tsconfig[^/]*\.json)$/u;

// `--from <dir>`: every file, wherever it lives, is checked as the package at <dir> sees it.
const runFrom = async (dir: string | undefined, files: readonly string[]): Promise<number> => {
    const refused = dir === undefined || files.length === 0 ? undefined : await diagnoseFrom(dir, files, asked(), sayLine);
    if (refused === undefined) {
        say(`lsp: diag --from needs the directory of a package with a tsconfig and at least one <file>\n${USAGE}\n`);
        return 2;
    }
    return refused ? 2 : 0;
};

const runDiag = async (args: readonly string[]): Promise<number> => {
    const from = args.indexOf("--from");
    if (from !== -1) {
        return await runFrom(
            args[from + 1],
            args.filter((_, index) => index !== from && index !== from + 1),
        );
    }
    const changed = args.includes("--changed");
    const named = args.filter((arg) => arg !== "--changed").map((arg) => resolve(arg));
    if (!changed && named.length === 0) {
        say(`lsp: diag needs at least one <file>\n${USAGE}\n`);
        return 2;
    }
    let paths = named;
    if (changed) {
        const found = changedFiles(process.cwd());
        if ("failure" in found) {
            say(`lsp: diag --changed: ${found.failure}\n`);
            return 2;
        }
        const relevant = found.files.filter((file) => CHECKED.test(file));
        say(`lsp: ${String(relevant.length)} changed file(s) to check since ${found.baseName}\n`);
        paths = [...new Set([...named, ...relevant])];
    }
    return (await diagnoseFiles(paths, asked(), sayLine)) ? 2 : 0;
};

const main = async (argv: readonly string[]): Promise<number> => {
    const [verb, ...rest] = argv;
    // Anywhere on the line (`lsp diag --help`), before a verb would read it as a file name.
    if (verb === "help" || argv.some((arg) => HELP_FLAGS.has(arg))) {
        say(`${USAGE}\n`);
        return 0;
    }
    if (verb === "rename") {
        return await runRename(rest);
    }
    if (verb !== undefined && DIAG.has(verb)) {
        return await runDiag(rest);
    }
    say(`${verb === undefined ? "" : `lsp: unknown command: ${verb}\n`}${USAGE}\n`);
    return 2;
};

// Piping into `head` closes stdout mid-write; that is a clean stop, not a crash.
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") {
        process.exit(Number(process.exitCode ?? 0));
    }
    throw error;
});

try {
    process.exitCode = await main(process.argv.slice(2));
} catch (error) {
    say(`lsp: ${errorMessage(error)}\n`);
    process.exitCode = 2;
}
