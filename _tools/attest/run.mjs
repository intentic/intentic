#!/usr/bin/env node
// `pnpm attested`: which code has a claim on record (security read in full, speed brought to its limit) and whether the
// claim still holds. It reads and reports; nothing fails because a claim is gone.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkOperation } from "../perf/operations.mjs";
import { root } from "../checks/lib/repo.mjs";
import { criteria, fileOf, FOLDER, impliedBy, judge, statementFor, statementsOf, subjectOf } from "./lib/statement.mjs";
import { speedProof } from "./lib/speed-proof.mjs";
import { isShipped, packageUnits } from "./lib/units.mjs";

const USAGE = `pnpm attested [<package>…]        coverage and what to read again. Name a package to list its unclaimed units
pnpm attested next                packages settled enough to be worth claiming, quietest first
pnpm attested criteria            what each claim means
pnpm attested claim <package> <criterion> --evidence <report.md> --by <who> [--relies <file>[#<unit>]]… [--pin <file>#<key>]… [<unit>…]
    The report lies in <package>/${FOLDER}/. With no unit named, a first claim is about the whole package.
    Later, the units named are claimed as they are now and the rest is left as it was; --all claims everything again.`;

const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }).stdout;
const packageDir = (path) => relative(root, resolve(existsSync(join(root, path)) ? root : process.cwd(), path)).replace(/\/$/u, "");
const sizeOf = (units) => units.reduce((sum, { size }) => sum + size, 0);
const share = (part, whole) => {
    const percent = Math.floor((100 * part) / Math.max(whole, 1));
    return part > 0 && percent === 0 ? "<1%" : `${percent}%`;
};

const report = (dir, listUnclaimed = false) => {
    const units = packageUnits(root, dir);
    const whole = sizeOf(units);
    const judged = statementsOf(root, dir).map(({ statement }) => judge(root, dir, statement, units));
    const lines = Object.keys(criteria).flatMap((criterion) => {
        const claims = judged.filter((claim) => impliedBy(claim.criterion).includes(criterion));
        const held = new Set(claims.flatMap((claim) => claim.units.filter(({ state }) => state === "holds").map(({ unit }) => unit)));
        return claims.length === 0
            ? []
            : [`  ${criterion.padEnd(22)} ${share(sizeOf(held.values().toArray()), whole).padStart(4)}  ${held.size} of ${units.length} units`];
    });
    const claimed = new Set(judged.flatMap((claim) => claim.units.map(({ unit }) => unit)));
    const unclaimed = listUnclaimed ? units.filter((unit) => !claimed.has(unit)) : [];
    const again = judged.flatMap((claim) =>
        claim.moved.length > 0
            ? claim.moved.map((reason) => `  ${claim.criterion}: read all of it again, ${reason}`)
            : claim.units
                  .filter(({ state }) => state !== "holds")
                  .map(({ name, state, why }) => `  ${claim.criterion}: ${name} ${state === "recheck" ? `to read again, ${why.join(", ")}` : state}`),
    );
    return [
        dir,
        ...lines,
        ...again,
        ...(judged.length > 0 && unclaimed.length > 0 ? [`  no claim: ${unclaimed.map(({ name }) => name).join(", ")}`] : []),
    ].join("\n");
};

const claimedPackages = () => [
    ...new Set(
        git("ls-files", "--cached", "--others", "--exclude-standard", "--", `*/${FOLDER}/*.json`)
            .split("\n")
            .filter(Boolean)
            .map((path) => dirname(dirname(path))),
    ),
];

const DAYS = 30;
// Code that was quiet for a month stays so twice as often as code that was not, so that is what is worth reading closely.
const MOST_COMMITS = 3;
const next = () => {
    const commits = new Map();
    for (const commit of git("log", `--since=${DAYS} days ago`, "--no-renames", "--format=%x00", "--name-only").split("\0")) {
        for (const dir of new Set(
            commit
                .split("\n")
                .filter(isShipped)
                .map((path) => path.split("/").slice(0, 2).join("/")),
        )) {
            commits.set(dir, (commits.get(dir) ?? 0) + 1);
        }
    }
    const before = git("rev-list", "-1", `--before=${DAYS} days ago`, "HEAD").trim();
    const old = new Set(
        git("ls-tree", "-r", "--name-only", before)
            .split("\n")
            .filter(isShipped)
            .map((path) => path.split("/").slice(0, 2).join("/")),
    );
    const claimed = new Set(claimedPackages());
    const packages = new Set(
        git("ls-files", "_*/*")
            .split("\n")
            .filter(isShipped)
            .map((path) => path.split("/").slice(0, 2).join("/")),
    );
    return [...packages]
        .filter((dir) => old.has(dir) && !claimed.has(dir) && (commits.get(dir) ?? 0) <= MOST_COMMITS)
        .map((dir) => ({ dir, commits: commits.get(dir) ?? 0, size: sizeOf(packageUnits(root, dir)) }))
        .filter(({ size }) => size > 0)
        .toSorted((a, b) => a.commits - b.commits || a.size - b.size)
        .map(
            ({ dir, commits: count, size }) =>
                `${dir.padEnd(32)} ${String(count).padStart(2)} commits in ${DAYS} days  ${String(size).padStart(7)} tokens`,
        )
        .join("\n");
};

const claim = ([path, criterion, ...named], { evidence, by, relies = [], pin = [], all }) => {
    if (path === undefined || criteria[criterion] === undefined || evidence === undefined || by === undefined) {
        throw new Error(`a claim names a package, one of ${Object.keys(criteria).join(", ")}, --evidence and --by`);
    }
    const dir = packageDir(path);
    const units = new Map(packageUnits(root, dir).map((unit) => [unit.name, unit]));
    const unknown = named.filter((name) => !units.has(name));
    if (unknown.length > 0) {
        throw new Error(`${dir} has no ${unknown.join(", ")}`);
    }
    const file = join(root, fileOf(dir, criterion));
    const earlier = !all && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
    const claiming = earlier !== undefined || named.length > 0 ? named.map((name) => units.get(name)) : [...units.values()];
    if (criterion.startsWith("speed/") && claiming.length === 0) {
        throw new Error("name the units to claim or pass --all");
    }
    const fresh = claiming.map(subjectOf);
    // A unit that moved goes on under its new name, and one that was deleted has nothing left to claim.
    const byDigest = new Map([...units.values()].map((unit) => [unit.digest, unit.name]));
    const kept = (earlier?.subject ?? []).flatMap(({ name, digest }) => {
        const now = units.has(name) ? name : byDigest.get(digest.tokenSha256);
        return now === undefined || named.includes(now) ? [] : [{ name: now, digest }];
    });
    const conditions = earlier?.predicate.attributes[0].conditions ?? {};
    const proof = criterion.startsWith("speed/")
        ? speedProof({
              root,
              dir,
              criterion,
              units: claiming.map((unit) => unit.name),
              available: [...units.keys()],
              verify: (op) => process.stderr.write(`${checkOperation(root, op)}\n`),
              report: readFileSync(join(root, dir, FOLDER, evidence), "utf8"),
          })
        : { relies: [], pins: [] };
    const reliedOn = [...new Set([...relies, ...proof.relies])];
    const pinned = [...new Set([...pin, ...proof.pins])];
    const statement = statementFor({
        root,
        dir,
        criterion,
        subject: [...kept, ...fresh],
        relies: reliedOn,
        pins: pinned,
        evidence,
        by,
        at: new Date().toISOString().slice(0, 10),
    });
    const own = statement.predicate.attributes[0].conditions;
    // What an earlier claim rested on stays as it was unless it is named again: it was not looked at this time.
    const rest = [...(conditions.relies ?? []).filter(({ name }) => !reliedOn.includes(name)), ...(own.relies ?? [])].toSorted((a, b) =>
        a.name.localeCompare(b.name),
    );
    const pins = { ...conditions.pins, ...own.pins };
    statement.predicate.attributes[0].conditions = {
        criterion: conditions.criterion ?? own.criterion,
        ...(rest.length > 0 ? { relies: rest } : {}),
        ...(Object.keys(pins).length > 0 ? { pins } : {}),
    };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(statement, null, 4)}\n`);
    return report(dir);
};

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        evidence: { type: "string" },
        by: { type: "string" },
        relies: { type: "string", multiple: true },
        pin: { type: "string", multiple: true },
        all: { type: "boolean" },
        help: { type: "boolean", short: "h" },
    },
});
const [command, ...rest] = positionals;
const verbs = {
    next,
    criteria: () =>
        Object.entries(criteria)
            .map(([name, { description, implies }]) => `${name}${implies === undefined ? "" : ` (and so ${implies.join(", ")})`}\n  ${description}`)
            .join("\n\n"),
    claim: () => claim(rest, values),
};
try {
    const packages = positionals.length > 0 ? positionals.map(packageDir) : claimedPackages();
    console.log(
        values.help
            ? USAGE
            : (verbs[command]?.() ?? (packages.map((dir) => report(dir, positionals.length > 0)).join("\n\n") || "nothing is claimed yet")),
    );
} catch (error) {
    console.error(error.message);
    process.exitCode = 2;
}
