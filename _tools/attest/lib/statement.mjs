// A claim about a package's code, as an in-toto statement holding a SCAI report: which units it is about, by digest;
// what it claims; under which conditions; and the evidence. https://github.com/in-toto/attestation, spec/predicates/scai.md
// Nothing here is signed: the commit that holds a statement says who made it.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { digestAt, packageUnits } from "./units.mjs";

const STATEMENT = "https://in-toto.io/Statement/v1";
const SCAI = "https://in-toto.io/attestation/scai/v0.3";
/** Where a package keeps its claims, beside its code. */
export const FOLDER = "attested";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export const criteria = JSON.parse(readFileSync(join(import.meta.dirname, "../criteria.json"), "utf8"));

/** `criterion` and every one it implies, itself first. */
export const impliedBy = (criterion) => [criterion, ...(criteria[criterion]?.implies ?? []).flatMap(impliedBy)];

const criterionDigest = (criterion) => ({ sha256: sha256(criteria[criterion]?.description ?? "") });

// `<file>#<key>`: a settings value (`key=value` or `key: value`), or a dotted path through a JSON file. JSON paths let a
// speed claim pin one scenario's count instead of going stale whenever an unrelated scenario is re-recorded.
const pinAt = (root, reference) => {
    const [path, key] = reference.split("#");
    if (path.endsWith(".json") && existsSync(join(root, path))) {
        const value = key.split(".").reduce((at, part) => at?.[part], JSON.parse(readFileSync(join(root, path), "utf8")));
        if (value === undefined) {
            return undefined;
        }
        const encoded = JSON.stringify(value);
        return encoded.startsWith('"') ? value : encoded;
    }
    const line = existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
              .split("\n")
              .find(
                  (each) =>
                      each.trim().replace(/^["']/u, "").startsWith(key) && /^["']?\s*[:=]/u.test(each.trim().replace(/^["']/u, "").slice(key.length)),
              )
        : undefined;
    return line === undefined
        ? undefined
        : line
              .slice(line.indexOf(key) + key.length)
              .replace(/^["']?\s*[:=]\s*/u, "")
              .replace(/\s+#.*$/u, "")
              .trim();
};

const same = (a, b) => a !== undefined && b !== undefined && Object.keys(a).some((algorithm) => a[algorithm] === b[algorithm]);

export const fileOf = (dir, criterion) => `${dir}/${FOLDER}/${criterion.replaceAll("/", "-")}.json`;

/** Every statement the package at `dir` holds, as `{ path, statement }`. */
export const statementsOf = (root, dir) => {
    const folder = join(root, dir, FOLDER);
    return existsSync(folder)
        ? readdirSync(folder)
              .filter((name) => name.endsWith(".json"))
              .toSorted()
              .map((name) => ({ path: `${dir}/${FOLDER}/${name}`, statement: JSON.parse(readFileSync(join(folder, name), "utf8")) }))
        : [];
};

/** A statement that `criterion` holds for `subject`. `relies` and `pins` name what else has to stay as it is. */
export const statementFor = ({ root, dir, criterion, subject, relies, pins, evidence, by, at }) => ({
    _type: STATEMENT,
    subject: subject.toSorted((a, b) => a.name.localeCompare(b.name)),
    predicateType: SCAI,
    predicate: {
        attributes: [
            {
                attribute: criterion,
                conditions: {
                    criterion: criterionDigest(criterion),
                    ...(relies.length > 0 ? { relies: relies.map((name) => ({ name, digest: required(digestAt(root, name), name) })) } : {}),
                    ...(pins.length > 0 ? { pins: Object.fromEntries(pins.map((pin) => [pin, required(pinAt(root, pin), pin)])) } : {}),
                },
                evidence: {
                    name: evidence,
                    digest: { sha256: sha256(readFileSync(join(root, dir, FOLDER, evidence))) },
                    mediaType: "text/markdown",
                    annotations: { by, at },
                },
            },
        ],
    },
});

const required = (value, name) => {
    if (value === undefined) {
        throw new Error(`there is no ${name}`);
    }
    return value;
};

export const subjectOf = (unit) => ({ name: unit.name, digest: { tokenSha256: unit.digest } });

// Blood calls no Rust and TypeScript neither, so twins in one package that share their names do not rest on each other.
const languageOf = (unit) => /\.(blood|rs|kt)(?:#|$)/u.exec(unit)?.[1] ?? "script";

const lastName = (unit) => unit.split("#").at(-1).replace(/~\d+$/u, "").split(/[.:]+/u).at(-1);

// What is no longer as the claim found it, for every unit at once: the criterion's own words, a pinned version, a whole
// file relied on, the evidence.
const movedForAll = (root, dir, { attribute, conditions = {}, evidence }) => {
    const report = join(root, dir, FOLDER, evidence?.name ?? "");
    return [
        same(conditions.criterion, criteria[attribute] && criterionDigest(attribute)) ? undefined : `${attribute} now asks something else`,
        ...Object.entries(conditions.pins ?? {}).map(([pin, value]) =>
            pinAt(root, pin) === value ? undefined : `${pin} was ${value}, is ${pinAt(root, pin) ?? "gone"}`,
        ),
        ...(conditions.relies ?? [])
            .filter(({ name }) => !name.includes("#"))
            .map(({ name, digest }) => (same(digest, digestAt(root, name)) ? undefined : `${name} changed`)),
        evidence !== undefined && existsSync(report) && same(evidence.digest, { sha256: sha256(readFileSync(report)) })
            ? undefined
            : `the evidence ${basename(report)} is not the one the claim names`,
    ].filter((reason) => reason !== undefined);
};

/**
 * What still holds of `statement`, asked of the package's `units` as they are now. A unit whose code changed is
 * `changed`. One that is itself the same, but names one that changed or rests on something that did, is to be read
 * again: `recheck`. Only those directly on a change are; what rests on them waits until they were read. A name is looked
 * for in its own language, unless the claim itself says it relies on it.
 */
export const judge = (root, dir, statement, units = packageUnits(root, dir)) => {
    const byName = new Map(units.map((unit) => [unit.name, unit]));
    const byDigest = new Map(units.map((unit) => [unit.digest, unit]));
    const [attribute] = statement.predicate.attributes;
    const moved = movedForAll(root, dir, attribute);
    const found = statement.subject.map(({ name, digest }) => {
        const unit = byName.get(name)?.digest === digest.tokenSha256 ? byName.get(name) : byDigest.get(digest.tokenSha256);
        return { name, unit, state: unit === undefined ? (byName.has(name) ? "changed" : "gone") : "holds" };
    });
    const lost = found.filter(({ unit }) => unit === undefined).map(({ name }) => name);
    const reliedOn = (attribute.conditions?.relies ?? [])
        .filter(({ name, digest }) => name.includes("#") && !same(digest, digestAt(root, name)))
        .map(({ name }) => name);
    return {
        criterion: attribute.attribute,
        moved,
        units: found.map((each) => {
            if (each.unit === undefined) {
                return each;
            }
            const near = [...lost.filter((name) => languageOf(name) === languageOf(each.unit.name)), ...reliedOn];
            const why = [...moved, ...near.filter((name) => each.unit.words.has(lastName(name))).map((name) => `rests on ${name}`)];
            return why.length === 0 ? each : { ...each, state: "recheck", why };
        }),
    };
};
