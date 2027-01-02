// The repository-side proof a speed claim rests on. This reads the scenario and budget conventions as source, rather than
// asking a claimant to repeat their paths correctly; statementFor then digests every dependency it returns.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { operations } from "../../perf/operations.mjs";
import { parsers } from "../../checks/lib/parsers.mjs";

const PERF = "_tools/perf";
const SCENARIOS = `${PERF}/src/instr/scenarios`;
const BASELINE = `${PERF}/baselines/instr.json`;
const BUDGETS = `${PERF}/src/instr/instr-budgets.ts`;

const parsed = (root, path) => {
    const loaded = parsers();
    if (loaded === undefined) {
        throw new Error("checking speed proof needs this checkout's node_modules: run `pnpm install`");
    }
    const { ts } = loaded;
    const text = readFileSync(join(root, path), "utf8");
    return { ts, source: ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true) };
};

const propertyName = (ts, node) => (ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined);

const strings = (ts, node) =>
    node.elements.map((element) => {
        if (!ts.isStringLiteral(element)) {
            throw new Error(`proof lists must contain string literals, not ${element.getText()}`);
        }
        return element.text;
    });

/** Scenario name → the root-relative production units it declares in `covers`. */
export const instructionCoverage = (root) => {
    const folder = join(root, SCENARIOS);
    if (!existsSync(folder)) {
        return new Map();
    }
    return new Map(
        readdirSync(folder)
            .filter((name) => name.endsWith(".ts"))
            .toSorted()
            .map((name) => {
                const path = `${SCENARIOS}/${name}`;
                const { ts, source } = parsed(root, path);
                let covers;
                const visit = (node) => {
                    if (ts.isPropertyAssignment(node) && propertyName(ts, node.name) === "covers") {
                        if (!ts.isArrayLiteralExpression(node.initializer)) {
                            throw new Error(`${path}: covers must be an array of unit names`);
                        }
                        covers = strings(ts, node.initializer);
                    }
                    ts.forEachChild(node, visit);
                };
                visit(source);
                if (covers === undefined || covers.length === 0) {
                    throw new Error(`${path}: a scenario must name at least one production unit in covers`);
                }
                return [name.slice(0, -".ts".length), covers];
            }),
    );
};

/** Scenarios named by a budget's `reads` or its `instructions("…")` shorthand. */
const budgeted = (root) => {
    if (!existsSync(join(root, BUDGETS))) {
        return new Set();
    }
    const { ts, source } = parsed(root, BUDGETS);
    const names = new Set();
    const visit = (node) => {
        if (
            ts.isPropertyAssignment(node) &&
            propertyName(ts, node.name) === "reads" &&
            ts.isArrayLiteralExpression(node.initializer) &&
            node.initializer.elements.every((element) => ts.isStringLiteral(element))
        ) {
            for (const name of strings(ts, node.initializer)) {
                names.add(name);
            }
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "instructions") {
            const [name] = node.arguments;
            if (name !== undefined && ts.isStringLiteral(name)) {
                names.add(name.text);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return names;
};

/** Value-only relative imports are inputs to the measurement too, so changing one reopens claims based on the scenario. */
const dependenciesOf = (root, scenario) => {
    const path = `${SCENARIOS}/${scenario}.ts`;
    const { ts, source } = parsed(root, path);
    const dependencies = [];
    const visit = (node) => {
        if (
            ts.isImportDeclaration(node) &&
            ts.isStringLiteral(node.moduleSpecifier) &&
            node.moduleSpecifier.text.startsWith(".") &&
            node.importClause?.isTypeOnly !== true
        ) {
            const dependency = normalize(join(dirname(path), node.moduleSpecifier.text)).replace(/\.js$/u, ".ts");
            if (existsSync(join(root, dependency))) {
                dependencies.push(dependency);
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return dependencies;
};

const isObject = (value) => value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

const fixedWork = (report) => {
    const heading = /^## Perf proof[ \t]*$/mu.exec(report);
    if (heading === null) {
        return {};
    }
    const section = report.slice(heading.index + heading[0].length).split(/^## /mu)[0];
    const block = /```json\s*\n([\s\S]*?)```/u.exec(section);
    if (block?.[1] === undefined) {
        throw new Error("## Perf proof needs a ```json block with a fixed object");
    }
    let proof;
    try {
        proof = JSON.parse(block[1]);
    } catch (error) {
        throw new Error(`## Perf proof is not valid JSON: ${error.message}`, { cause: error });
    }
    if (!isObject(proof) || Object.keys(proof).some((key) => key !== "fixed")) {
        throw new Error('## Perf proof has only {"fixed": {"<file>#<unit>": "why its work is small and fixed"}}');
    }
    const fixed = proof.fixed ?? {};
    if (!isObject(fixed)) {
        throw new Error("Perf proof's fixed value must be an object of unit names and reasons");
    }
    for (const [unit, reason] of Object.entries(fixed)) {
        if (String(reason) !== reason || reason.trim() === "") {
            throw new Error(`Perf proof's ${unit} needs a non-empty reason`);
        }
    }
    return fixed;
};

const sections = (report) => new Set([...report.matchAll(/^## ([^\n]+)$/gmu)].map((match) => match[1].trim()));

/**
 * Validates newly claimed package-relative units and returns the extra relies/pins their proof needs. A recorded count is
 * pinned by JSON path, not by the whole baseline file: re-recording another scenario does not reopen this claim.
 */
export const speedProof = ({ root, dir, criterion, units, available = units, report, verify }) => {
    const required = ["What it costs", "What was tried", "Not looked at"];
    if (["speed/best-known", "speed/optimal"].includes(criterion)) {
        required.push("Best known");
    }
    if (criterion === "speed/optimal") {
        required.push("Optimality proof");
    }
    const headings = sections(report);
    const problems = required.filter((name) => !headings.has(name)).map((name) => `the report needs a ## ${name} section`);
    const fixed = fixedWork(report);
    const coverage = instructionCoverage(root);
    const scenarios = new Map();
    const checks = operations(root).filter((op) => op.pkg === dir && op.covers.some((unit) => units.some((name) => unit === `${dir}/${name}`)));
    for (const unit of units) {
        const rootUnit = `${dir}/${unit}`;
        const measured = [...coverage].filter(([, covered]) => covered.includes(rootUnit)).map(([name]) => name);
        const checked = [...measured, ...checks.filter((op) => op.covers.includes(rootUnit)).map((op) => op.name)];
        if (fixed[unit] !== undefined && checked.length > 0) {
            problems.push(`${unit} is both covered by ${checked.join(", ")} and declared fixed; choose one`);
        } else if (fixed[unit] === undefined && checked.length === 0) {
            problems.push(
                `${unit} is not exercised by a scenario or operation's covers list; add coverage or a fixed-work reason under ## Perf proof`,
            );
        }
        for (const name of measured) {
            scenarios.set(name, true);
        }
    }
    for (const [unit] of Object.entries(fixed)) {
        if (!available.includes(unit)) {
            problems.push(`Perf proof names ${unit}, which is not a unit in ${dir}`);
        }
    }

    const baseline = existsSync(join(root, BASELINE)) ? JSON.parse(readFileSync(join(root, BASELINE), "utf8")) : { scenarios: {} };
    const budgets = budgeted(root);
    const relies = [];
    const pins = [];
    for (const op of checks) {
        if (!report.includes(op.name)) {
            problems.push(`the report must name its ${op.name} operation and give its measurement`);
        }
        relies.push(op.path, op.test, ...op.fixtures, "_tools/perf/operations.mjs");
    }
    for (const name of scenarios.keys()) {
        if (!report.includes(name)) {
            problems.push(`the report must name its ${name} scenario and give that scenario's measurement`);
        }
        relies.push(`${SCENARIOS}/${name}.ts`, ...dependenciesOf(root, name));
        const recorded = baseline.scenarios?.[name]?.instructions;
        if (Number.isFinite(recorded)) {
            pins.push(`${BASELINE}#scenarios.${name}.instructions`);
        } else if (budgets.has(name)) {
            relies.push(BUDGETS);
        } else {
            problems.push(`${name} has neither a recorded instructions count in ${BASELINE} nor a budget in ${BUDGETS}`);
        }
    }
    if (problems.length > 0) {
        throw new Error(`speed claim evidence is incomplete:\n- ${problems.join("\n- ")}`);
    }
    if (verify) {
        checks.forEach(verify);
    }
    return { relies: [...new Set(relies)].toSorted(), pins: [...new Set(pins)].toSorted() };
};
