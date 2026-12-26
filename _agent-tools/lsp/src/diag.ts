import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { plural } from "@intentic/base/format";
import { checkLoose, type RunLimits } from "./checker.js";
import { asksOf, type ProjectAsk, type ProjectReport, reportOn } from "./client.js";
import { projectsOfPackage } from "./project.js";
import type { Diagnostic } from "./report.js";

// `lsp diag`: the projects that answer for the files asked about, each checked whole, and what they said as lines an
// agent reads.

// A file with types to check; a manifest or a tsconfig is named for the project it configures.
const CODE = /\.([cm]?[jt]sx?|vue)$/u;
const TYPED = /\.[cm]?tsx?$/u;

// How many errors outside the files asked about are written out; past them, their number.
const ELSEWHERE_SHOWN = 30;

const diagnosticLine = (d: Diagnostic): string => `${d.file}:${String(d.line)}:${String(d.column)}: ${d.category} TS${String(d.code)}: ${d.message}`;

const errorsIn = (found: readonly Diagnostic[]): number => found.filter((d) => d.category === "error").length;

export const reportLines = (report: ProjectReport): string[] => {
    const { project, asked } = report;
    const config = relative(process.cwd(), project.tsconfig) || project.tsconfig;
    const head = `lsp: ${project.name}`;
    if ("failure" in report) {
        return [`${head}: diagnostics unavailable (${config}): ${report.failure}`];
    }
    const { diagnostics, elsewhere } = report;
    const shown = elsewhere.slice(0, ELSEWHERE_SHOWN);
    const hidden = elsewhere.length - shown.length;
    const [own, other] = [errorsIn(diagnostics), errorsIn(elsewhere)];
    const verdict = own + other === 0 ? "no errors" : `${plural(own, "error")} in the files named, ${String(other)} in the rest of the project`;
    return [
        ...diagnostics.map(diagnosticLine),
        ...(shown.length === 0
            ? []
            : [
                  `${head}: in files you did not name:`,
                  ...shown.map(diagnosticLine),
                  ...(hidden === 0 ? [] : [`${head}: and ${String(hidden)} more there`]),
              ]),
        ...(report.syntaxOnly ? [`${head}: only syntax was checked: the checker stops at a syntax error before it looks at types`] : []),
        `${head}: ${config}, all ${plural(report.checked, "file")} checked for ${plural(asked.length, "file")} named: ${verdict} (${String(Math.round(report.ms / 1000))}s)`,
    ];
};

const namesOf = (files: readonly string[]): string => files.map((file) => relative(process.cwd(), file)).join(", ");

// Code asked about that no project answering for it compiles, one that gave no verdict aside.
const uncompiled = (reports: readonly ProjectReport[]): string[] => {
    const read = new Set(reports.flatMap((r) => ("failure" in r ? r.asked : r.asked.filter((file) => !r.notCompiled.includes(file)))));
    return [...new Set(reports.flatMap((r) => r.asked))].filter((file) => !read.has(file) && CODE.test(file) && existsSync(file));
};

// One project at a time: each is a run the heavy-command queue meters, and the machine is shared.
const answer = async (asks: readonly ProjectAsk[], limits: RunLimits, say: (line: string) => void): Promise<boolean> => {
    const reports: ProjectReport[] = [];
    for (const ask of asks) {
        const report = await reportOn(ask, { limits });
        reports.push(report);
        for (const line of reportLines(report)) {
            say(line);
        }
    }
    const unread = uncompiled(reports);
    if (unread.length > 0) {
        say(`lsp: compiled by no project above, so not checked: ${namesOf(unread)}`);
    }
    return reports.some((report) => "failure" in report);
};

/** Says what checking `files` found, project by project; true when one of them was not checked. */
export const diagnoseFiles = async (files: readonly string[], limits: RunLimits, say: (line: string) => void): Promise<boolean> => {
    const asks = asksOf(files);
    const asked = new Set(asks.flatMap((ask) => ask.files));
    const outside = files.map((file) => resolve(file)).filter((file) => !asked.has(file) && CODE.test(file) && existsSync(file));
    const loose = outside.filter((file) => TYPED.test(file));
    const unread = outside.filter((file) => !TYPED.test(file));
    let refused = await answer(asks, limits, say);
    if (unread.length > 0) {
        say(`lsp: under no tsconfig, so not checked: ${namesOf(unread)}`);
    }
    if (loose.length > 0) {
        const check = await checkLoose(loose, { limits });
        if ("failure" in check) {
            say(`lsp: diagnostics unavailable: ${check.failure}`);
            refused = true;
        } else {
            check.diagnostics.map(diagnosticLine).forEach(say);
            say(
                `lsp: ${plural(loose.length, "file")} under no tsconfig, checked against the compiler's defaults: ${check.diagnostics.length === 0 ? "no errors" : plural(errorsIn(check.diagnostics), "error")}`,
            );
        }
    }
    return refused;
};

/** The same for files of other packages, as the package at `dir` sees them; undefined when it has no project to check. */
export const diagnoseFrom = async (
    dir: string,
    files: readonly string[],
    limits: RunLimits,
    say: (line: string) => void,
): Promise<boolean | undefined> => {
    const projects = projectsOfPackage(resolve(dir));
    const named = files.map((file) => resolve(file));
    return projects.length === 0
        ? undefined
        : await answer(
              projects.map((project) => ({ project, files: named })),
              limits,
              say,
          );
};
