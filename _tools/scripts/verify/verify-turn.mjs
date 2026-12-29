#!/usr/bin/env node
// Reports added findings once at an isolated turn's end, without blocking land/commit/push.
// Usage: node _tools/scripts/verify/verify-turn.mjs [--base <sha>] [--all]. Base: flag, INTENTIC_TURN_BASE, then main divergence.
// Asks only the checks the change can move (checksFor), and says what they found by ANSWER_MS; --all asks every check about
// the whole tree, however long it takes.
// Compare committed, uncommitted and untracked files with that base (turn-findings.mjs); existing failures are not charged.
// Exit 1 with added findings on stdout; exit 0 when clean or unable to judge (reason on stderr).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../../constants/src/node.mjs";
import { changesSince, git } from "../lib/git.mjs";
import { indexWithNewFiles } from "../../checks/lib/new-files-index.mjs";
import { movedSince } from "../../checks/lib/tree.mjs";
import { checkVerdictsAsync, likelyAskedAt } from "./check-snapshot.mjs";
import { heldAt, sortJudged } from "./measure-change.mjs";
import { judgeAgainstBase } from "./turn-findings.mjs";

// Where a change is read as leaving the main line, asked in this order: the local default branch, then the remote's
// own idea of it, so a clone that never checked `main` out still has an answer.
const MAIN_LINES = ["main", "origin/HEAD", "origin/main"];

// Findings printed per check before the rest are counted: enough to act on, while a check that broke wholesale cannot
// fill the turn's context.
export const LINES_PER_CHECK = 15;

/* A TURN'S END HAS THREE MINUTES (the sandbox's TURN_CHECK_CEILING_MS), AND AN ANSWER PAST THEM IS NONE (2026-12-23). On a
   machine full of agents 18 of 282 runs in three days were stopped there, waiting for the slots every checkout shares, and
   what they had found went with them, the rules over the changed files included, which answer in seconds. Those agents
   were told the check could not run, and several spent minutes more asking it again. So the run keeps its own time: at
   ANSWER_MS less BASE_MS the whole-tree checks still running are stopped and named, and the base has what is left. */
const ANSWER_MS = 150_000;
const BASE_MS = 35_000;

const MANIFEST = "_tools/checks/manifest.mjs";

/* A TURN'S END ASKS ONLY THE CHECKS ITS CHANGE CAN MOVE (2026-12-15). Every check over the whole tree cost each Stop ~30 s
   and several GB, about 25,800 s of waiting in two weeks, whatever the turn touched. A rule over one file (a `scoped`
   entry of manifest.mjs) is asked about the changed files alone, and says itself what they hold that they did not at the
   base; a whole-tree check is asked when the change touched a path its `reads` matches, and always when it declares
   none, and what it finds is compared with what it said at the base. A check whose inputs did not move cannot have found
   anything the change added. A change to the checks themselves, or to what decides which files the tree holds, asks every
   whole-tree check. */
const EVERY_CHECK = /^_tools\/checks\/|(?:^|\/)\.git(?:ignore|attributes)$/u;
// Past this many changed files the whole tree is read rather than naming each on a command line.
export const SCOPED_FILES_MAX = 500;

/**
 * Which checks a change can move, given the manifest's entries, the paths it changed (changesSince; undefined when git
 * could not say) and whether a path is a file that is there now: `rules`, the ids of the rules over one file, and
 * `paths`, the changed files they are asked about (undefined for the whole tree); `whole`, the ids of the whole-tree
 * checks to ask; `skipped`, the ids of those whose inputs it did not touch. Pure, so the choice is pinned without a tree.
 */
export const checksFor = (checks, changed, isFile) => {
    const paths = changed?.filter(isFile);
    const every = changed === undefined || changed.some((path) => EVERY_CHECK.test(path));
    const [rules, whole] = [true, false].map((scoped) => checks.filter((check) => (check.scoped === true) === scoped));
    // A deleted path counts here: removing a file moves what a graph-wide check (dead code, a lockfile) reads.
    const asked = new Set(whole.filter((check) => every || check.reads === undefined || changed.some((path) => check.reads.test(path))).map(({ id }) => id));
    return {
        rules: rules.map(({ id }) => id),
        paths: paths === undefined || paths.length > SCOPED_FILES_MAX ? undefined : paths,
        whole: [...asked],
        skipped: whole.filter(({ id }) => !asked.has(id)).map(({ id }) => id),
    };
};

const nonEmpty = (value) => (value === undefined || value.trim() === "" ? undefined : value.trim());

/** The commit the change is judged against: `--base` as a commit this clone holds, else where HEAD left the first main
 *  line that answers; undefined when neither can be named. */
export const baseOf = (root, baseArg) => {
    if (baseArg !== undefined) {
        const named = git(root, "rev-parse", "-q", "--verify", `${baseArg}^{commit}`)?.trim() ?? "";
        return named === "" ? undefined : named;
    }
    for (const line of MAIN_LINES) {
        const base = git(root, "merge-base", "HEAD", line)?.trim() ?? "";
        if (base !== "") {
            return base;
        }
    }
    return undefined;
};

/**
 * The check ids the manifest at `base` lists; undefined when it cannot be read. A check the change itself added has no
 * "before", so everything it finds is the change's, and naming it to the base's runner would only make that runner
 * refuse the whole question. Read by importing the file's own text: the manifest is one plain export with no imports.
 */
export const checksAt = async (root, base) => {
    const source = git(root, "show", `${base}:${MANIFEST}`);
    if (source === undefined) {
        return undefined;
    }
    try {
        const { CHECKS } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
        return new Set(CHECKS.map(({ id }) => id));
    } catch {
        // a manifest that no longer loads on its own is asked about whole, as before this read
        return undefined;
    }
};

// The manifest's entries in the checkout itself, the ones its runner asks; undefined when it does not load, which asks
// every check about the whole tree.
const checksHere = async (root) => {
    try {
        return (await import(pathToFileURL(join(root, MANIFEST)).href)).CHECKS;
    } catch {
        // a manifest that does not load leaves the choice to the runner, which says why it failed
        return undefined;
    }
};

// A finding as its check printed it, without the indent and bullet a check's own report leads each one with.
const bare = (line) => line.trim().replace(/^-\s+/, "");

const idsOf = (group) => group.map(({ verdict }) => verdict.id).join(", ");

/**
 * What a run says, given the commit it judged against, every verdict, and what the change is charged with (`judged`,
 * measure-change.mjs's sortJudged; undefined when the base could not be asked): `out` for stdout, `notes` for stderr,
 * and the exit code. Pure, so the wording is pinned without a tree.
 */
export const turnReport = ({ base, verdicts, judged }) => {
    const at = base.slice(0, 9);
    const notes = [];
    const late = verdicts.filter((verdict) => verdict.late === true);
    if (late.length > 0) {
        const ids = late.map(({ id }) => id).join(",");
        notes.push(`${late.length} whole-tree check(s) had not finished when a turn's end needs its answer, so nothing there is judged: node _tools/checks/run.mjs --only ${ids}`);
    }
    const unmeasured = verdicts.filter((verdict) => !verdict.measured && verdict.late !== true);
    if (unmeasured.length > 0) {
        notes.push(`${unmeasured.map(({ id }) => id).join(", ")}: could not measure, so nothing there is judged — the check needs a look, not the change`);
    }
    if (judged === undefined) {
        const failing = verdicts.filter((verdict) => verdict.measured && !verdict.ok);
        notes.push(`${at} could not be checked out to compare against, so nothing is charged to this change (failing: ${failing.map(({ id }) => id).join(", ")})`);
        return { out: [], notes, code: 0 };
    }
    if (judged.theirs.length > 0) {
        notes.push(`${idsOf(judged.theirs)}: already failing at ${at}, and no worse for this change`);
    }
    if (judged.excused.length > 0) {
        notes.push(`${judged.excused.map(({ verdict, reasons }) => `${verdict.id} (${reasons.join("; ")})`).join(", ")}: declared by an Allow: trailer`);
    }
    if (judged.unsure.length > 0) {
        notes.push(`${idsOf(judged.unsure)}: ${at} could not run these, so nothing they found is charged to this change`);
    }
    if (judged.mine.length === 0) {
        notes.push(`nothing added against ${at}`);
        return { out: [], notes, code: 0 };
    }
    const out = judged.mine.flatMap(({ verdict, added }) => [
        ...added.slice(0, LINES_PER_CHECK).map((line) => `✗ ${verdict.id}: ${bare(line)}`),
        ...(added.length > LINES_PER_CHECK ? [`✗ ${verdict.id}: … and ${added.length - LINES_PER_CHECK} more`] : []),
    ]);
    const total = judged.mine.reduce((sum, { added }) => sum + added.length, 0);
    const ids = judged.mine.map(({ verdict }) => verdict.id);
    // A whole-tree check names main's own findings too, which are no more this change's for being printed beside its own.
    out.push(
        `verify-turn: ${total} finding(s) this change added against ${at}. Each check's whole report, a whole-tree check's with main's own findings: node _tools/checks/run.mjs --only ${ids.join(",")} --base ${at}`,
    );
    // The one exception a model can declare without editing the code: the land copies the trailer from the conversation's
    // last word onto the commit, where sortJudged reads it.
    if (judged.mine.some(({ verdict }) => verdict.gate === "tidy")) {
        out.push("A tidy finding that is right where it stands is declared, with its reason, by an `Allow: <check> — <reason>` line ending your final message.");
    }
    return { out, notes, code: 1 };
};

const defaultIo = { out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text) };

// Why no base could be named.
const noBase = (baseArg) =>
    baseArg === undefined
        ? `HEAD shares no commit with ${MAIN_LINES.join(", ")}, so there is nothing to judge the change against`
        : `--base ${baseArg === "" ? "was given no commit" : `${baseArg} is not a commit this clone holds`}, so nothing is judged`;

// Why the tree is not worth judging against `base`, given what changed since it, or undefined when it is.
const unjudged = (root, base, changed) => {
    // A checkout cut to a fence holds part of the tree, and a whole-tree check reads what it left out as missing.
    if (git(root, "config", "--get", "core.sparseCheckout")?.trim() === "true") {
        return "this checkout is sparse, and whole-tree checks would read what it left out as missing, so nothing is judged";
    }
    // One diff instead of every check, for the run that has nothing to judge; a diff git cannot answer judges anyway.
    return changed !== undefined && changed.length === 0 ? `nothing changed since ${base.slice(0, 9)}` : undefined;
};

// What `plan` (checksFor) asks: the rules about the changed files (editLane) and the whole-tree checks it names
// (checkPool) concurrently; every check about the whole tree when there is no plan. Undefined when a run did not answer,
// except that a whole-tree run that did not comes back as its checks unfinished: what the rules found is an answer of its own.
const askChecks = async (root, base, plan, env, until) => {
    if (plan === undefined) {
        return await checkVerdictsAsync(root, undefined, { env, base });
    }
    const [rules, whole] = await Promise.all([
        plan.paths?.length === 0
            ? Promise.resolve([])
            : checkVerdictsAsync(root, plan.rules, { env, base, paths: plan.paths, until: plan.paths === undefined ? until - BASE_MS : undefined }),
        plan.whole.length === 0 ? Promise.resolve([]) : checkVerdictsAsync(root, plan.whole, { env, until: until - BASE_MS }),
    ]);
    return rules === undefined ? undefined : [...rules, ...(whole ?? plan.whole.map((id) => ({ id, ok: false, measured: false, late: true, stdout: "", stderr: "" })))];
};

// The checks `plan` names, once on the tree as it stands, new files included (indexWithNewFiles), with the files the
// change moved; undefined when the checks did not answer.
const verdictsNow = async (root, base, plan, until) => {
    const scratch = mkdtempSync(join(tmpdir(), "verify-turn-"));
    try {
        const index = indexWithNewFiles(root, scratch);
        const env = index === undefined ? process.env : { ...process.env, GIT_INDEX_FILE: index };
        const verdicts = await askChecks(root, base, plan, env, until);
        return verdicts === undefined ? undefined : { verdicts, renames: movedSince(root, base, env).renames };
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
};

/* THE BASE IS ASKED WHILE THE TREE IS (2026-12-25). Main fails a whole-tree check or two of its own most of the time, and
   moves about four times an hour, so nearly every run asked the base as well, after the tree: the same check twice in a
   row, 27 s of a new conversation's first turn's end on an idle machine. The ones main failed last are asked of the base
   at once, and judgeTree finds their answers kept; a guess that proves wrong is kept too, so it is made once a commit.

   NEVER THE SLOW ONE (2026-12-29). Dead code is a knip of 1.5 GB, so asking it of both at once held over 3 GB for the most
   of a minute, on a machine that then swapped, and a tree that passed it had never needed the base's answer. judgeTree
   asks it after the tree's own, only when that failed, and only when nobody has kept the answer. */
const askBaseAhead = async (root, base, checks, plan, until) => {
    const slow = new Set(checks?.filter((check) => check.slow === true).map(({ id }) => id));
    const likely = plan === undefined ? [] : likelyAskedAt(root, base, plan.whole.filter((id) => !slow.has(id)));
    const known = likely.length === 0 ? undefined : await checksAt(root, base);
    const ids = likely.filter((id) => known === undefined || known.has(id));
    if (ids.length === 0) {
        return;
    }
    const child = spawn(process.execPath, [join(import.meta.dirname, "ask-base.mjs"), root, base, String(until), ...ids], { stdio: "ignore" });
    await new Promise((resolve) => {
        child.on("error", resolve);
        child.on("close", resolve);
    });
};

// What the change is charged with, from every check's verdict on the tree as it stands: only a whole-tree check that did
// not pass is asked again, at the base. When the base could not be asked, what the file rules say is new still stands, and
// the rest is charged to nobody; undefined when there is nothing else.
const judgeTree = async (root, base, verdicts, renames, until) => {
    const failing = verdicts.filter((verdict) => verdict.measured && !verdict.ok);
    const before = heldAt(root, base, failing, failing.length === 0 ? undefined : await checksAt(root, base), until);
    if (before === undefined && failing.every(({ added }) => added === undefined)) {
        return undefined;
    }
    const asked = before ?? new Map(failing.map(({ id }) => [id, { ok: false, lines: new Map(), blind: true }]));
    return sortJudged(root, base, judgeAgainstBase(failing, asked, root, renames));
};

// `root` and `args` are the checkout and the command line's arguments; exported so the whole run can be exercised in a
// checkout of a test's own. Throws only for a fault of its own, which `runGuarded` answers.
export const run = async (root, args, io = defaultIo) => {
    const note = (line) => io.err(`verify-turn: ${line}\n`);
    const started = Date.now();
    const baseArg = args.includes("--base") ? (args[args.indexOf("--base") + 1] ?? "") : nonEmpty(process.env.INTENTIC_TURN_BASE);
    const base = baseOf(root, baseArg);
    const changed = base === undefined ? undefined : changesSince(root, base).paths;
    const why = base === undefined ? noBase(baseArg) : unjudged(root, base, changed);
    if (why !== undefined) {
        note(why);
        return 0;
    }
    // `--all` asks every check about the whole tree, as every turn did before checksFor.
    const isFile = (path) => statSync(join(root, path), { throwIfNoEntry: false })?.isFile() === true;
    const checks = args.includes("--all") ? undefined : await checksHere(root);
    const plan = checks === undefined ? undefined : checksFor(checks, changed, isFile);
    if (plan !== undefined) {
        note(`asked ${plan.rules.length} rule(s) about ${plan.paths?.length ?? "all"} changed file(s) and ${plan.whole.length} whole-tree check(s); ${plan.skipped.length} read nothing this change touched`);
    }
    const until = plan === undefined ? undefined : started + ANSWER_MS;
    const [now] = await Promise.all([verdictsNow(root, base, plan, until), askBaseAhead(root, base, checks, plan, until)]);
    if (now === undefined) {
        note("the checks did not answer (node _tools/checks/run.mjs --json), so nothing is judged");
        return 0;
    }
    const { out, notes, code } = turnReport({ base, verdicts: now.verdicts, judged: await judgeTree(root, base, now.verdicts, now.renames, until) });
    for (const line of notes) {
        note(line);
    }
    for (const line of out) {
        io.out(`${line}\n`);
    }
    return code;
};

/**
 * `run`, with a fault of the run's own (a full disk, a git that cannot be started) said on stderr and exit 0: a run that
 * could not look is no finding about the change, and exit 1 is the one answer that says there is one. An uncaught throw
 * would exit 1 with a stack trace the model is told to fix.
 */
export const runGuarded = async (root, args, io = defaultIo) => {
    try {
        return await run(root, args, io);
    } catch (error) {
        io.err(`verify-turn: could not judge the change (${error instanceof Error ? error.message : String(error)}), so nothing is judged\n`);
        return 0;
    }
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    // `exitCode`, not `exit`: stdout into a pipe drains after the write, and exiting at once could cut the list short.
    process.exitCode = await runGuarded(repoRoot(import.meta.url), process.argv.slice(2));
}
