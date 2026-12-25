import { sandboxContract } from "@intentic/sandbox-contract";
import { SPEC_GROUPS } from "./groups.js";
import { SPEC_SHELVES } from "./shelves.js";
import { sandboxSpec, serializeSpec, type SandboxSpecDocument, type SpecOperation } from "./spec.js";

// Guards a generated document with no committed copy to diff (see spec.ts): total coverage, grouping, and determinism,
// all checked by walking the contract. A contract group with no entry in groups.ts is refused as firmly as an entry with
// no routes: the site builds one reference page per entry, so a group without one ships routes nobody can read and
// every link to them is a dead one.

/** Every `<group>.<route>` name the contract declares, read off the contract rather than from a list. */
const contractRoutes = (): { group: string; method: string; path: string }[] => {
    const found: { group: string; method: string; path: string }[] = [];
    for (const [group, procedures] of Object.entries(sandboxContract)) {
        if (procedures === null || typeof procedures !== "object") {
            continue;
        }
        for (const procedure of Object.values(procedures as Record<string, unknown>)) {
            const meta = (procedure as { "~orpc"?: { route?: { method?: string; path?: string } } })["~orpc"]?.route;
            if (meta?.method === undefined || meta.path === undefined) {
                continue;
            }
            found.push({ group, method: meta.method, path: meta.path });
        }
    }
    return found;
};

const operations = (spec: SandboxSpecDocument): { path: string; method: string; operation: SpecOperation }[] =>
    Object.entries(spec.paths).flatMap(([path, item]) => Object.entries(item).map(([method, operation]) => ({ path, method, operation })));

let spec: SandboxSpecDocument;
beforeAll(async () => {
    spec = await sandboxSpec();
});

it("is byte-identical across two runs, or every reference page would churn on every build", async () => {
    expect(serializeSpec(await sandboxSpec())).toBe(serializeSpec(spec));
});

it("documents every route the contract declares", () => {
    const documented = new Set(operations(spec).map((entry) => `${entry.method.toUpperCase()} ${entry.path}`));
    const missing = contractRoutes()
        .map((entry) => `${entry.method.toUpperCase()} ${entry.path}`)
        .filter((name) => !documented.has(name));
    expect(missing).toEqual([]);
});

it("files every operation under one group the document declares", () => {
    const declared = new Set(spec.tags.map((tag) => tag.name));
    const astray = operations(spec)
        .filter(({ operation: { tags = [] } }) => tags.length !== 1 || !declared.has(tags[0] ?? ""))
        .map((entry) => `${entry.method.toUpperCase()} ${entry.path}`);
    expect(astray).toEqual([]);
});

it("describes exactly the groups the contract has, each once", () => {
    const inContract = [...new Set(contractRoutes().map((entry) => entry.group))];
    expect(SPEC_GROUPS.map((group) => group.name).toSorted()).toEqual(inContract.toSorted());
});

it("keeps each shelf one unbroken run of the group order, none of them empty", () => {
    const runs = SPEC_GROUPS.map((group) => group.shelf).filter((shelf, index, all) => shelf !== all[index - 1]);
    expect(runs).toEqual(SPEC_SHELVES.map((shelf) => shelf.name));
});

it("carries no dialect banner on any schema node", () => {
    // Checked by value: not.toContain("$schema") fails because an extension manifest has a real field named $schema.
    expect(serializeSpec(spec)).not.toContain(`"$schema":"https://json-schema.org/`);
});

it("carries the path parameters its paths declare", () => {
    const missing = operations(spec).flatMap(({ path, method, operation }) => {
        const declared = new Set((operation.parameters ?? []).filter((parameter) => parameter.in === "path").map((parameter) => parameter.name));
        return [...path.matchAll(/\{([^}]+)\}/gu)].flatMap(([, name = ""]) =>
            declared.has(name) ? [] : [`${method} ${path} is missing path parameter ${name}`],
        );
    });
    expect(missing).toEqual([]);
});
