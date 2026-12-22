// No file, function or complexity score grows past what the base commit held. A file new to the tree may run to 600
// lines; one already longer may not grow. A function over 100 lines, or over the cyclomatic or cognitive cap
// `.oxlintrc.plugins.json` sets, may not get worse. Complexity is oxlint-plugin-complexity's score under that config's
// own options, so the number here is the one the linter prints; names and spans are nav's parser's
// (_tools/nav/lib/parse.mjs). A rename, a reorder, a move, a `git mv` or a split carries its allowance with it
// (lib/shape.mjs's `judge`). Without node_modules (CI preflight, the nightly tidy job) only file length is measured, and
// the pass line says so.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "../constants/src/node.mjs";
import { listFiles, vueScript } from "../nav/lib/files.mjs";
import { OXLINT_TIMEOUT_MS, oxlintCommand, oxlintIn, PLUGINS_CONFIG, threadsFor } from "../oxlint/added.mjs";
import { CAPS, complexityOf, findingOf, functionAt, ignoredBy, judge, lineCount, measuredSource, parseJsonc, qualified } from "./lib/shape.mjs";

const RULE = `complexity/complexity`;
const HERE = repoRoot(import.meta.url);

const config = parseJsonc(readFileSync(join(HERE, PLUGINS_CONFIG), `utf8`));
const ignored = ignoredBy(config.ignorePatterns ?? []);
const isMeasured = (path) => listFiles(HERE, undefined, "", [path]).source.length === 1 && measuredSource(path, ignored);

// The config the complexity meter runs under: the plugins config's own rule options, plugin and overrides, with every
// other rule left out (a third of the time an edit waits), written outside the tree with the plugin named by path.
const complexityConfig = () => {
    const specifier = (config.jsPlugins ?? []).map((entry) => entry.specifier ?? entry).find((each) => each.includes(`complexity`));
    const options = config.rules?.[RULE];
    if (specifier === undefined || options === undefined || options === `off`) {
        return undefined;
    }
    const plugin = specifier.startsWith(`.`) ? join(HERE, specifier) : join(HERE, `node_modules`, specifier);
    const overrides = (config.overrides ?? []).filter((each) => each.rules?.[RULE] !== undefined).map((each) => ({ files: each.files, rules: { [RULE]: each.rules[RULE] } }));
    return existsSync(plugin) ? { plugins: [], categories: { correctness: `off` }, jsPlugins: [plugin], rules: { [RULE]: options }, overrides } : undefined;
};

const oxlint = oxlintIn(HERE);
const meter = oxlint === undefined ? undefined : complexityConfig();
// nav's parser needs typescript, which only an install has; it loads once oxlint is already running.
let typescript;
try {
    typescript = import.meta.resolve(`typescript`);
} catch {
    // allow(silent-catch): no typescript is no install, which measures file length alone and says so
    typescript = undefined;
}
let parse;
const loadParser = async () => {
    parse ??= typescript === undefined ? undefined : await import(`../nav/lib/parse.mjs`);
};
const metrics = new Set([`file`, ...(typescript === undefined ? [] : [`lines`]), ...(meter === undefined ? [] : [`cyclomatic`, `cognitive`])]);

// oxlint's complexity findings for `paths` under `dir`, written to a file rather than a pipe so it runs while this
// process parses.
const startMeter = (dir, paths) => {
    if (meter === undefined || paths.length === 0) {
        return Promise.resolve({ scores: [], broken: [] });
    }
    const scratch = mkdtempSync(join(tmpdir(), `code-shape-`));
    writeFileSync(join(scratch, `oxlintrc.json`), JSON.stringify(meter));
    const out = openSync(join(scratch, `out.json`), `w`);
    return new Promise((resolve) => {
        const [command, args] = oxlintCommand(oxlint, [...threadsFor(paths.length), `-c`, join(scratch, `oxlintrc.json`), `-f`, `json`, `--no-error-on-unmatched-pattern`, ...paths]);
        const child = spawn(command, args, {
            cwd: dir,
            stdio: [`ignore`, out, `ignore`],
            timeout: OXLINT_TIMEOUT_MS,
        });
        child.on(`error`, (error) => resolve({ error }));
        child.on(`close`, () => resolve({}));
    }).then(({ error }) => {
        closeSync(out);
        const output = readFileSync(join(scratch, `out.json`), `utf8`);
        rmSync(scratch, { recursive: true, force: true });
        try {
            const { diagnostics } = JSON.parse(output);
            // A finding with no rule is a file oxlint could not parse, whose functions this run cannot honestly score.
            return { scores: diagnostics.filter((d) => d.code?.startsWith(`complexity(`)), broken: diagnostics.filter((d) => d.code === undefined).map((d) => d.filename) };
        } catch (cause) {
            throw new Error(`code-shape: oxlint did not answer in JSON (${error?.message ?? output.slice(0, 200)}), so no complexity was measured`, { cause });
        }
    });
};

const ANONYMOUS = new Set([`<arrow>`, `<anonymous>`, ``]);

/**
 * Every measurement over its cap in `paths` of `tree` (lib/tree.mjs), whose files stand under `dir`, and `broken`: the
 * files oxlint could not parse, measured for length alone.
 */
const measure = async (tree, dir, paths) => {
    const pending = startMeter(dir, paths);
    const functions = new Map();
    const functionsIn = (path) => {
        if (!functions.has(path)) {
            const text = tree.read(path);
            const offset = path.endsWith(`.vue`) ? vueScript(text).lineOffset : 0;
            const found = parse.functionsOf(parse.parseFile(path, text)).map((fn) => ({ ...fn, startLine: fn.startLine + offset, endLine: fn.endLine + offset }));
            functions.set(path, qualified(found));
        }
        return functions.get(path);
    };
    // The complexity finding `d` as a measurement, named by nav's parser where it parsed the file.
    const scored = (d) => {
        const { metric, score, name } = complexityOf(d.message) ?? {};
        const span = d.labels?.[0]?.span;
        if (metric === undefined || span === undefined) {
            return undefined;
        }
        const bytes = Buffer.from(tree.read(d.filename));
        const endLine = span.line + (bytes.subarray(span.offset, span.offset + span.length).toString(`utf8`).match(/\n/gu)?.length ?? 0);
        const fn = parse === undefined ? undefined : functionAt(functionsIn(d.filename), span.line, endLine);
        return { path: d.filename, symbol: fn?.name ?? (ANONYMOUS.has(name) ? `<anonymous>` : name), metric, value: score, line: span.line };
    };
    // The parser is loaded only for a file that could hold a function over the cap, or a complexity score to name: a
    // file of at most CAPS.lines lines needs neither, and typescript is most of this check's cost.
    const items = [];
    for (const path of paths) {
        const lines = lineCount(tree.read(path));
        if (lines > CAPS.file) {
            items.push({ path, metric: `file`, value: lines, line: 1 });
        }
        if (typescript !== undefined && lines > CAPS.lines) {
            await loadParser();
            for (const fn of functionsIn(path).filter((each) => each.lines > CAPS.lines)) {
                items.push({ path, symbol: fn.name, metric: `lines`, value: fn.lines, line: fn.startLine });
            }
        }
    }
    const { scores, broken: unread } = await pending;
    if (scores.length > 0) {
        await loadParser();
    }
    const broken = new Set(unread);
    return { items: [...items, ...scores.map(scored).filter((item) => item !== undefined)].filter((item) => item.metric === `file` || !broken.has(item.path)), broken };
};

// The same of `paths` as the base commit held them, each under the name it has now, from copies outside the tree.
const heldAt = async ({ tree, now }, paths) => {
    tree.load(paths);
    const wanted = paths.filter((path) => isMeasured(path) && tree.read(path) !== undefined);
    const dir = mkdtempSync(join(tmpdir(), `code-shape-base-`));
    try {
        for (const path of wanted) {
            mkdirSync(dirname(join(dir, path)), { recursive: true });
            writeFileSync(join(dir, path), tree.read(path));
        }
        return (await measure(tree, dir, wanted)).items.map((item) => ({ ...item, path: now(item.path) }));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
};

// What of `items`, measured in `tree`, the base commit does not account for, given what the files judged held there (`own`,
// `held`). Only when that leaves something over are the other files the change touched measured, which a function or a
// length may have moved out of.
const grownSince = async ({ items, broken, own, held, paths, tree, before }) => {
    const changed = items.filter(({ path }) => before.was(path) !== path || before.tree.read(path) !== tree.read(path));
    const measured = new Set(paths);
    const measuredPath = (path, metric) => tree.read(path) === undefined || (measured.has(path) && (metric === `file` || !broken.has(path)));
    const linesOf = (path) => (isMeasured(path) && tree.read(path) !== undefined ? lineCount(tree.read(path)) : undefined);
    const against = (base) => {
        const allowances = judge({ items: base, baseline: new Map(), measuredPath, metrics, linesOf }).keyed;
        const baseline = new Map([...allowances].map(([key, { value }]) => [key, value]));
        const { keyed, lent } = judge({ items: changed, baseline, measuredPath, metrics, linesOf });
        return [...keyed]
            .map(([key, item]) => ({ item, allowed: (baseline.get(key) ?? 0) + (lent.get(key)?.count ?? 0) }))
            .filter(({ item, allowed }) => item.value > allowed);
    };
    const grown = against(held);
    return grown.length === 0 ? grown : against([...held, ...(await heldAt(before, before.tree.touched.filter((path) => !own.includes(path))))]);
};

const inOrder = (findings) => findings.toSorted((a, b) => a.path.localeCompare(b.path) || a.line - b.line);

export const rules = [
    {
        id: "code-shape",
        subjects: isMeasured,
        allow: false,
        standing: true,
        judge: async ({ paths, tree, before }) => {
            // Measured at the base beside the tree as it stands: one oxlint waiting for the other doubled this rule's time.
            const wanted = new Set(paths);
            const own = before?.tree.touched.filter((path) => wanted.has(before.now(path))) ?? [];
            const [{ items, broken }, held] = await Promise.all([measure(tree, tree.root, paths), own.length === 0 ? [] : heldAt(before, own)]);
            const grown = before === undefined ? [] : await grownSince({ items, broken, own, held, paths, tree, before });
            return { findings: inOrder(items.map((item) => findingOf(item, 0))), added: inOrder(grown.map(({ item, allowed }) => findingOf(item, allowed))) };
        },
        partial: () => (metrics.size === 4 ? undefined : `file length only: ${typescript === undefined ? `node_modules is absent` : `oxlint or its complexity plugin is absent`}`),
        heading:
            "code that grew past its shape cap, or past what the base commit held: shrink or split what grew. A rename, a move, a git mv or a split carries its allowance",
    },
];
