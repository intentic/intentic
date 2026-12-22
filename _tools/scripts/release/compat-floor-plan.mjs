#!/usr/bin/env node
/* WHAT RAISING THE DAEMON FLOOR WOULD RETIRE, AND WHO IT WOULD STRAND (2026-12-21).

   Each branch kept for an older daemon is tagged `compat(daemon<x.y.z): why` (_tools/checks/compat-tags.mjs fails one
   at or below OLDEST_SUPPORTED_DAEMON). This lists those tags by the floor that retires them, and, given what the
   platform's `GET /rpc/admin/versions` answered (saved from a signed-in operator session), how many sandboxes heard from
   in the last 30 days each candidate floor would leave below it. That is the trade a raise makes: branches deleted
   against owners who must update first.

     node _tools/scripts/release/compat-floor-plan.mjs [--versions versions.json] [--floor x.y.z] [--json]

   Without --floor, one line per candidate (every tagged version above today's floor): the branches it retires, counted
   from the floor up, and the sandboxes it strands. With --floor, that one candidate's branches, each where it lives.
   A checkout's build (0.0.0) and a daemon of unknown age are never counted as stranded, as the editor never calls them
   too old. Read-only. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { compatTags } from "../../checks/lib/compat-tags.mjs";
import { compareReleases, isRelease, peerFloors } from "../../checks/lib/peer-floors.mjs";
import { root, trackedFiles } from "../../checks/lib/repo.mjs";

const SOURCES = ["*.ts", "*.mts", "*.cts", "*.js", "*.mjs", "*.cjs", "*.vue", "*.rs", "*.kt", "*.swift", "*.sh"];
// Files that spell example tags rather than carry one.
const OWN = new Set([
    "_tools/checks/compat-tags.mjs",
    "_tools/checks/compat-tags.test.mjs",
    "_tools/checks/compat-untagged.mjs",
    "_tools/checks/lib/compat-tags.mjs",
    "_tools/scripts/release/compat-floor-plan.mjs",
]);
const PEER = "daemon";

const { values } = parseArgs({ options: { versions: { type: "string" }, floor: { type: "string" }, json: { type: "boolean", default: false } } });
if (values.floor !== undefined && !isRelease(values.floor)) {
    console.error(`--floor takes a release, x.y.z: ${values.floor}`);
    process.exit(2);
}

const floor = peerFloors().get(PEER);
const tags = trackedFiles(...SOURCES)
    .filter((path) => !OWN.has(path))
    .flatMap((path) => {
        const text = readFileSync(join(root, path), "utf8");
        return text.includes("compat(") ? compatTags(text).map((tag) => ({ path, ...tag })) : [];
    })
    .filter((tag) => tag.peer === PEER && compareReleases(tag.version, floor) > 0);

// A version's x.y.z, and whether it is a prerelease of it (which is older than the release itself).
const coreOf = (version) => {
    const match = /^v?(\d+\.\d+\.\d+)(-[0-9A-Za-z.-]+)?(?:\+.*)?$/u.exec(version);
    return match === null ? undefined : { core: match[1], prerelease: match[2] !== undefined };
};
const below = (version, candidate) => {
    const parsed = coreOf(version);
    if (parsed === undefined || parsed.core === "0.0.0") {
        return false;
    }
    const order = compareReleases(parsed.core, candidate);
    return order < 0 || (order === 0 && parsed.prerelease);
};

const versions = values.versions === undefined ? undefined : JSON.parse(readFileSync(values.versions, "utf8"));
const fleet = versions?.daemons ?? [];
const total = fleet.reduce((sum, row) => sum + row.hosted + row.ownMachine, 0);
const strandedAt = (candidate) => {
    const rows = fleet.filter((row) => below(row.version, candidate));
    return {
        sandboxes: rows.reduce((sum, row) => sum + row.hosted + row.ownMachine, 0),
        ownMachine: rows.reduce((sum, row) => sum + row.ownMachine, 0),
        hosted: rows.reduce((sum, row) => sum + row.hosted, 0),
    };
};
const retiredAt = (candidate) => tags.filter((tag) => compareReleases(tag.version, candidate) <= 0);

const candidates = values.floor !== undefined ? [values.floor] : [...new Set(tags.map((tag) => tag.version))].toSorted(compareReleases);
// `stranded` is null without --versions: nothing said who runs what.
const plan = candidates.map((candidate) => ({
    floor: candidate,
    retires: retiredAt(candidate).length,
    stranded: versions === undefined ? null : strandedAt(candidate),
}));

if (values.json) {
    const report = { floor, tags: tags.length, activeSandboxes: versions === undefined ? null : total, plan, branches: values.floor === undefined ? null : retiredAt(values.floor) };
    console.log(JSON.stringify(report, null, 2));
    process.exit(0);
}

const share = (count) => (total === 0 ? "" : ` (${((100 * count) / total).toFixed(1)}%)`);
console.log(`daemon floor today: ${floor}; ${tags.length} compat branches tagged above it`);
if (versions === undefined) {
    console.log(`(pass --versions with what GET /rpc/admin/versions answered to see who each floor strands)`);
} else {
    console.log(`active sandboxes (heard from in 30 days, the team's own left out): ${total}${versions.nextFloor ? `; planned floor ${versions.nextFloor}` : ""}`);
}
console.log("");
for (const row of plan) {
    const stranded = row.stranded === null ? "" : `  strands ${row.stranded.sandboxes}${share(row.stranded.sandboxes)}: ${row.stranded.ownMachine} on owners' machines, ${row.stranded.hosted} hosted`;
    console.log(`floor ${row.floor.padEnd(9)} retires ${String(row.retires).padStart(3)} ${row.retires === 1 ? "branch" : "branches"}${stranded}`);
}
if (values.floor !== undefined) {
    console.log("");
    for (const tag of retiredAt(values.floor).toSorted((left, right) => compareReleases(left.version, right.version) || left.path.localeCompare(right.path))) {
        console.log(`${tag.path}:${tag.line}  compat(daemon<${tag.version}): ${tag.why}`);
    }
}
