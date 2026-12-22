import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { packageRoot, repoRoot } from "@intentic/constants/node";
import { z } from "zod";
import { type DocumentSpec, documentKey } from "../evolution/documents.js";
import { type AbsentKeys, absentKeys } from "../evolution/absent-keys.js";
import { absentKeysText, type Defaults, DefaultsSchema, freezeDefaults } from "./default-releases.js";
import { recordClosure } from "./freeze-closure.js";
import { FREEZE_STAMP, freezeStamp } from "./freeze-inputs.js";
import { ANYTHING, typeFromSchema } from "./json-schema-type.js";
import { beforeHorizon, freeze, type FrozenShape, isRelease, type Release, type Shapes } from "./shape-releases.js";
import { conversionHorizon } from "../evolution/state-floor.js";
import { type Definition, CONVERSION_CHECKS_STAMP, conversionChecksInputs, stateModules } from "./state-modules.js";
import { parseJsonOr, parseJsonWith } from "@intentic/base/json";
import { readTextIfExists } from "@intentic/base/fs";

// The shape generator, two modes, run from source (`bun --conditions=@intentic/src`, so no build has to come first).
// `--freeze` (the fixers, wherever a land writes daemon or contract source; state-shapes.json is `merge=derived`) reads the state registry (src/bootstrap/state-registry.ts, every document and boot step the source defines,
// which the boot step and the pre-flight read; scripts/write-indexes.mjs writes it) and records each document's current
// shape in state-shapes.json, the only one of its outputs that is committed. `--checks` (the package's `pretypecheck`) writes the shape checks from that
// record: the type-level checks that each frozen shape still converts to what today's schema accepts and loses no key
// on the way (store/evolution/conversion-types.ts), so a change that would strand an old file fails `tsc` at the
// document until a conversion covers it. `--seed` backfills, once, the shapes every release since the contract lock
// existed recorded for contract-exported schemas. Never shipped: excluded from the build.
//
// Which release first shipped each shape, and which shapes never shipped at all, is shape-releases.ts. The same freeze
// records, in state-defaults.json, what each document's top-level keys read as in a file that never wrote them, by the
// release that shipped each value (default-releases.ts), which a type cannot hold; `--seed-defaults` began that record
// once, dating what the tree held by the day.

const PACKAGE = packageRoot(import.meta.url);
const SOURCE = join(PACKAGE, "src");
const GENERATED = join(SOURCE, "store", "generated");
const SHAPES_FILE = join(GENERATED, "state-shapes.json");
const DEFAULTS_FILE = join(GENERATED, "state-defaults.json");
const CHECKS_FILE = join(GENERATED, "state-shapes.ts");
// In the boot wiring, which sits above every subsystem (nothing under one imports bootstrap/): it imports each one's
// documents, so a registry inside `store/` would close an import cycle through every subsystem that stores anything.
const REGISTRY_FILE = join(SOURCE, "bootstrap", "state-registry.ts");
const REPO = repoRoot(import.meta.url);

const gitWithInput = (args: string[], input?: string): string | undefined => {
    try {
        return execFileSync("git", ["-C", REPO, ...args], { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"] });
    } catch {
        // allow(silent-catch): a path absent at a tag, or no git at all, is simply nothing to seed from
        return undefined;
    }
};

const git = (...args: string[]): string | undefined => gitWithInput(args);

// Every path the contract lock has had, asked of git rather than spelled here: its package keeps its own directory name
// while the directory above it moved (the overhaul of 2026-09-06), so one glob finds it at any release.
const lockPaths = (): string[] => [
    ...new Set((git("log", "--all", "--format=", "--name-only", "--", ":(glob)**/sandbox-contract/contract.lock.json") ?? "").split("\n").filter((path) => path !== "")),
];

interface Located {
    readonly spec: DocumentSpec;
    // Package-relative module path and the name it exports the spec under, for the generated import.
    readonly module: string;
    readonly name: string;
}

// Every document the registry lists, beside the module and name it imports it under (the registry lists
// them in the order of the definitions): the generated checks import each by that name. Two documents at one address
// would be one file read two ways.
const locate = async (documents: readonly Definition[]): Promise<Located[]> => {
    const registry = (await import(pathToFileURL(REGISTRY_FILE).href)) as { stateDocuments: () => readonly DocumentSpec[] };
    const listed = registry.stateDocuments();
    if (listed.length !== documents.length) {
        throw new Error(`the registry lists ${listed.length} documents where the source defines ${documents.length}`);
    }
    const located = listed.map((spec, index) => ({ spec, module: documents[index]?.module ?? "", name: documents[index]?.name ?? "" }));
    const keys = located.map(({ spec }) => documentKey(spec));
    const doubled = keys.filter((key, index) => keys.indexOf(key) !== index);
    if (doubled.length > 0) {
        throw new Error(`two documents are declared at one address: ${[...new Set(doubled)].join(", ")}`);
    }
    return located;
};

// A field whose schema accepts anything (`z.unknown()`, `z.any()`) says so, so it freezes as `unknown`, which a later
// narrowing fails, rather than as the `any` an unrepresentable type (a transform, a custom check) freezes as.
const markAnything = (context: { zodSchema: unknown; jsonSchema: Record<string, unknown> }): void => {
    const kind = (context.zodSchema as { _zod?: { def?: { type?: unknown } } })._zod?.def?.type;
    if (kind === "unknown" || kind === "any") {
        context.jsonSchema[ANYTHING] = true;
    }
};

const shapeOf = (schema: unknown): string => {
    try {
        return typeFromSchema(z.toJSONSchema(schema as z.ZodType, { io: "input", unrepresentable: "any", override: markAnything }));
    } catch {
        // allow(silent-catch): a schema JSON Schema cannot spell freezes as unknown, which every later shape fits
        return "unknown";
    }
};

const append = (shapes: Shapes, key: string, shape: FrozenShape): void => {
    const known = shapes[key] ?? [];
    if (!known.some((frozen) => frozen.type === shape.type)) {
        shapes[key] = [...known, shape];
    }
};

// Every release that carried the contract lock, oldest first, contributing the output shape it recorded for each
// document whose schema the contract exports: exactly what that release wrote to disk.
const seed = async (shapes: Shapes, located: readonly Located[]): Promise<void> => {
    const { lockedSchemas } = await import("@intentic/sandbox-contract/state/contract-lock");
    const names = new Map<unknown, string>([...(await lockedSchemas())].map(([name, schema]) => [schema, name]));
    const tags = (git("tag", "--sort=creatordate") ?? "").split("\n").filter((tag) => tag !== "");
    const locks = lockPaths();
    for (const tag of tags) {
        const text = locks.map((path) => git("show", `${tag}:${path}`)).find((found) => found !== undefined);
        if (text === undefined) {
            continue;
        }
        const lock = JSON.parse(text) as Record<string, unknown>;
        for (const { spec } of located) {
            const name = names.get(spec.schema);
            if (name !== undefined && lock[name] !== undefined) {
                append(shapes, documentKey(spec), { type: typeFromSchema(lock[name]), since: tag });
            }
        }
    }
};

const aliasOf = (name: string, index: number): string => `${name.charAt(0).toUpperCase()}${name.slice(1)}${index}`;

const checksSource = (shapes: Shapes, located: readonly Located[]): string => {
    const byKey = new Map(located.map((entry) => [documentKey(entry.spec), entry]));
    const keys = Object.keys(shapes)
        .filter((key) => byKey.has(key))
        .toSorted();
    const imports = keys
        .map((key) => byKey.get(key))
        .filter((entry): entry is Located => entry !== undefined)
        .toSorted((a, b) => a.module.localeCompare(b.module) || a.name.localeCompare(b.name))
        .map(({ module, name }) => `import type { ${name} } from "../../${module.replace(/\.ts$/, ".js")}";`);
    const blocks: string[] = [];
    const checks: string[] = [];
    for (const key of keys) {
        const entry = byKey.get(key);
        if (entry === undefined) {
            continue;
        }
        blocks.push(`// ${key}`);
        (shapes[key] ?? []).forEach((shape, index, list) => {
            const horizon = conversionHorizon(entry.spec.horizon);
            if (beforeHorizon(list[index + 1], horizon)) {
                blocks.push(`// since ${shape.since}: before the horizon (${horizon}), not converted`);
                return;
            }
            const alias = aliasOf(entry.name, index);
            blocks.push(`// since ${shape.since}`, `type ${alias} = ${shape.type};`);
            checks.push(`Fits<Accepted<typeof ${entry.name}>, Converted<${alias}, typeof ${entry.name}>>`);
            checks.push(`Fits<never, VanishedKeys<${alias}, typeof ${entry.name}>>`);
        });
        checks.push(`Fits<never, ReusedKeys<typeof ${entry.name}>>`);
        blocks.push("");
    }
    return [
        "// Generated by src/store/shapes/write-state-shapes.ts --checks from state-shapes.json before every typecheck, and not",
        "// committed: every shape each stored document has had, and the checks that each still converts to what today's schema",
        "// accepts and loses no key it held. A failure below names the document and the property (or the vanished key's path)",
        "// that would strand an old file: add a conversion to its history (a `drop` or a `rename` for a key that left).",
        'import type { Accepted, Converted, Fits, ReusedKeys, VanishedKeys } from "../evolution/conversion-types.js";',
        ...imports,
        "",
        ...blocks,
        "export type StateShapeChecks = [",
        ...checks.map((check) => `    ${check},`),
        "];",
        "",
    ].join("\n");
};

const repoPath = (file: string): string => relative(REPO, file).split("\\").join("/");
const SHAPES_PATH = repoPath(SHAPES_FILE);
const DEFAULTS_PATH = repoPath(DEFAULTS_FILE);

// A type that never shipped needs an answer from every release. Resolve the paths in one git process; adjacent
// releases often contain exactly the same blob, and releases from before the record existed need no read at all. Each
// release names both records' blobs: the shapes' as `blob`, the defaults' as `defaults`.
type ReleaseBlob = Release & { blob?: string; defaults?: string };
const BLOB = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const withBlobs = (tags: readonly Release[]): ReleaseBlob[] | undefined => {
    const paths = tags.flatMap(({ tag }) => [`refs/tags/${tag}:${SHAPES_PATH}`, `refs/tags/${tag}:${DEFAULTS_PATH}`]);
    const answer = gitWithInput(["cat-file", "--batch-check=%(objectname)"], paths.join("\n") + (paths.length ? "\n" : ""));
    const lines = answer?.trimEnd().split("\n");
    if (lines === undefined || (paths.length > 0 && lines.length !== paths.length)) {
        return undefined;
    }
    // A path's blob, undefined for one the tag lacks, or "bad" for an answer that is neither.
    const blobAt = (index: number): string | undefined => {
        const line = lines[index] ?? "";
        return line === `${paths[index]} missing` ? undefined : BLOB.test(line) ? line : "bad";
    };
    const records: ReleaseBlob[] = [];
    for (const [index, tag] of tags.entries()) {
        const blob = blobAt(index * 2);
        const defaults = blobAt(index * 2 + 1);
        if (blob === "bad" || defaults === "bad") {
            return undefined;
        }
        const release: ReleaseBlob = { ...tag };
        if (blob !== undefined) {
            release.blob = blob;
        }
        if (defaults !== undefined) {
            release.defaults = defaults;
        }
        records.push(release);
    }
    return records;
};

// The UTC cut day and order both influence the stamp of a shape frozen before release stamps existed.
const releases = (): Release[] | undefined =>
    git("for-each-ref", "--sort=creatordate", "--format=%(refname:strip=2) %(creatordate:iso-strict)", "refs/tags")
        ?.split("\n")
        .map((line) => line.split(" "))
        .filter((parts): parts is [string, string] => parts.length === 2 && isRelease(parts[0] ?? ""))
        // A UTC day, the calendar a shape frozen before stamping by release is dated in (shape-releases.ts).
        .map(([tag, date]) => ({ tag, day: new Date(date).toISOString().slice(0, 10) }));

// The two records: each document's types, and what its keys read as when a file left them out.
interface Frozen {
    readonly types: Shapes;
    readonly defaults: Defaults;
}

interface FreezeInputs {
    // Each record's text as read, and what it holds.
    readonly texts: { readonly types: string; readonly defaults: string };
    readonly records: Frozen;
    // Each document's shape, and the values its top-level keys read as in a file that never wrote them.
    readonly current: { readonly types: ReadonlyMap<string, string>; readonly defaults: ReadonlyMap<string, AbsentKeys> };
}

const freezeRecord = async ({ texts, records: held, current }: FreezeInputs, previous?: string, seedDay?: string) => {
    const tags = releases();
    const records = tags === undefined ? undefined : withBlobs(tags);
    // Conversion to a type runs before this comparison. The only code acting on the resulting strings is freeze (with
    // the contract's release ordering, `isNewer`, it imports) and this writer. An unreadable stamp is a miss. Never
    // certify a run whose git reads failed.
    const sources = await Promise.all(
        [
            ...["write-state-shapes.ts", "shape-releases.ts", "freeze-inputs.ts", "default-releases.ts"].map((file) => join(SOURCE, "store/shapes", file)),
            fileURLToPath(import.meta.resolve("@intentic/sandbox-contract/state/versions")),
        ].map((file) => readFile(file, "utf8")),
    );
    // Both records' inputs in one stamp: a document's absent-key values sit beside its shape under a key no document
    // key can be (one holds no space).
    const stampedCurrent = new Map([...current.types, ...[...current.defaults].map(([key, keys]) => [`${key} defaults`, absentKeysText(keys)] as const)]);
    const stamp = records === undefined ? undefined : freezeStamp([texts.types, texts.defaults], stampedCurrent, records, sources);
    if (stamp !== undefined && previous === stamp) {
        return { frozen: held, stamp };
    }
    const byTag = new Map(records?.map((release) => [release.tag, release]));
    const blobs = new Map<string, string | undefined>();
    let complete = true;
    // One record as a release held it: its text read once per blob, undefined where the tag lacks it.
    const textAt = (tag: string, path: string, blob: (release: ReleaseBlob) => string | undefined): string | undefined => {
        const release = byTag.get(tag);
        const ref = records === undefined ? `refs/tags/${tag}:${path}` : release === undefined ? undefined : blob(release);
        if (ref !== undefined && !blobs.has(ref)) {
            const text = git("show", ref);
            complete &&= text !== undefined;
            blobs.set(ref, text);
        }
        return ref === undefined ? undefined : blobs.get(ref);
    };
    const typesAt = (tag: string): Shapes | undefined => {
        const text = textAt(tag, SHAPES_PATH, (release) => release.blob);
        return text === undefined ? undefined : (JSON.parse(text) as Shapes);
    };
    const defaultsAt = (tag: string): Defaults | undefined => {
        const text = textAt(tag, DEFAULTS_PATH, (release) => release.defaults);
        return text === undefined ? undefined : parseJsonWith(text, DefaultsSchema);
    };
    const frozen = {
        types: freeze(held.types, current.types, tags ?? [], typesAt),
        defaults: freezeDefaults(held.defaults, current.defaults, tags ?? [], defaultsAt, seedDay),
    };
    return { frozen, stamp: complete ? stamp : undefined };
};

const { values } = parseArgs({
    options: {
        seed: { type: "boolean", default: false },
        "seed-defaults": { type: "boolean", default: false },
        freeze: { type: "boolean", default: false },
        checks: { type: "boolean", default: false },
    },
});
// The fixer's run, when no mode is named: it is the one that records.
const freezing = values.freeze || !values.checks;

const modules = await stateModules(SOURCE);
const located = await locate(modules.documents);
const record = (await readTextIfExists(SHAPES_FILE)) ?? "";
const defaultsRecord = (await readTextIfExists(DEFAULTS_FILE)) ?? "";
const priorChecks = await readTextIfExists(CHECKS_FILE);
const priorStamp = priorChecks?.split("\n", 2)[1];
let shapes = parseJsonOr(record, {}) as Shapes;
// A record that is there and does not read is refused rather than begun again: begun again, every released value on it
// would be lost, and with it the check of each.
const readDefaults = parseJsonWith(defaultsRecord, DefaultsSchema);
if (defaultsRecord !== "" && readDefaults === undefined) {
    throw new Error(`${DEFAULTS_PATH} does not read as a defaults record (store/shapes/default-releases.ts): restore it from git`);
}
let defaults: Defaults = readDefaults ?? {};
// A `--checks` run reads none of the freeze's inputs, so it keeps the stamp the last freeze left (freeze-inputs.ts).
let certified = priorStamp?.startsWith(FREEZE_STAMP) === true ? priorStamp : undefined;
const seeding = values.seed || values["seed-defaults"];
if (freezing) {
    if (values.seed) {
        await seed(shapes, located);
    }
    const current = {
        types: new Map(located.map(({ spec }) => [documentKey(spec), shapeOf(spec.schema)])),
        defaults: new Map(located.flatMap(({ spec }) => {
            const keys = absentKeys(spec);
            return keys === undefined ? [] : [[documentKey(spec), keys] as const];
        })),
    };
    // The day the defaults record begins, when this run begins it: what the tree holds now may already have shipped.
    const seedUtcDay = values["seed-defaults"] ? new Date().toISOString().slice(0, 10) : undefined;
    const result = await freezeRecord({ texts: { types: record, defaults: defaultsRecord }, records: { types: shapes, defaults }, current }, seeding ? undefined : priorStamp, seedUtcDay);
    ({ types: shapes, defaults } = result.frozen);
    certified = seeding ? undefined : result.stamp;
}
const sorted: Shapes = Object.fromEntries(Object.entries(shapes).toSorted(([a], [b]) => a.localeCompare(b)));
await mkdir(dirname(SHAPES_FILE), { recursive: true });
const frozenText = `${JSON.stringify(sorted, undefined, 2)}\n`;
if (freezing && frozenText !== record) {
    await writeFile(SHAPES_FILE, frozenText);
    certified = undefined;
}
const defaultsText = `${JSON.stringify(defaults, undefined, 2)}\n`;
if (freezing && defaultsText !== defaultsRecord) {
    await writeFile(DEFAULTS_FILE, defaultsText);
    certified = undefined;
}
const stamp = `${CONVERSION_CHECKS_STAMP}${await conversionChecksInputs(SOURCE, modules.documents, freezing ? frozenText : record)}`;
const checks = [stamp, ...(certified === undefined ? [] : [certified]), checksSource(sorted, located)].join("\n");
if (checks !== priorChecks) {
    await writeFile(CHECKS_FILE, checks);
}
// Every module bun loaded for this run, each package's manifest its imports resolved through, and what the run read as
// text. Beside the certificate, on the same terms: a run that wrote a record certifies nothing until the next one agrees.
const packageManifests = (files: readonly string[]): string[] => {
    const seen = new Set<string>();
    for (const file of files) {
        for (let dir = dirname(file); dir.startsWith(REPO) && !seen.has(dir); dir = dirname(dir)) {
            seen.add(dir);
        }
    }
    return [...seen].map((dir) => join(dir, "package.json")).filter((file) => existsSync(file));
};
if (freezing) {
    const loaded = Object.keys(createRequire(import.meta.url).cache).filter((file) => file.startsWith("/"));
    recordClosure(REPO, PACKAGE, certified === undefined ? undefined : [...loaded, ...packageManifests(loaded), SHAPES_FILE, DEFAULTS_FILE]);
}
const defaultCount = Object.values(defaults).reduce((sum, keys) => sum + Object.keys(keys).length, 0);
process.stdout.write(
    `${Object.values(sorted).reduce((sum, list) => sum + list.length, 0)} shapes across ${Object.keys(sorted).length} documents${ 
        freezing ? `; defaults for ${defaultCount} keys of ${Object.keys(defaults).length} documents; ${modules.documents.length} documents and ${modules.steps.length} steps in the registry\n` : "\n"}`,
);
