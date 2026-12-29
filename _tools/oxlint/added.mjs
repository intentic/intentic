// WHAT AN EDIT ADDED TO THE LINT, read against the file as it was: the per-edit hook (lint-edit.mjs) asks it of the file
// it was handed, against HEAD. A rule set with a backlog (.oxlintrc.plugins.json) is enforced this way, on what an edit
// adds and never on what it found.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";
import { lintHere, OXLINT_ENV } from "./in-process.mjs";

/** The extensions `pnpm lint` reads. */
export const LINTABLE = new Set([`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.mjs`, `.cjs`, `.jsx`, `.vue`, `.astro`]);

/** The enforced rule set, and the one with a backlog that is held only to what a change adds (it repeats the root's ignores). */
export const ROOT_CONFIG = `.oxlintrc.json`;
export const PLUGINS_CONFIG = `.oxlintrc.plugins.json`;

// The rules only the plugins config adds; the root rules are `pnpm lint`'s to report whole.
const PLUGIN_RULE = /^anti-slop\(/u;

const OXLINT_TIMEOUT_MS = 60_000;

/** The oxlint binary for `checkout`: its own, else the one beside this script (a bare copy may not mirror node_modules). */
export const oxlintIn = (checkout) =>
    [checkout, repoRoot(import.meta.url)].map((dir) => join(dir, `node_modules/.bin/oxlint`)).find((bin) => existsSync(bin));

/**
 * The command that runs `oxlint` with `args`: node on the package's own entry when it sits beside the `.bin` shim, else
 * the shim. The shim is a shell script that finds node and the package (a `readlink`, a `sed`, a `uname`) only to start
 * node on that entry, which is what this starts directly, on the node already running.
 */
const oxlintCommand = (oxlint, args) => {
    const entry = join(dirname(oxlint), `../oxlint/bin/oxlint`);
    return existsSync(entry) ? [process.execPath, [entry, ...args]] : [oxlint, args];
};

/**
 * `--threads` for a run over `files` files: one per file, up to the machine's cores, which is oxlint's own default.
 * oxlint lints a file on one thread, so the rest of a default pool over one file only start and spin: on one daemon
 * `.ts` file under the plugins config, 0.47 s of CPU at the default and 0.28 s at one thread, the same wall time and
 * the same report (2026-11-24, 16 cores).
 */
const threadsFor = (files) => [`--threads`, String(Math.max(1, Math.min(files, availableParallelism())))];

// HOW A FINDING NOW IS MATCHED TO ONE BEFORE: by rule and message with every number blanked, never position, since an
// insertion above shifts every offset below it.
const identityOf = (d) => `${d.code} ${d.message.replaceAll(/\d+/gu, `#`)}`;

// The value measured, the first number in the message ("nested too deeply (5)"); undefined for a rule that counts nothing.
const measured = (d) => {
    const found = /\d+/u.exec(d.message)?.[0];
    return found === undefined ? undefined : Number(found);
};

// Each diagnostic's `pick`, grouped by its identity.
const grouped = (list, pick) => {
    const groups = new Map();
    for (const d of list) {
        groups.set(identityOf(d), [...(groups.get(identityOf(d)) ?? []), pick(d)]);
    }
    return groups;
};

// Of one identity's diagnostics, those the baseline's values do not account for. Equal values pair off first, so a new
// finding is never blamed on an untouched one of the same identity; the rest pair smallest to smallest.
const unaccounted = (list, baselineValues) => {
    const held = [...baselineValues];
    const unmatched = [];
    for (const d of list) {
        const at = held.indexOf(measured(d));
        if (at === -1) {
            unmatched.push(d);
        } else {
            held.splice(at, 1);
        }
    }
    unmatched.sort((left, right) => (measured(left) ?? 0) - (measured(right) ?? 0));
    held.sort((left, right) => (left ?? 0) - (right ?? 0));
    return unmatched.filter((d, index) => {
        const value = measured(d);
        const was = held[index];
        const grew = value !== undefined && was !== undefined && value > was;
        return index >= held.length || grew;
    });
};

// A plugin finding that names its symbol ("Rename symbol "STATE_SHAPES" …") is about that name, and such a rule flags
// every reference to it: one more use of a name the file already had is not a new name. Those count once per file.
const namesItsSymbol = (d) => PLUGIN_RULE.test(d.code) && /"[^"]+"/u.test(d.message);

/**
 * What one file's `current` diagnostics have that its `baseline` did not: an identity the baseline lacked, or one whose
 * measured value grew (identityOf says what an identity is).
 */
export const introduced = (current, baseline) => {
    const before = grouped(baseline, measured);
    return [...grouped(current, (d) => d)].flatMap(([key, list]) => {
        if (namesItsSymbol(list[0]) && before.has(key)) {
            return [];
        }
        return unaccounted(list, before.get(key) ?? []);
    });
};

// The flags of a JSON report under `config`, the file aside.
const reportFlags = (checkout, config) => [
    `-c`,
    join(checkout, config),
    `-f`,
    `json`,
    `--no-error-on-unmatched-pattern`,
    // Not --silent: it empties the JSON report too. Only the plugins config knows every rule a directive may name, so
    // only it can call a disable comment dead; the root config would misread the anti-slop ones.
    ...(config === PLUGINS_CONFIG ? [`--report-unused-disable-directives`] : []),
];

// A JSON report's files linted and diagnostics; undefined for output that is not one (a crash, a timeout, a plugin that no
// longer loads).
const parsedReport = (printed) => {
    try {
        const parsed = JSON.parse(printed);
        return Number.isInteger(parsed.number_of_files) ? { files: parsed.number_of_files, diagnostics: parsed.diagnostics ?? [] } : undefined;
    } catch {
        // output that is not oxlint's JSON is the "did not answer" every caller reports
        return undefined;
    }
};

// What the command prints for `args`, a failing exit's output included: oxlint exits non-zero with findings, its report
// printed all the same.
const oxlintPrints = (oxlint, checkout, args) => {
    const [file, argv] = oxlintCommand(oxlint, args);
    try {
        return execFileSync(file, argv, {
            cwd: checkout,
            encoding: `utf8`,
            stdio: [`ignore`, `pipe`, `ignore`],
            env: { ...process.env, ...OXLINT_ENV },
            timeout: OXLINT_TIMEOUT_MS,
            maxBuffer: 64 * 1024 * 1024,
        });
    } catch (error) {
        return String(error?.stdout ?? ``);
    }
};

/**
 * oxlint's report on `file` under `config` (`{ files, diagnostics }`, `files` the number it judged), run from `checkout`
 * with `flags` before the report's own; undefined when it answered with anything else. In this process, else by the
 * command. One file, so it runs on one thread (`threadsFor`).
 */
export const report = async (oxlint, checkout, config, file, flags = []) => {
    const args = [...threadsFor(1), ...flags, ...reportFlags(checkout, config), file];
    return parsedReport(await lintHere(oxlint, checkout, args)) ?? parsedReport(oxlintPrints(oxlint, checkout, args));
};

/** Diagnostics for `content` read as the file at `rel`, from a scratch copy outside the tree that keeps its basename. */
export const diagnosticsOf = async (oxlint, checkout, config, rel, content) => {
    // Same basename, so filename-shaped overrides (`**/*.test.ts`) still apply; outside the tree, so no full lint reads it.
    const scratch = mkdtempSync(join(tmpdir(), `oxlint-baseline-`));
    try {
        const copy = join(scratch, basename(rel));
        writeFileSync(copy, content);
        return (await report(oxlint, checkout, config, copy))?.diagnostics;
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
};
