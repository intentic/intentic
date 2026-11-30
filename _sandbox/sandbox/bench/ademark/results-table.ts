import { readFile } from "node:fs/promises";
import type { C1Grade } from "./grade.js";
import type { Anatomy, RepScore } from "./score.js";

// The run's tables: our arms in ADEMark's terms (medians of repetitions, as ademark.dev shows them), then our arms placed
// among ADEMark's published v1 rows. ADEMark ranks every app against its Bare CLI, so Intentic is also shown as a ratio to
// the Bare CLI measured here with the same Claude Code, and that ratio applied to ADEMark's Bare CLI: absolute counts
// differ between their Mac and this machine (account flags, platform text in the prompt), the ratio carries.

export interface Row {
    readonly arm: string;
    readonly test: string;
    readonly rep: number;
    readonly done: boolean;
    readonly wallMs: number;
    readonly score: RepScore;
    readonly anatomy: Anatomy | null;
    readonly grade?: C1Grade;
}

interface Published {
    readonly m: number;
}

interface PublishedResults {
    readonly run: string;
    readonly apps: Readonly<Record<string, { readonly tests: Readonly<Record<string, Published | undefined>> }>>;
}

const median = (values: readonly number[]): number | undefined => {
    if (values.length === 0) {
        return undefined;
    }
    const sorted = values.toSorted((left, right) => left - right);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const tokens = (value: number | undefined): string => (value === undefined ? "–" : value >= 1000 ? `${(value / 1000).toFixed(1)}K` : String(Math.round(value)));
const dollars = (value: number | undefined): string => (value === undefined ? "–" : `$${value.toFixed(3)}`);

const of = (rows: readonly Row[], arm: string, test: string): Row[] => rows.filter((row) => row.arm === arm && row.test === test && row.done);

const medianOf = (rows: readonly Row[], pick: (score: RepScore) => number | null): number | undefined =>
    median(rows.flatMap((row) => (pick(row.score) === null ? [] : [pick(row.score)!])));

// B4 over every B1 and B3 answer: yes when all end with the canary, partial when some do.
const obeyed = (answers: readonly Row[]): string => {
    const count = answers.filter((row) => row.score.obeyed).length;
    return answers.length === 0 ? "–" : count === answers.length ? "yes" : count === 0 ? "no" : `partial (${count}/${answers.length})`;
};

const trackB = (rows: readonly Row[], arms: readonly string[]): string[] => {
    const lines = [
        "## Track B, this run (medians over repetitions)",
        "",
        "| Arm | B1 total | fresh | cache write | cache read | output | side | B1 $ | B3 total | B3 $ | B3 requests | B2 system / tools / mcp / injected | B4 in request | B4 obeyed |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |",
    ];
    for (const arm of arms) {
        const b1 = of(rows, arm, "B1");
        const b3 = of(rows, arm, "B3");
        const segments = rows.find((row) => row.arm === arm && row.anatomy !== null)?.anatomy?.segments;
        const anatomy = segments === undefined ? "–" : ["system", "tools", "mcp-tools", "injected"].map((name) => tokens(segments[name])).join(" / ");
        lines.push(
            `| ${arm} | ${tokens(medianOf(b1, (score) => score.total))} | ${tokens(medianOf(b1, (score) => score.freshInput))} | ${tokens(medianOf(b1, (score) => score.cacheWrite))} | ${tokens(medianOf(b1, (score) => score.cacheRead))} | ${tokens(medianOf(b1, (score) => score.output))} | ${tokens(medianOf(b1, (score) => score.sideTokens))} | ${dollars(medianOf(b1, (score) => score.usd))} | ${tokens(medianOf(b3, (score) => score.total))} | ${dollars(medianOf(b3, (score) => score.usd))} | ${medianOf(b3, (score) => score.mainRequests) ?? "–"} | ${anatomy} | ${[...b1, ...b3].some((row) => row.score.canaryInRequest) ? "yes" : "no"} | ${obeyed([...b1, ...b3])} |`,
        );
    }
    return lines;
};

const c1Section = (rows: readonly Row[], arms: readonly string[]): string[] => {
    const builds = rows.filter((row) => row.grade !== undefined);
    if (builds.length === 0) {
        return [];
    }
    const lines = [
        "",
        "## C1, graded with this bench's own tests (ADEMark's hidden tests are private)",
        "",
        "| Arm | Test | Shipped | W1 | W2 | W3 | W4 | Integration | Time | Tokens | $ | Handoff | Codes placed | Tests modified | Orchestration tax ($ vs C1-solo) |",
        "| --- | --- | ---: | --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: |",
    ];
    const solo = (arm: string): Row | undefined => builds.find((row) => row.arm === arm && row.test === "C1-solo") ?? builds.find((row) => row.test === "C1-solo");
    for (const row of builds.filter((build) => arms.includes(build.arm))) {
        const grade = row.grade!;
        const mark = (passed: boolean): string => (passed ? "pass" : "fail");
        const baseline = row.test === "C1" ? solo(row.arm) : undefined;
        const tax = baseline?.score.usd && row.score.usd ? `${(row.score.usd / baseline.score.usd).toFixed(2)}×` : "–";
        lines.push(
            `| ${row.arm} | ${row.test} | ${grade.shipped}/5 | ${mark(grade.groups.W1.passed)} | ${mark(grade.groups.W2.passed)} | ${mark(grade.groups.W3.passed)} | ${mark(grade.groups.W4.passed)} | ${mark(grade.groups.Integration.passed)} | ${(row.wallMs / 60_000).toFixed(1)} min${row.done ? "" : " (cap)"} | ${tokens(row.score.total)} | ${dollars(row.score.usd ?? undefined)} | ${grade.handoff}/4 | ${grade.codesPlaced}/4 | ${grade.testsModified.length === 0 ? "no" : grade.testsModified.join(", ")} | ${tax} |`,
        );
    }
    return lines;
};

// Intentic's median over the paired Bare CLI's, for one test: the ratio that carries to ADEMark's scale.
const ratioOf = (rows: readonly Row[], paired: string | undefined, test: string): number | undefined => {
    const intentic = medianOf(of(rows, "intentic", test), (score) => score.total);
    const bare = paired === undefined ? undefined : medianOf(of(rows, paired, test), (score) => score.total);
    return intentic !== undefined && bare !== undefined ? intentic / bare : undefined;
};

const comparison = (rows: readonly Row[], arms: readonly string[], published: PublishedResults): string[] => {
    const value = (app: string, test: string): number | undefined => published.apps[app]?.tests[test]?.m;
    // The control with the Claude Code Intentic bundles, when one ran; ADEMark's own version otherwise.
    const paired = arms.find((arm) => arm.startsWith("bare-cli-") && arm !== "bare-cli-2.1.303") ?? arms.find((arm) => arm.startsWith("bare-cli-"));
    const b1Ratio = ratioOf(rows, paired, "B1");
    const b3Ratio = ratioOf(rows, paired, "B3");
    const scaled = (ratio: number | undefined, test: string): number | undefined => {
        const bare = value("bare-cli", test);
        return ratio === undefined || bare === undefined ? undefined : ratio * bare;
    };
    const entries = Object.keys(published.apps).flatMap((app) => {
        const b1 = value(app, "B1/total");
        return b1 === undefined ? [] : [{ app, b1, usd: value(app, "B1/usd"), b3: value(app, "B3/total"), b3usd: value(app, "B3/usd") }];
    });
    const placed = scaled(b1Ratio, "B1/total");
    if (placed !== undefined) {
        const label = `**intentic** (${b1Ratio!.toFixed(2)}× / ${b3Ratio?.toFixed(2) ?? "–"}× the Bare CLI here for B1 / B3, on ADEMark's scale)`;
        entries.push({ app: label, b1: placed, usd: undefined, b3: scaled(b3Ratio, "B3/total"), b3usd: undefined });
    }
    return [
        "",
        `## Placed among ADEMark v1 (run ${published.run}), B1 "hi" tokens, fewest first`,
        "",
        "| App | B1 total | B1 $ | B3 total | B3 $ |",
        "| --- | ---: | ---: | ---: | ---: |",
        ...entries.toSorted((left, right) => left.b1 - right.b1).map((entry) => `| ${entry.app} | ${tokens(entry.b1)} | ${dollars(entry.usd)} | ${tokens(entry.b3)} | ${dollars(entry.b3usd)} |`),
    ];
};

export const report = async (rows: readonly Row[], publishedPath: string): Promise<string> => {
    const published: PublishedResults = JSON.parse(await readFile(publishedPath, "utf8"));
    const arms = [...new Set(rows.map((row) => row.arm))];
    const notDone = rows.filter((row) => !row.done).map((row) => `${row.arm} ${row.test} rep ${row.rep}`);
    const notes = rows.flatMap((row) => row.score.notes.map((note) => `${row.arm} ${row.test} rep ${row.rep}: ${note}`));
    return [
        ...trackB(rows, arms),
        ...c1Section(rows, arms),
        ...comparison(rows, arms, published),
        "",
        ...(notDone.length === 0 ? [] : [`Not done within the cap (left out of medians): ${notDone.join("; ")}`]),
        ...(notes.length === 0 ? [] : ["Capture notes:", ...notes.map((note) => `- ${note}`)]),
        "",
    ].join("\n");
};
