#!/usr/bin/env node
// State written by older releases is deliberately supported down to OLDEST_CONVERTED_STATE. Raising that floor is a
// deletion, not a documentation-only promise: this check lists every frozen shape that no supported release writes
// any more, plus exact `compat(state<x.y.z)` branches (conversions, structural steps and importers) that the raise
// retires. It fails until they are removed. Pass `--floor=x.y.z` to rehearse a proposed raise without editing the
// constant; the same failing list is the removal plan for that release.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tagFindings } from "./lib/compat-tags.mjs";
import { peerFloors, isRelease } from "./lib/peer-floors.mjs";
import { cannotMeasure, finish } from "./lib/report.mjs";
import { root, trackedFiles } from "./lib/repo.mjs";
import { describeRetiredForm, frozenFormsBelowStateFloor } from "./lib/state-floor.mjs";

const FLOOR_FILE = "_sandbox/sandbox/src/store/evolution/state-floor.ts";
const FORMS_FILE = "_sandbox/sandbox/src/store/generated/state-shapes.json";
const SOURCES = ["*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.vue", "*.rs", "*.blood", "*.kt", "*.swift", "*.sh"];
const OWN = new Set(["_tools/checks/state-floor.mjs", "_tools/checks/state-floor.test.mjs", "_tools/checks/lib/state-floor.mjs"]);
const flag = process.argv.slice(2).find((arg) => arg.startsWith("--floor="));
const proposed = flag?.slice("--floor=".length);

const floorFromSource = () => {
    const text = readFileSync(join(root, FLOOR_FILE), "utf8");
    return /export const OLDEST_CONVERTED_STATE\s*=\s*["'\x60](\d+\.\d+\.\d+)["'\x60]/u.exec(text)?.[1];
};

const floor = proposed ?? floorFromSource();
if (floor === undefined || !isRelease(floor)) {
    cannotMeasure(`${FLOOR_FILE}: no \`export const OLDEST_CONVERTED_STATE = "x.y.z"\` to read the state floor from`);
}

let records;
let floors;
try {
    records = JSON.parse(readFileSync(join(root, FORMS_FILE), "utf8"));
    floors = peerFloors();
} catch (error) {
    cannotMeasure(`state-floor: ${error.message}`);
}

const retiredForms = frozenFormsBelowStateFloor(records, floor).map(describeRetiredForm);
const stateFloors = new Map(floors);
stateFloors.set("state", floor);
const retiredBranches = [];
for (const path of trackedFiles(...SOURCES).filter((candidate) => !OWN.has(candidate))) {
    const text = readFileSync(join(root, path), "utf8");
    if (!text.includes("compat(state<")) {
        continue;
    }
    for (const finding of tagFindings(text, stateFloors)) {
        if (finding.tag.startsWith("compat(state<") && finding.problem.startsWith("dead:")) {
            retiredBranches.push(`${path}:${finding.line}  ${finding.tag}: ${finding.problem}`);
        }
    }
}

finish(
    [
        [`Frozen state forms below the state floor ${floor}`, retiredForms],
        [`State conversion, structural-step or importer branches below the state floor ${floor}`, retiredBranches],
    ],
    [
        `state floor: ${floor}; ${retiredForms.length} frozen forms and ${retiredBranches.length} tagged state branches are below it`,
        proposed === undefined
            ? `raise rehearsal: node _tools/checks/state-floor.mjs --floor=<next-release>`
            : `rehearsal: remove the listed shape records and state branches before setting OLDEST_CONVERTED_STATE=${floor}`,
    ],
);
