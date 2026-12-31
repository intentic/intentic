// THE SANDBOX IMAGE'S SYSTEM PART, and the ledger that numbers its changes.
//
// A release changes a sandbox in one of two parts. The PROGRAM is what each commit compiles or copies: the daemon, its
// extensions, the command line programs, the seeded skills. `ic` can switch a running container to a new one without ending a terminal
// (_hosts/ic/src/sandbox/switching). The SYSTEM is everything only a new container takes: the operating system and the tools
// under the program (the Dockerfile's `tools` stage with the standard packs), what the `runtime` stage sets and runs, the
// policy Claude Code reads from a fixed place, the entrypoint, and netd.
//
// So a change of the system has to be declared, in system-changes.json beside the Dockerfile. Each has a number, and says
// whether the program from this release on NEEDS it: a sandbox whose container is older is then recreated rather than
// switched. One that is not needed waits for the sandbox's weekly restart; an urgent one does not wait. The numbers ride
// every image as a label (release-parts.mjs). The `system-part` check fails while an input below has moved and no change
// says so.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

export const LEDGER = "_sandbox/sandbox/system-changes.json";
const DOCKERFILE = "_sandbox/sandbox/Dockerfile";
const ENTRYPOINT = "_sandbox/sandbox/docker-entrypoint.sh";
const POLICY = "_sandbox/sandbox/claude-policy";
const RUNTIME_STAGE = "FROM tools AS runtime";

// What netd, and filesd beside it, are built of: their own packages, the ones they depend on (package.blood), and the toolchain's pins
// and scripts.
const NETD_PACKAGES = [
    "_sandbox/filesd",
    "_sandbox/netd/crates/netd",
    "_sandbox/netd/crates/netd-wire",
    "_sandbox/netd/crates/browser-wire",
    "_sandbox/netd/crates/tunnel",
    "_shared/awslc",
    "_shared/ignore-rules",
    "_shared/jsonx",
    "_shared/quic",
    "_shared/reactor",
    "_shared/relay",
];
const TOOLCHAIN = ["_tools/blood/pins.env", "_tools/blood/build.sh", "_tools/blood/cc.sh", "_tools/blood/linux_rt.c", "_tools/blood/native.sh"];

const sha = (parts) => {
    const hash = createHash("sha256");
    for (const part of parts) {
        hash.update(part);
        hash.update("\0");
    }
    return hash.digest("hex").slice(0, 16);
};

/** Every file under `path`, sorted, or the file itself; what a build leaves beside its sources is not one. */
const filesUnder = (path) => {
    if (!statSync(path).isDirectory()) {
        return [path];
    }
    return readdirSync(path, { withFileTypes: true })
        .filter(({ name }) => name !== "node_modules" && name !== "target" && name !== "dist" && name !== "dist-bin")
        .toSorted((a, b) => (a.name < b.name ? -1 : 1))
        .flatMap((entry) => filesUnder(join(path, entry.name)));
};

const COMMENTS = { ".blood": /^\s*\/\//u, ".c": /^\s*\/\//u, ".h": /^\s*\/\//u, ".sh": /^\s*#(?!!)/u, ".env": /^\s*#/u };

/** A source without the lines that only a reader of it sees: rewording one is no change of the system. */
export const withoutComments = (text, name) => {
    const comment = COMMENTS[/\.[a-z]+$/u.exec(name)?.[0] ?? ""];
    return comment === undefined
        ? text
        : text
              .split("\n")
              .filter((line) => line.trim() !== "" && !comment.test(line))
              .join("\n");
};

const NOT_BUILT = /(?:_tests\.blood|\.md)$|\/tests\//u;

const sourcesHash = (root, paths) =>
    sha(
        paths
            .flatMap((path) => filesUnder(join(root, path)))
            .flatMap((path) => {
                const file = relative(root, path);
                return NOT_BUILT.test(file) ? [] : [file, withoutComments(readFileSync(path, "utf8"), file)];
            }),
    );

/** The Dockerfile's instructions, comments gone, each one string. */
export const instructionsOf = (dockerfile) => {
    const found = [];
    let open = false;
    for (const line of dockerfile.split("\n")) {
        const trimmed = line.trim();
        if (trimmed === "" || trimmed.startsWith("#")) {
            continue;
        }
        if (open) {
            found[found.length - 1] += `\n${trimmed}`;
        } else {
            found.push(trimmed);
        }
        open = trimmed.endsWith("\\");
    }
    return found;
};

const isCopy = (instruction) => /^COPY\s/u.test(instruction);

/** The repository's own files an instruction copies into the image. */
const copiedSources = (instruction) => {
    const words = instruction.replaceAll(/\\\n/gu, " ").split(/\s+/u).slice(1);
    return words.some((word) => word.startsWith("--from=")) ? [] : words.filter((word) => !word.startsWith("--")).slice(0, -1);
};

/** The two stages of a composed Dockerfile, as what the system part is made of. */
export const stagesOf = (dockerfile) => {
    const instructions = instructionsOf(dockerfile);
    const at = instructions.indexOf(RUNTIME_STAGE);
    if (at === -1) {
        throw new Error(`the composed Dockerfile has no "${RUNTIME_STAGE}" line`);
    }
    const tools = instructions.slice(0, at);
    return {
        tools,
        toolsSources: tools.filter(isCopy).flatMap(copiedSources),
        // The copies are the program; what the stage runs and sets is only ever done in a new container. The label that
        // lists the copies is written from them.
        runtime: instructions.slice(at + 1).filter((instruction) => !isCopy(instruction) && !instruction.startsWith("LABEL ")),
    };
};

/** The standard image's Dockerfile, the packs in their places. */
export const composedDockerfile = (root) =>
    execFileSync(process.execPath, [join(root, "_tools/scripts/image/compose-image-dockerfile.mjs"), "standard"], {
        cwd: root,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
    });

/** What the `runtime` stage does beside copying, with the policy that only a new container reads. */
export const runtimeHash = (root, dockerfile) => sha([...stagesOf(dockerfile).runtime, sourcesHash(root, [POLICY])]);

/** Each input of the system part, hashed. */
export const systemInputs = (root, dockerfile = composedDockerfile(root)) => {
    const { tools, toolsSources } = stagesOf(dockerfile);
    return {
        entrypoint: sourcesHash(root, [ENTRYPOINT]),
        netd: sourcesHash(root, [...NETD_PACKAGES, ...TOOLCHAIN]),
        runtime: runtimeHash(root, dockerfile),
        tools: sha([...tools, sourcesHash(root, toolsSources)]),
    };
};

export const INPUT_WORDS = {
    entrypoint: `the start script (${ENTRYPOINT})`,
    netd: "netd or filesd, a package they are built of, or the Blood toolchain",
    runtime: `what the \`runtime\` stage of ${DOCKERFILE} runs or sets, or ${POLICY}`,
    tools: `the \`tools\` stage of ${DOCKERFILE}, a standard pack, or a file it copies`,
};

export const readLedger = (root) => JSON.parse(readFileSync(join(root, LEDGER), "utf8"));

/** What is wrong with the ledger itself. */
export const ledgerProblems = (ledger) => {
    const problems = [];
    if (ledger.format !== 1 || !Array.isArray(ledger.changes) || ledger.changes.length === 0) {
        return ["it has no changes in format 1"];
    }
    for (const [index, change] of ledger.changes.entries()) {
        const name = `change ${String(change.revision)}`;
        if (change.revision !== index + 1) {
            problems.push(`${name} stands at place ${String(index + 1)}: changes are numbered from 1, in order`);
        }
        if (!/\S/u.test(change.why ?? "")) {
            problems.push(`${name} says no why`);
        }
        if (![true, false].includes(change.needed) || ![true, false].includes(change.urgent)) {
            problems.push(`${name} does not say whether it is needed and urgent`);
        }
    }
    return problems;
};

/** The inputs that moved since the last declared change. */
export const undeclared = (ledger, inputs) => Object.keys(inputs).filter((name) => ledger.inputs?.[name] !== inputs[name]);

/** What an image says of the ledger: the newest change, the newest one its program needs, and the newest urgent one. */
export const revisionsOf = (ledger) => {
    const newest = (is) => Math.max(0, ...ledger.changes.filter(is).map(({ revision }) => revision));
    return { system: newest(() => true), needs: newest(({ needed }) => needed), urgent: newest(({ urgent }) => urgent) };
};

/** The ledger with one more change, for the inputs as they are now. Unchanged when nothing moved. */
export const withChange = (ledger, inputs, { why, needed, urgent = false, date }) =>
    undeclared(ledger, inputs).length === 0
        ? ledger
        : { ...ledger, inputs, changes: [...ledger.changes, { revision: ledger.changes.length + 1, date, why, needed, urgent }] };

/** Declares what moved, for a script that moves pins by itself. True when there was something to declare. */
export const declareSystemChange = (root, change) => {
    const ledger = readLedger(root);
    const next = withChange(ledger, systemInputs(root), { ...change, date: new Date().toISOString().slice(0, 10) });
    if (next === ledger) {
        return false;
    }
    writeFileSync(join(root, LEDGER), `${JSON.stringify(next, undefined, 4)}\n`);
    return true;
};
