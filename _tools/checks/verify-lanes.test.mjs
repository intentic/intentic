import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { repoRoot } from "../constants/src/node.mjs";
import { workingTree } from "./lib/tree.mjs";
import { readWorkspaceGraph } from "./lib/workspace-graph.mjs";

// The verify groups are lanes written out as turbo filters and shard numbers (checks.yml). A filter that leaves a package
// out, or a part no lane runs, is a suite that silently never runs: this reads the lanes back and counts what they hold.

const root = repoRoot(import.meta.url);
const workflow = (name) => readFileSync(join(root, ".github/workflows", name), "utf8");
const { packages } = readWorkspaceGraph(workingTree(root));
const scriptsOf = ({ dir }) => JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")).scripts ?? {};

/** The `lanes:` JSON of a job in checks.yml. */
const lanesOf = (job) => {
    const text = new RegExp(`^  ${job}:\\n(?:(?!^  \\S)[^])*?^      lanes: >-\\n((?:^        .*\\n)+)`, "mu").exec(workflow("checks.yml"))?.[1];
    assert.ok(text, `checks.yml's ${job} passes no \`lanes\``);
    return JSON.parse(text);
};

// turbo's own reading of the filters the lanes use: a name or `./directory/` glob, `...` for its dependencies with it,
// `!` for the ones to leave out, which wins whatever the order.
const matcher = (pattern) => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replaceAll("*", "[^/]*")}$`, "u");
const selected = (filters) => {
    const inside = new Set();
    const outside = new Set();
    for (const filter of filters.split(/\s+/u)) {
        const [, not, named, closure] = /^--filter=(!?)(.+?)(\.\.\.)?$/u.exec(filter) ?? assert.fail(`not a filter: ${filter}`);
        const byDirectory = named.startsWith("./");
        const matches = matcher(byDirectory ? named.slice(2) : named);
        const found = [...packages.values()].filter(({ name, dir }) => matches.test(byDirectory ? dir : name)).map(({ name }) => name);
        assert.notEqual(found.length, 0, `${filter} names no package`);
        const into = not === "" ? inside : outside;
        const waiting = [...found];
        while (waiting.length > 0) {
            const name = waiting.pop();
            if (into.has(name)) {
                continue;
            }
            into.add(name);
            waiting.push(...(closure === undefined ? [] : (packages.get(name)?.deps ?? [])));
        }
    }
    return inside.difference(outside);
};

// The parts of a suite nobody has run yet: "2/3" says there are three.
const partsOf = (shard) => {
    const count = shard.split("/")[1];
    return new Set(Array.from({ length: Number(count) }, (_, i) => `${String(i + 1)}/${count}`));
};

/** `<package>#<task>` for everything a group's lanes run, a sharded suite only once all its parts are there. */
const tasksOf = (lanes) => {
    const run = new Set();
    const waiting = new Map();
    const planned = lanes.flatMap(({ filters, tasks, shard }) =>
        [...selected(filters)].flatMap((name) => tasks.split(" ").map((task) => ({ task: `${name}#${task}`, shard: task === "test" ? shard : undefined }))),
    );
    for (const { task, shard } of planned) {
        if (shard !== undefined) {
            const parts = waiting.get(task) ?? partsOf(shard);
            assert.ok(parts.delete(shard), `${task}: part ${shard} is run twice, or is of another count`);
            waiting.set(task, parts);
            if (parts.size > 0) {
                continue;
            }
        }
        run.add(task);
    }
    return run;
};

const missing = (names, run) =>
    names.flatMap((name) =>
        ["typecheck", "build", "test"].filter((task) => scriptsOf(packages.get(name))[task] !== undefined && !run.has(`${name}#${task}`)).map((task) => `${name}#${task}`),
    );

const core = lanesOf("verify-core");
const shared = lanesOf("verify-shared");
const platform = lanesOf("verify-platform");
const every = [...core, ...shared, ...platform];

test("every package's typecheck, build and test runs in a lane, but for the two desktop-check owns", () => {
    const owned = new Set(["@intentic/desktop-app", "@intentic/desktop-smoke"]);
    assert.deepEqual(
        missing(
            [...packages.keys()].filter((name) => !owned.has(name)),
            tasksOf(every),
        ),
        [],
    );
});

test("no typecheck and no whole suite runs in two lanes", () => {
    const run = every.flatMap(({ filters, tasks, shard }) =>
        [...selected(filters)].flatMap((name) => tasks.split(" ").flatMap((task) => (task === "build" ? [] : [task === "test" ? `${name}#test ${shard ?? ""}` : `${name}#${task}`]))),
    );
    assert.deepEqual(
        run.filter((task, at) => run.indexOf(task) !== at),
        [],
    );
});

test("the groups a gate asks for prove what it lets out", () => {
    // What the sandbox images carry (ci.yml's `images`): everything but the editor and the desktop app.
    assert.deepEqual(
        missing(
            [...selected("--filter=@intentic/*...")].filter((name) => !["@intentic/web", "@intentic/desktop-app", "@intentic/desktop-smoke"].includes(name)),
            tasksOf([...core, ...shared]),
        ),
        [],
    );
    // What a platform deploy ships, with everything it is built from.
    const deployed = "--filter=@intentic/api... --filter=@intentic/web... --filter=@intentic/ingress... --filter=@intentic/e2e...";
    assert.deepEqual(missing([...selected(deployed)], tasksOf([...shared, ...platform])), []);
});

test("a lane's name is its own, since it names the lane's caches and reports, and the nightly re-runs every lane's flakes", () => {
    const names = every.map(({ name }) => name);
    assert.equal(new Set(names).size, names.length);
    const nightly = /^ {8}lane: \[(.+)\]$/mu.exec(workflow("nightly.yml"))?.[1].split(", ");
    assert.deepEqual(nightly, names);
});
