#!/usr/bin/env node
// `node _tools/oxlint/lint-edit.mjs <file>`: autofixes the file silently, then reports only the diagnostics its HEAD
// version did not have, under the root rules and the plugin tier (.oxlintrc.plugins.json, added.mjs).
// Exit 2 with the report, else 0, including whenever it cannot measure (no binary, no git).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { cacheCompiles } from "../checks/lib/compile-cache.mjs";
import { keptAnswer } from "../checks/lib/kept.mjs";
import { repoRoot } from "../constants/src/node.mjs";
import { diagnosticsOf, introduced, LINTABLE, oxlintIn, PLUGINS_CONFIG, report as lintReport, ROOT_CONFIG } from "./added.mjs";

// Rules a half-written file trips honestly, which `pnpm lint` still reads in CI's push check.
const DEFERRED = new Set([`eslint(no-unused-vars)`]);

// One fix can create what another rule repairs, so fixing repeats until a pass changes nothing, at most this often.
const FIX_PASSES = 4;

// The checkout holding `file`: the nearest folder above it with a `.git` (a folder, or a linked worktree's file) when that
// is a copy of this repository, else the one holding this script. What `git rev-parse --show-toplevel` answers, read
// without starting git after every edit.
const checkoutOf = (file) => {
    for (let dir = dirname(file); ; dir = dirname(dir)) {
        const top = existsSync(join(dir, `.git`));
        if (top && existsSync(join(dir, ROOT_CONFIG))) {
            return dir;
        }
        if (top || dir === dirname(dir)) {
            return realpathSync(repoRoot(import.meta.url));
        }
    }
};

// The rules judged: the root set plus the plugin tier, whose backlog is why only what the edit adds is reported. A file
// the root config ignores is not judged at all, as `pnpm lint` does not judge it; the plugin tier repeats the root's
// ignores (a test in _tools/scripts/verify/measure-change.test.mjs holds them equal).
const configOf = (checkout) => (existsSync(join(checkout, PLUGINS_CONFIG)) ? PLUGINS_CONFIG : ROOT_CONFIG);
const lint = async (oxlint, checkout, file, judged) =>
    judged === false ? [] : (await lintReport(oxlint, checkout, configOf(checkout), file))?.diagnostics;

// Fixes under `config` until a pass changes nothing, answering whether it judged the file at all (`judged`, false for one
// it ignores, undefined when the last pass did not say) and, once a pass changed nothing, that pass's report as the
// file's diagnostics (undefined when no pass settled or the last said nothing).
const fixUntilSettled = async (oxlint, checkout, file, config) => {
    let previous = readFileSync(file, `utf8`);
    let judged;
    for (let pass = 0; pass < FIX_PASSES; pass++) {
        const report = await lintReport(oxlint, checkout, config, file, [`--fix`]);
        judged = report === undefined ? undefined : report.files > 0;
        const now = readFileSync(file, `utf8`);
        if (now === previous) {
            return { judged, diagnostics: report?.diagnostics };
        }
        previous = now;
    }
    return { judged, diagnostics: undefined };
};

// The file fixed, and its diagnostics under the judged config when the fixing already read them. The passes run the
// plugin tier itself: none of the rules it adds has a fix, so its fixes are the root's, and the pass that changed nothing
// reported the file as it stands, with the flags the report takes. Fixing under the root config and then reporting under
// the plugin tier were two oxlint runs an edit; this is one. A plugin tier that cannot run at all (a JS plugin that no
// longer loads) says nothing, and the root config fixes the file as before.
const fixed = async (oxlint, checkout, file) => {
    const config = configOf(checkout);
    const settled = await fixUntilSettled(oxlint, checkout, file, config);
    return settled.judged === undefined && config !== ROOT_CONFIG
        ? { judged: (await fixUntilSettled(oxlint, checkout, file, ROOT_CONFIG)).judged }
        : settled;
};

const gitIn = (checkout, ...args) => execFileSync(`git`, args, { cwd: checkout, encoding: `buffer`, stdio: [`ignore`, `pipe`, `ignore`] });

// The path HEAD held `rel` under when the index records the file as moved (a `git mv`), so a moved module is judged
// against its own history: compared with nothing, every finding it carried over would read as this edit's.
const renamedFrom = (checkout, rel) => {
    let staged;
    try {
        staged = gitIn(checkout, `diff`, `--cached`, `--name-status`, `--find-renames`, `--diff-filter=R`, `HEAD`).toString(`utf8`);
    } catch {
        // no HEAD or no index to ask is no rename on record, and the file is judged as new
        return undefined;
    }
    for (const line of staged.split(`\n`)) {
        const [status, from, to] = line.split(`\t`);
        if (status?.startsWith(`R`) && to === rel) {
            return from;
        }
    }
    return undefined;
};

// What the HEAD version's diagnostics depend on, besides its bytes: the basename it is linted under (filename-shaped
// overrides), both configs, the anti-slop plugin's source and the installed oxlint and @oxlint/plugins.
// Every edit of a file until the next commit is measured against the same HEAD blob, and linting it is a whole
// plugin-tier oxlint run, so the answer is kept (../checks/lib/kept.mjs) rather than measured again each edit.
const filesUnder = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]));

const baselineInputs = (checkout, config, rel, head) => {
    const plugin = join(checkout, `_tools/oxlint/anti-slop`);
    return [
        config,
        basename(rel),
        head,
        ...[ROOT_CONFIG, PLUGINS_CONFIG].flatMap((name) => [name, existsSync(join(checkout, name)) ? readFileSync(join(checkout, name)) : ``]),
        ...(existsSync(plugin) ? filesUnder(plugin).toSorted() : []).flatMap((path) => [relative(plugin, path), readFileSync(path)]),
        ...[`oxlint`, `@oxlint/plugins`].map((name) => {
            const path = join(checkout, `node_modules`, name);
            return existsSync(path) ? realpathSync(path) : `absent ${name}`;
        }),
    ];
};

// An object of HEAD's, undefined when git has none by that name.
const atHead = (checkout, path) => {
    try {
        return gitIn(checkout, `show`, `HEAD:${path}`);
    } catch {
        // a path HEAD does not hold, or a repository with no commit; the caller tells them apart
        return undefined;
    }
};

const hasHead = (checkout) => {
    try {
        gitIn(checkout, `cat-file`, `-e`, `HEAD`);
        return true;
    } catch {
        // nothing committed yet, or no git to ask
        return false;
    }
};

// The kept answer for `inputs`, else the one `compute` resolves to, kept for the next edit. keptAnswer computes in place
// and never keeps an undefined answer, so it is asked first with nothing to compute, then handed what was.
const keptOr = async (inputs, compute) => {
    const kept = keptAnswer(`lint-edit-head`, inputs, () => undefined);
    if (kept !== undefined) {
        return kept;
    }
    const answer = await compute();
    return keptAnswer(`lint-edit-head`, inputs, () => answer);
};

// Diagnostics of the file as HEAD holds it, under its own path or the one it was moved from: none when HEAD lacks it
// (all of it is this edit's), undefined when git cannot answer. A path HEAD holds was not moved here (a rename's target
// is one HEAD lacks), so only a file new to HEAD costs the index diff that looks for where it came from.
const baselineOf = async (oxlint, checkout, rel) => {
    const own = atHead(checkout, rel);
    const from = own === undefined ? renamedFrom(checkout, rel) : undefined;
    const head = from === undefined ? own : atHead(checkout, from);
    if (head === undefined) {
        return hasHead(checkout) ? [] : undefined;
    }
    const config = configOf(checkout);
    return (await keptOr(baselineInputs(checkout, config, rel, head), () => diagnosticsOf(oxlint, checkout, config, rel, head))) ?? [];
};

// `:line:column` for a byte offset into `text`; oxlint's JSON reports spans as offsets.
const position = (text, offset) => {
    if (typeof offset !== `number`) {
        return ``;
    }
    const upto = text.slice(0, offset);
    return `:${upto.split(`\n`).length}:${upto.length - upto.lastIndexOf(`\n`)}`;
};

const report = (rel, text, fresh) => {
    const lines = fresh.map((d) => {
        const help = d.help ? `\n     ${d.help.replaceAll(`\n`, ` `)}` : ``;
        return `  ${rel}${position(text, d.labels?.[0]?.span?.offset)}  ${d.code ?? `unused-directive`}\n     ${d.message.replaceAll(`\n`, ` `)}${help}`;
    });
    return (
        `oxlint: ${fresh.length} new problem${fresh.length === 1 ? `` : `s`} in ${rel}, introduced by this edit; everything autofixable is already fixed.\n\n` +
        `${lines.join(`\n`)}\n\n` +
        `Each rule's reason is in .oxlintrc.json or .oxlintrc.plugins.json. If one is wrong here, say so rather than adding a disable comment ` +
        `(unicorn/no-abusive-eslint-disable is on).\n`
    );
};

const main = async () => {
    const [arg] = process.argv.slice(2);
    if (arg === undefined || arg === `` || !LINTABLE.has(extname(arg))) {
        return 0;
    }
    const file = realpathSync(arg);
    const checkout = checkoutOf(file);
    const rel = relative(checkout, file);
    const oxlint = oxlintIn(checkout);
    if (rel.startsWith(`..`) || oxlint === undefined) {
        return 0;
    }

    const settled = await fixed(oxlint, checkout, file);
    const current = (settled.diagnostics ?? (await lint(oxlint, checkout, file, settled.judged)) ?? []).filter((d) => !DEFERRED.has(d.code));
    if (current.length === 0) {
        return 0;
    }
    const baseline = await baselineOf(oxlint, checkout, rel);
    if (baseline === undefined) {
        return 0;
    }
    const fresh = introduced(current, baseline);
    if (fresh.length === 0) {
        return 0;
    }
    process.stderr.write(report(rel, readFileSync(file, `utf8`), fresh));
    return 2;
};

// oxlint's own JS and the plugins' are loaded again for every edit: kept compiled across them.
cacheCompiles();
try {
    process.exit(await main());
} catch {
    process.exit(0);
}
