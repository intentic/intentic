// ONE RUNNER FOR EVERY RULE THAT JUDGES A FILE, and one meaning of "new". A `scoped` entry of manifest.mjs names a module
// whose `rules` hold the rule under that id; this walks the files once for all of them, and says which findings a change
// added by asking each rule about the same file at the base commit. No list of standing findings is kept anywhere: the
// base commit is the list, so a file made better cannot be made worse again.
//
// A rule is an object:
//   id        the manifest's; `allow(<id>): <reason>` on a site excuses it, unless `allow` is false or another name
//   subjects  whether it reads the file at a repo-relative path
//   heading   what its findings are and what to do instead, printed once over them
//   comments  what `code` blanks as prose (COMMENTS below), nothing when left out
//   patterns  `{ reach, within?, why }`: a regex over the code, the files it is asked of, the sentence per match
//   find      `(text, path, { code, tree })` to findings, `{ index | line, why, quote?, heading? }`; pure, and a second
//             file it needs is read through `tree` (lib/tree.mjs). `quote` is the site's own words, printed after `why`
//             and left out of what makes a finding new
//   optional  `sort` (by line), `tagged` (in a file of this pattern, a comment above the tag that holds a site excuses it
//             too), `idle` (an `allow` comment that excuses nothing is a finding), `crossFile` (`find` reads `tree`, so an
//             unchanged file can gain a finding), `standing` (main holds findings of it: without a base to tell old from
//             new a run does not ask it), `brings` (`(path, tree)` to the files a change to `path` asks about
//             besides itself), `whole` (`(tree, codeOf)` to findings only the whole tree shows, `path` with each),
//             `partial` (why it read less than it should here, before an install, said on its pass line) and `judge`
//             (measures its files itself, code-shape.mjs)
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allowingLine, pragmaReason } from "./allow.mjs";
import { addedSites } from "./added.mjs";
import { blank, excusingLine } from "./templates.mjs";
import { treeAt, workingTree } from "./tree.mjs";

const blanked = (match) => match.replace(/[^\n]/g, ` `);

// What a rule reads past as prose, blanked so every offset keeps its line. `lines` instead skips a whole line that
// opens as a comment, and `none` reads everything.
const COMMENTS = {
    none: (text) => text,
    lines: (text) => text,
    // `//` and `/* */`, a `//` after a URL's colon or an escape left alone.
    code: (text) =>
        text.replace(/\/\*[\s\S]*?\*\/|(^|[^:\\])\/\/[^\n]*/g, (match, lead = ``) => lead + match.slice(lead.length).replace(/[^\n]/g, ` `)),
    // `/* */` and the lines a `//` opens. A trailing `//` after code is left: telling it from a URL in a string would
    // need a tokenizer.
    leading: (text) => text.replace(/\/\*[\s\S]*?\*\//g, blanked).replace(/^[ \t]*\/\/[^\n]*/gm, (line) => ` `.repeat(line.length)),
    // `<!-- -->` and `//`, but not `/* */`.
    markup: (text) =>
        text.replace(/<!--[\s\S]*?-->/gu, blanked).replace(/(^|[^:\\])\/\/[^\n]*/gu, (match, lead) => lead + ` `.repeat(match.length - lead.length)),
    // A template's markup alone: `<script>`, `<style>` and `<!-- -->` blanked.
    template: blank,
};

// A line that opens as a comment, for the `lines` rules.
const PROSE = /^\s*(?:\/\/|\*|\/\*|<!--)/;

const lineOf = (text, index) => text.slice(0, index).split(`\n`).length;

// Every rule that reads a file is handed it before the next file is read, so what the rules make of its text is made once.
const perText = (compute) => {
    let held;
    let made;
    return (text) => {
        if (text !== held) {
            held = text;
            made = compute(text);
        }
        return made;
    };
};
const linesOf = perText((text) => text.split(`\n`));
const blankedBy = Object.fromEntries(Object.entries(COMMENTS).map(([mode, comments]) => [mode, perText(comments)]));

const matchesOf = (reach, text) => (reach.global ? [...text.matchAll(reach)] : [reach.exec(text)].filter((match) => match !== null));

// One pattern's sites: per line past the lines that open as prose for a `lines` rule, else over the blanked code.
const sitesOf = (rule, { reach, why }, text, code) =>
    rule.comments === `lines`
        ? linesOf(text).flatMap((line, index) => (PROSE.test(line) ? [] : matchesOf(reach, line)).map((match) => ({ line: index + 1, why: why(match) })))
        : matchesOf(reach, code).map((match) => ({ index: match.index, why: why(match) }));

// Every site the rule's patterns and `find` read in one file, before any comment excuses one.
const candidatesOf = (rule, path, text, tree) => {
    const patterns = (rule.patterns ?? []).filter((pattern) => pattern.within === undefined || pattern.within(path, text));
    if (patterns.length === 0 && rule.find === undefined) {
        return [];
    }
    const code = blankedBy[rule.comments ?? `none`](text);
    return [...patterns.flatMap((pattern) => sitesOf(rule, pattern, text, code)), ...(rule.find?.(text, path, { code, tree }) ?? [])].map(({ index, ...site }) => ({
        ...site,
        index,
        line: site.line ?? (index === undefined ? undefined : lineOf(text, index)),
    }));
};

/**
 * Every site `rule` finds in one file, as `{ line, why }` less the ones an `allow(<rule.allow>)` comment excuses, and
 * `idle`: the lines of those comments that excuse nothing. A pattern without the `g` flag finds its first site only.
 */
export const findSites = (rule, path, text, tree) => {
    const name = rule.allow ?? rule.id;
    const found = candidatesOf(rule, path, text, tree);
    const used = new Set();
    // A finding of the file as a whole has no line, and no comment to excuse it.
    const excused = ({ line, index }) => {
        if (line === undefined) {
            return false;
        }
        const by = rule.tagged?.test(path) === true && index !== undefined ? excusingLine(text, blank(text), index, name) : allowingLine(linesOf(text), line, name);
        used.add(by);
        return by !== undefined;
    };
    const spoken = rule.allow !== false && text.includes(`allow(${name})`);
    const sites = (spoken ? found.filter((site) => !excused(site)) : found).map(({ index: _, ...site }) => site);
    const pragmas = spoken && rule.idle === true ? linesOf(text).flatMap((line, index) => (pragmaReason(line, name) === undefined ? [] : [index + 1])) : [];
    return { sites: rule.sort === true ? sites.toSorted((a, b) => a.line - b.line) : sites, idle: pragmas.filter((line) => !used.has(line)) };
};

// Everything wrong with one file by one rule: its sites, then its comments that excuse nothing, each with the source it
// stands on.
const findingsIn = (rule, path, text, tree) => {
    const { sites, idle } = findSites(rule, path, text, tree);
    if (sites.length === 0 && idle.length === 0) {
        return [];
    }
    const lines = linesOf(text);
    const name = rule.allow ?? rule.id;
    return [
        ...sites,
        ...idle.map((line) => ({ line, heading: `an allow(${name}) comment that excuses nothing`, why: `allow(${name}) excuses nothing here: drop it, or move it onto the site it means` })),
    ].map((site) => ({ path, source: (lines[site.line - 1] ?? ``).trim(), ...site }));
};

/**
 * The base a run judges `now` against: its `tree`, where a file of the checkout stood in it (`was`, undefined for a new
 * one), and where one of its files stands now (`now`).
 */
const baseline = (root, rev, now) => {
    const tree = treeAt(root, rev, now);
    const moved = new Map([...tree.renames].map(([path, was]) => [was, path]));
    const touched = new Set(tree.touched);
    const held = new Set(tree.paths());
    return {
        tree,
        // Every other file reads as it did at the base, so a rule that judges one file at a time can add nothing to it.
        changed: (path) => !held.has(path) || touched.has(path) || tree.renames.has(path),
        was: (path) => (tree.read(path) === undefined ? tree.renames.get(path) : path),
        now: (path) => moved.get(path) ?? path,
    };
};

// The findings of one file the base does not account for, renames followed. A file its rule did not read at the base
// held no finding of it there.
const addedIn = (rule, path, text, findings, before) => {
    const was = before.was(path);
    if (was === undefined || !rule.subjects(was)) {
        return findings;
    }
    const held = before.tree.read(was);
    return held === text && was === path && rule.crossFile !== true ? [] : addedSites(findings, findingsIn(rule, was, held, before.tree));
};

const wholeOf = (rule, tree) => rule.whole?.(tree, COMMENTS[rule.comments ?? `none`]) ?? [];

// Main's own findings of a `standing` rule are not this run's to fail, so only a base gives such a rule a question.
const unasked = (rule, before, every) => rule.standing === true && before === undefined && !every;

// The same for the findings only the whole tree shows, file by file.
const addedWhole = (rule, findings, before) => {
    if (findings.length === 0) {
        return [];
    }
    const [now, held] = [findings, wholeOf(rule, before.tree)].map((each) => Map.groupBy(each, ({ path }) => path));
    return [...now].flatMap(([path, each]) => addedSites(each, held.get(before.was(path)) ?? []));
};

const lineFor = ({ path, line, why = ``, quote }) => {
    const said = [why, ...(quote === undefined ? [] : [`(\`${quote}\`)`])].filter((part) => part !== ``).join(` `);
    return `${path}${line === undefined ? `` : `:${line}`}${said === `` ? `` : `  ${said}`}`;
};

// `[heading, lines]` pairs in the order the headings were first met, the rule's own first.
const sectionsOf = (rule, findings) => {
    const sections = new Map([[rule.heading, []]]);
    for (const finding of findings) {
        const heading = finding.heading ?? rule.heading;
        sections.set(heading, [...(sections.get(heading) ?? []), `  - ${lineFor(finding)}`]);
    }
    return [...sections].filter(([, lines]) => lines.length > 0);
};

const counted = (count, noun) => `${count} ${noun}${count === 1 ? `` : `s`}`;

// What a run says of one rule. Against a base a finding it added fails; without one every finding does, except for a rule
// whose findings main already holds, which is counted so the debt stays in view.
const verdictOf = ({ check, rule, fault, wants, findings, added, before, every, ms }) => {
    const verdict = { id: check.id, file: check.file, gate: check.gate, ms: Math.round(ms) };
    if (fault !== undefined) {
        return { ...verdict, ok: false, measured: false, stdout: ``, stderr: `${fault.stack ?? fault}\n` };
    }
    const charged = before === undefined ? findings : added;
    const kept = findings.length - charged.length;
    const partial = rule.partial?.();
    const read = unasked(rule, before, every)
        ? `${check.id}: main holds findings of this rule, so it is judged only against --base (--standing lists them all)`
        : `${check.id}: ${counted(wants.size, `file`)}${partial === undefined ? ` read` : ` (${partial})`}`;
    const held = kept === 0 ? `` : `, ${kept} held by the base`;
    return {
        ...verdict,
        ok: charged.length === 0,
        measured: true,
        stdout: charged.length === 0 ? `${read}${unasked(rule, before, every) ? `` : kept === 0 ? `, nothing found` : held}\n` : ``,
        stderr: sectionsOf(rule, charged)
            .map(([heading, lines]) => `${heading}:\n${lines.join(`\n`)}\n`)
            .join(``),
        ...(before === undefined ? {} : { added: charged.map((finding) => `  - ${lineFor(finding)}`) }),
    };
};

// The rule a manifest entry names, out of its module's `rules`.
const ruleOf = async (check) => {
    const { rules } = await import(pathToFileURL(join(import.meta.dirname, `..`, check.file)).href);
    const rule = rules?.find(({ id }) => id === check.id);
    if (rule === undefined) {
        throw new Error(`${check.file} exports no rule named ${check.id} in \`rules\``);
    }
    return rule;
};

// One step of one rule's run, timed: what it threw is its own fault, which ends that rule and no other.
const step = async (run, work) => {
    if (run.fault !== undefined) {
        return;
    }
    const started = performance.now();
    try {
        await work(run);
    } catch (error) {
        run.fault = error;
    } finally {
        run.ms += performance.now() - started;
    }
};

// Reads `paths` once, each file handed to every rule that wants it.
const readAll = async (runs, paths, tree) => {
    for (const path of paths) {
        const readers = runs.filter((run) => run.wants.has(path));
        const text = readers.length === 0 ? undefined : tree.read(path);
        for (const run of text === undefined ? [] : readers) {
            await step(run, () => {
                const findings = findingsIn(run.rule, path, text, tree);
                if (findings.length > 0) {
                    run.found.push({ path, text, findings });
                }
            });
        }
    }
};

/**
 * What the rules of `checks` (manifest entries) say, one verdict each in their order, as run.mjs prints them. `paths`
 * narrows the run to those files, `base` (a commit) charges only what the checkout added to it, and `every` lists the
 * findings of a rule that otherwise only counts them. A rule that throws could not measure, and stops no other.
 */
export const judgeFiles = async ({ checks, root, paths, base, every = false }) => {
    const tree = workingTree(root);
    const before = base === undefined ? undefined : baseline(root, base, tree);
    const listed = paths === undefined ? tree.paths() : paths.filter((path) => tree.read(path) !== undefined);
    const runs = checks.map((check) => ({ check, wants: new Set(), found: [], findings: [], added: [], ms: 0 }));
    // One after another, so a rule's time is its own.
    const each = async (some, work) => {
        for (const run of some) {
            await step(run, work);
        }
    };
    await each(runs, async (run) => {
        run.rule = await ruleOf(run.check);
        const brought = paths === undefined ? [] : listed.flatMap((path) => run.rule.brings?.(path, tree) ?? []);
        // Under a base, a rule whose findings stay in their own file has only the changed files to read.
        const narrowed = before !== undefined && !every && run.rule.crossFile !== true && run.rule.whole === undefined;
        const asked = unasked(run.rule, before, every) ? [] : [...listed, ...brought].filter((path) => !narrowed || before.changed(path));
        run.wants = new Set(asked.filter(run.rule.subjects));
    });
    // A rule that measures its files itself starts first: what it waits on runs while the rest are read here.
    const [own, readers] = [true, false].map((itself) => runs.filter((run) => (run.rule?.judge !== undefined) === itself));
    const measured = Promise.all(own.filter((run) => !unasked(run.rule, before, every)).map((run) => step(run, async () => Object.assign(run, await run.rule.judge({ paths: [...run.wants], tree, before })))));
    await readAll(readers, new Set(readers.flatMap((run) => [...run.wants])), tree);
    before?.tree.load([...new Set(readers.flatMap((run) => run.found.map(({ path }) => path)))]);
    await each(readers, (run) => {
        const whole = paths === undefined ? wholeOf(run.rule, tree) : [];
        run.findings = [...run.found.flatMap(({ findings }) => findings), ...whole];
        run.added = before === undefined ? [] : [...run.found.flatMap(({ path, text, findings }) => addedIn(run.rule, path, text, findings, before)), ...addedWhole(run.rule, whole, before)];
    });
    await measured;
    return runs.map((run) => verdictOf({ ...run, before, every }));
};
