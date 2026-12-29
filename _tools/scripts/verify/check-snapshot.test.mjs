// Pins that the worktree a snapshot run checks out is taken back however the run ends (check-snapshot.mjs): a run killed
// at its deadline used to leave the worktree registered in the repository, and its directory under the temp dir.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { likelyAskedAt, reportsAt, snapshotPoolOf, sweepSnapshots, withSnapshot } from "./check-snapshot.mjs";

// Everything made here, throwaway snapshots and kept checkouts included, goes under one folder removed when the file ends.
const ownTmp = mkdtempSync(join(tmpdir(), "check-snapshot-test-"));
process.env.TMPDIR = ownTmp;
process.env.XDG_CACHE_HOME = ownTmp;
after(() => rmSync(ownTmp, { recursive: true, force: true }));

const HOUR_AGO = new Date(Date.now() - 3_600_000);

// A repository holding `files`, beside nothing but itself.
const repo = (files) => {
    const root = join(mkdtempSync(join(ownTmp, "workspace-")), "repo");
    mkdirSync(join(root, "_tools/checks"), { recursive: true });
    const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const commit = (changed) => {
        for (const [name, text] of Object.entries(changed)) {
            writeFileSync(join(root, name), text);
        }
        run("add", "-A");
        run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "next");
        return run("rev-parse", "HEAD");
    };
    run("init", "-q", "-b", "main");
    commit(files);
    const worktrees = (kind) => run("worktree", "list", "--porcelain").split("\n").filter((line) => line.includes(`verify-${kind}-`));
    return { root, commit, pool: snapshotPoolOf(root), run, worktrees };
};

// A checks runner that never ends in a snapshot, having touched `${root}.hanging` first.
const HANGING = `import { writeFileSync } from "node:fs";
writeFileSync(process.env.CHECK_SNAPSHOT_HANGING, "");
setInterval(() => undefined, 60_000);
`;

// A `worktree add` killed after its checkout but before its last step leaves the worktree locked as "initializing":
// one --force refuses it and `worktree prune` skips it, so it stayed registered for good.
test("a throwaway snapshot older than the limit is taken back, one left locked included, and a younger one is left", () => {
    const { root, run, worktrees } = repo({ "a.txt": "a\n" });
    const [old, locked, young] = ["old", "locked", "young"].map((name) => {
        const parent = mkdtempSync(join(ownTmp, "verify-snapshot-"));
        run("worktree", "add", "--detach", join(parent, "before"), "HEAD");
        if (name === "locked") {
            run("worktree", "lock", "--reason", "initializing", join(parent, "before"));
        }
        if (name !== "young") {
            utimesSync(parent, HOUR_AGO, HOUR_AGO);
        }
        return parent;
    });
    assert.equal(sweepSnapshots(root), 2);
    assert.equal(worktrees("snapshot").length, 1);
    assert.deepEqual([old, locked, young].map((parent) => existsSync(parent)), [false, false, true]);
});

// A run of reportsAt in a process group of its own, as the sandbox runs a check in, so a signal reaches the checks
// inside the run too; resolves once the stand-in checks hang inside the snapshot. Waiting for the snapshot to show in
// git's list instead raced: a signal that lands while the run is still in its own synchronous code is handled only
// after its next spawnSync returns, which is the stand-in's whole minute.
const killableRun = async (root) => {
    const hanging = `${root}.hanging`;
    const script = `import { reportsAt } from ${JSON.stringify(new URL("./check-snapshot.mjs", import.meta.url).href)}; reportsAt(${JSON.stringify(root)}, "HEAD", ["x"]);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, CHECK_SNAPSHOT_HANGING: hanging },
    });
    const ended = new Promise((resolve) => child.once("exit", resolve));
    for (let tries = 0; !existsSync(hanging) && tries < 600; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(existsSync(hanging), true, "the run never reached its checks in a snapshot");
    return async () => {
        process.kill(-child.pid, "SIGTERM");
        await ended;
    };
};

test("a run killed with its checks gives its kept checkout back, lent links and lock gone, and leaves no throwaway one", async () => {
    const { root, pool, worktrees } = repo({ "_tools/checks/run.mjs": HANGING });
    mkdirSync(join(root, "node_modules"));
    const lock = join(pool, "slot-0.lock");
    const lent = join(pool, "slot-0/before/node_modules");
    const killKept = await killableRun(root);
    assert.equal(existsSync(lock), true);
    assert.equal(lstatSync(lent).isSymbolicLink(), true);
    await killKept();
    assert.deepEqual([existsSync(lock), existsSync(lent)], [false, false]);
    assert.deepEqual(worktrees("base"), [`worktree ${join(realpathSync(pool), "slot-0/before")}`]);
    // Every kept checkout busy: the run takes a throwaway one, which goes with it.
    for (const slot of [0, 1, 2]) {
        writeFileSync(join(pool, `slot-${slot}.lock`), "");
    }
    rmSync(`${root}.hanging`);
    const killThrown = await killableRun(root);
    assert.equal(worktrees("snapshot").length, 1);
    await killThrown();
    assert.deepEqual(worktrees("snapshot"), []);
});

// 2026-11-24: every turn that ended with a failing check wrote the whole base commit out under the temp dir and deleted
// it again, 202 MB of this repository each time.
test("the next run moves the kept checkout to its commit, rewriting only what changed and clearing what the last left", () => {
    const { root, commit, pool, run } = repo({ "a.txt": "a1\n", "b.txt": "b\n", "c.txt": "c\n" });
    const first = run("rev-parse", "HEAD");
    commit({ "a.txt": "a2\n" });
    const left = withSnapshot(root, first, (snapshot) => {
        writeFileSync(join(snapshot, "b.txt"), "changed by a check\n");
        writeFileSync(join(snapshot, "left-behind"), "");
        return { snapshot, untouched: statSync(join(snapshot, "c.txt")).ino };
    });
    assert.equal(left.snapshot, join(pool, "slot-0/before"));
    // `HEAD` is the caller's, not the kept checkout's own, which still stands at the first commit.
    const seen = withSnapshot(root, "HEAD", (snapshot) => ({
        snapshot,
        text: ["a.txt", "b.txt"].map((name) => readFileSync(join(snapshot, name), "utf8")).join(""),
        cleared: !existsSync(join(snapshot, "left-behind")),
        untouched: statSync(join(snapshot, "c.txt")).ino,
    }));
    assert.deepEqual(seen, { ...left, text: "a2\nb\n", cleared: true });
});

// `count` snapshots held at once, each taken inside the one before: their paths, the outermost first.
const nested = (root, count, taken = []) =>
    count === 0 ? taken : withSnapshot(root, "HEAD", (snapshot) => nested(root, count - 1, [...taken, snapshot]));

test("runs at once each take a kept checkout of their own, a killed run's stale one included, and past three a throwaway one", () => {
    const { root, pool, worktrees } = repo({ "a.txt": "a\n" });
    mkdirSync(pool, { recursive: true });
    const lock = join(pool, "slot-0.lock");
    writeFileSync(lock, "");
    assert.deepEqual(nested(root, 1), [join(pool, "slot-1/before")]);
    utimesSync(lock, HOUR_AGO, HOUR_AGO);
    const paths = nested(root, 4);
    assert.deepEqual(paths.slice(0, 3), [0, 1, 2].map((slot) => join(pool, `slot-${slot}/before`)));
    assert.match(paths[3], /verify-snapshot-[^/]+\/before$/u);
    assert.deepEqual([worktrees("snapshot").length, worktrees("base").length, existsSync(lock)], [0, 3, false]);
    // A kept checkout whose folder was lost is made again in its place, with one registration.
    rmSync(pool, { recursive: true, force: true });
    assert.equal(withSnapshot(root, "HEAD", (snapshot) => existsSync(join(snapshot, "a.txt"))), true);
    assert.equal(worktrees("base").filter((line) => line.endsWith("slot-0/before")).length, 1);
});

// fair-badger-o1w6 (2026-10-21) was charged with 65 extension-kit findings in `../extensions`, standalone repositories
// it never touched: the snapshot under the temp dir had no `../extensions`, so the base found nothing there.
test("a snapshot reads the same neighbours as the checkout, and taking it back leaves them whole", () => {
    const { root } = repo({ "a.txt": "a\n" });
    const view = join(root, "../extensions/view.vue");
    mkdirSync(join(root, "../extensions"));
    writeFileSync(view, "<template />\n");
    const link = withSnapshot(root, "HEAD", (snapshot) => {
        assert.equal(readFileSync(join(snapshot, "../extensions/view.vue"), "utf8"), "<template />\n");
        return join(snapshot, "../extensions");
    });
    assert.deepEqual([existsSync(link), existsSync(view)], [false, true]);
});

// What the checks said at a commit is asked of a snapshot once: a second Stop on the same base reads the kept answer,
// and a check the first run did not ask is still asked (reportsAt's REPORTS_KEPT_MS).
test("the base's answer is kept per commit and check, and asked again only for checks never asked or that read beside the repository", () => {
    const { root } = repo({
        ".gitignore": "node_modules\n",
        "_tools/checks/run.mjs": `import { appendFileSync } from "node:fs";
const only = process.argv[process.argv.indexOf("--only") + 1].split(",");
appendFileSync(process.env.CHECK_SNAPSHOT_ASKED, only.join(",") + "\\n");
process.stdout.write(JSON.stringify(only.map((id) => ({ id, ok: false, measured: true, stdout: "a.ts:1  finding of " + id + "\\n", stderr: "" }))));
`,
    });
    mkdirSync(join(root, "node_modules"));
    process.env.CHECK_SNAPSHOT_ASKED = `${root}.asked`;
    const first = reportsAt(root, "HEAD", ["x", "y"]);
    assert.equal(first.get("x").ok, false);
    assert.deepEqual(reportsAt(root, "HEAD", ["x", "y"]), first);
    assert.deepEqual([...reportsAt(root, "HEAD", ["y", "z"]).keys()].sort(), ["y", "z"]);
    // One that reads `../extensions` is asked each time: another checkout's answer is about its own neighbours.
    reportsAt(root, "HEAD", ["x", "extension-kit"]);
    reportsAt(root, "HEAD", ["x", "extension-kit"]);
    assert.deepEqual(readFileSync(process.env.CHECK_SNAPSHOT_ASKED, "utf8").trim().split("\n"), ["x,y", "z", "extension-kit", "extension-kit"]);
});

test("a check that failed at the last commit asked is likely asked at the next, until that commit has an answer of its own", () => {
    const { root, commit } = repo({
        ".gitignore": "node_modules\n",
        fails: "standing,extension-kit",
        "_tools/checks/run.mjs": `import { readFileSync } from "node:fs";
const only = process.argv[process.argv.indexOf("--only") + 1].split(",");
const fails = readFileSync("fails", "utf8").split(",");
process.stdout.write(JSON.stringify(only.map((id) => ({ id, ok: !fails.includes(id), measured: true, stdout: "", stderr: "" }))));
`,
    });
    mkdirSync(join(root, "node_modules"));
    const ids = ["standing", "passing", "unasked", "extension-kit"];
    assert.deepEqual(likelyAskedAt(root, "HEAD", ids), [], "nobody asked anything yet");
    reportsAt(root, "HEAD", ["standing", "passing", "extension-kit"]);
    assert.deepEqual(likelyAskedAt(root, "HEAD", ids), [], "answered here already");
    commit({ fails: "" });
    // extension-kit reads beside the repository, so no answer of it is kept.
    assert.deepEqual(likelyAskedAt(root, "HEAD", ids), ["standing"]);
    reportsAt(root, "HEAD", ["standing"]);
    const folder = join(snapshotPoolOf(root), "reports");
    for (const old of readdirSync(folder).filter((name) => existsSync(join(folder, name, "passing.json")))) {
        utimesSync(join(folder, old), HOUR_AGO, HOUR_AGO);
    }
    commit({ "a.txt": "moved on\n" });
    assert.deepEqual(likelyAskedAt(root, "HEAD", ids), [], "it passed where it was last asked");
});

// 2026-12-29: five agents ending their turns on one main commit each ran the same knip over it at once.
const FLOCK = process.platform === "linux" && spawnSync("flock", ["--version"], { stdio: "ignore" }).status === 0;

// A repository whose checks each say so in `asked` and then wait for `go`, with what a run of reportsAt answered in a
// process of its own, as every turn's end is.
const gated = () => {
    const { root } = repo({
        ".gitignore": "node_modules\n",
        "_tools/checks/run.mjs": `import { appendFileSync, existsSync, watch } from "node:fs";
import { dirname } from "node:path";
const only = process.argv[process.argv.indexOf("--only") + 1].split(",");
const go = process.env.CHECK_SNAPSHOT_GO;
await new Promise((resolve) => {
    const made = watch(dirname(go), () => look());
    const look = () => existsSync(go) && (made.close(), resolve());
    appendFileSync(process.env.CHECK_SNAPSHOT_ASKED, only.join(",") + "\\n");
    look();
});
process.stdout.write(JSON.stringify(only.map((id) => ({ id, ok: false, measured: true, stdout: "a.ts:1  finding of " + id + "\\n", stderr: "" }))));
`,
    });
    mkdirSync(join(root, "node_modules"));
    const [asked, go] = [`${root}.asked`, `${root}.go`];
    writeFileSync(asked, "");
    const script = `import { reportsAt } from ${JSON.stringify(new URL("./check-snapshot.mjs", import.meta.url).href)};
const [ids, within] = process.argv.slice(1);
const reports = reportsAt(${JSON.stringify(root)}, "HEAD", ids.split(","), within === undefined ? {} : { until: Date.now() + Number(within) });
process.stdout.write(JSON.stringify([...reports].map(([id, { blind, lines }]) => [id, blind, [...lines.values()]])));`;
    const run = (...args) => {
        const child = spawn(process.execPath, ["--input-type=module", "-e", script, ...args], {
            detached: true,
            stdio: ["ignore", "pipe", "inherit"],
            env: { ...process.env, CHECK_SNAPSHOT_ASKED: asked, CHECK_SNAPSHOT_GO: go },
        });
        let said = "";
        child.stdout.on("data", (chunk) => (said += chunk));
        return { pid: child.pid, answer: new Promise((resolve) => child.once("close", () => resolve(said === "" ? undefined : JSON.parse(said)))) };
    };
    const askedFor = () => readFileSync(asked, "utf8").split("\n").filter(Boolean);
    // Once the checks asked so far are what `holds` wants, told of each by the file they say it in; the bound is a hang's.
    const whenAsked = (holds) =>
        new Promise((resolve, reject) => {
            const said = watch(asked, () => look());
            const look = () => {
                if (holds(askedFor())) {
                    said.close();
                    resolve();
                }
            };
            AbortSignal.timeout(30_000).addEventListener("abort", () => {
                said.close();
                reject(new Error(`asked only ${askedFor().join("; ")}`));
            });
            look();
        });
    return { run, askedFor, whenAsked, open: () => writeFileSync(go, "") };
};

const finding = (id) => [id, false, [`a.ts:1  finding of ${id}`]];

test("runs that need the same commit's answer at once ask it of one, and the rest read what it kept", { skip: !FLOCK }, async (t) => {
    const { run, askedFor, whenAsked, open } = gated();
    t.after(open);
    const first = run("x");
    await whenAsked((asked) => asked.length === 1);
    const others = [run("x,y"), run("x,z")];
    // Each asks its own check alone, so it has found the other one's lock held by then and waits for that next.
    await whenAsked((asked) => asked.includes("y") && asked.includes("z"));
    open();
    assert.deepEqual(await first.answer, [finding("x")]);
    assert.deepEqual((await Promise.all(others.map(({ answer }) => answer))).map((reports) => reports.toSorted()), [
        [finding("x"), finding("y")],
        [finding("x"), finding("z")],
    ]);
    assert.deepEqual(askedFor().toSorted(), ["x", "y", "z"]);
});

test("a run killed while it asked holds nobody up, and one that outlasts the asker's time leaves the check unanswered", { skip: !FLOCK }, async (t) => {
    const { run, askedFor, whenAsked, open } = gated();
    t.after(open);
    const killed = run("x");
    await whenAsked((asked) => asked.length === 1);
    assert.deepEqual(await run("x", "300").answer, [["x", true, []]]);
    assert.equal(askedFor().length, 1);
    process.kill(-killed.pid, "SIGKILL");
    await killed.answer;
    open();
    // Named twice, as two verdicts of one check name it, it is asked once and does not wait on itself.
    assert.deepEqual(await run("x,x").answer, [finding("x")]);
    assert.deepEqual(askedFor(), ["x", "x"]);
});
