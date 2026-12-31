import type { Comparison } from "./compare.ts";
import type { Ending, Episode } from "./episodes.ts";
import type { Fault } from "./faults.ts";
import type { Measured, Tried } from "./measure.ts";
import type { Row, Verdict } from "./verdicts.ts";

// The pages this writes: what was measured in a few lines, then the lists someone acts on.

const cell = (text: string): string =>
    text
        .replaceAll("|", String.raw`\|`)
        .replaceAll("\n", " ")
        .trim();
const code = (text: string, most = 60): string => {
    const line = text.replaceAll(/\s+/gu, " ").trim();
    return `\`${cell(line.length > most ? `${line.slice(0, most - 1)}…` : line).replaceAll("`", "'")}\``;
};
// On a terminal nothing needs the bars a table does.
const plain = (text: string): string => code(text).replaceAll(String.raw`\|`, "|");
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string[] =>
    rows.length === 0
        ? ["None."]
        : [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((row) => `| ${row.join(" | ")} |`)];
const seconds = (ms: number): string => (ms < 100 ? "under 0.1 s" : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`);
const many = (count: number, one: string, more = `${one}s`): string => `${count.toLocaleString("en")} ${count === 1 ? one : more}`;
const place = ({ path, line }: Fault): string => `${path}:${String(line)}`;

const MOST_ROWS = 200;
const firstOf = <T>(rows: readonly T[]): { shown: readonly T[]; note: string[] } => ({
    shown: rows.slice(0, MOST_ROWS),
    note:
        rows.length > MOST_ROWS ? ["", `The first ${String(MOST_ROWS)} of ${String(rows.length)}; the JSON file beside this one has them all.`] : [],
});

const unnoticedRows = (tried: readonly Tried[]): string[] => {
    const { shown, note } = firstOf(tried);
    return [
        ...table(
            ["Where", "What was changed", "It read", "Tests asked"],
            shown.map(({ fault, asked, covering }) => [
                place(fault),
                cell(fault.kind),
                code(fault.was),
                asked === covering ? String(asked) : `${String(asked)} of ${String(covering)}`,
            ]),
        ),
        ...note,
    ];
};

export interface Page {
    /** What is said on the terminal. */
    readonly summary: readonly string[];
    readonly markdown: string;
}

const countsOf = (tried: readonly Tried[]): { noticed: Tried[]; unnoticed: Tried[]; neverRun: Tried[]; notReached: Tried[] } => ({
    noticed: tried.filter(({ noticed }) => noticed.length > 0),
    unnoticed: tried.filter(({ state, noticed }) => state === "tried" && noticed.length === 0),
    neverRun: tried.filter(({ state }) => state === "never run"),
    notReached: tried.filter(({ state }) => state === "not reached"),
});

const faultLine = (tried: readonly Tried[]): string => {
    const { noticed, unnoticed, neverRun, notReached } = countsOf(tried);
    const left =
        notReached.length === 0 ? "" : ` Time ran out before ${notReached.length.toLocaleString("en")} more: run it again and it goes on from here.`;
    return `${many(tried.length, "fault")}: ${noticed.length.toLocaleString("en")} noticed, ${unnoticed.length.toLocaleString("en")} not, ${neverRun.length.toLocaleString("en")} on lines no test runs.${left}`;
};

const unfitSection = ({ tests }: Measured): string[] => {
    const unfit = tests.filter((test) => test.own && test.unfit.length > 0);
    return unfit.length === 0
        ? []
        : [
              "",
              "## Not measured",
              "",
              "These fail in the closed room the check runs in even with nothing broken: they need the network, a service or a file outside it.",
              "",
              ...table(
                  ["Test file", "Cases"],
                  unfit.map(({ file, unfit: names }) => [cell(file), String(names.length)]),
              ),
          ];
};

// Said first where it is so: a room no test runs in would otherwise read as code no test notices.
const unfitLine = ({ tests }: Measured): string[] => {
    const own = tests.filter((test) => test.own);
    const unfit = own.filter((test) => Object.keys(test.cases).length === 0);
    return unfit.length === 0
        ? []
        : [`${String(unfit.length)} of ${many(own.length, "test file")} cannot run in the closed room, so nothing is known of them.`];
};

/** The page about the faults on changed lines: only what goes unnoticed matters there. */
export const changePage = (title: string, measured: Measured): Page => {
    const { unnoticed, neverRun } = countsOf(measured.tried);
    const summary = [
        ...unfitLine(measured),
        faultLine(measured.tried),
        ...unnoticed.slice(0, 20).map(({ fault }) => `  ${place(fault)}  ${fault.kind}: ${plain(fault.was)}`),
    ];
    const markdown = [
        `# ${title}`,
        "",
        faultLine(measured.tried),
        "",
        "## Nobody notices",
        "",
        ...unnoticedRows(unnoticed),
        "",
        "## No test runs the line",
        "",
        ...unnoticedRows(neverRun),
        ...unfitSection(measured),
        "",
    ];
    return { summary, markdown: markdown.join("\n") };
};

const pastText = ({ past }: Row): string =>
    past === undefined
        ? ""
        : [
              [past.caught, "caught"],
              [past.falseAlarms, "false alarm"],
              [past.flakes, "flaky"],
          ]
              .flatMap(([count, word]) => (count === 0 ? [] : [`${String(count)} ${String(word)}`]))
              .join(", ");

/** The page about tests: what each is for, and which others already stand behind. */
export const testsPage = (title: string, measured: Measured, rows: readonly Row[]): Page => {
    const by = Map.groupBy(rows, ({ verdict }) => verdict);
    const of = (verdict: Verdict): readonly Row[] => by.get(verdict) ?? [];
    const spare = of("covered by others");
    const idle = of("notices nothing");
    const { unnoticed } = countsOf(measured.tried);
    const time = (found: readonly Row[]): number => found.reduce((sum, { ms }) => sum + ms, 0);
    const summary = [
        ...unfitLine(measured),
        faultLine(measured.tried),
        `${many(rows.length, "test")}, ${seconds(time(rows))} of running: ${String(of("only one").length)} the only one to notice something, ${String(of("has caught").length)} more have caught a real fault, ` +
            `${String(of("guards").length)} more about access, money or data, ${String(of("kept").length)} more stand in for the rest.`,
        `${String(spare.length)} noticed only what others do too${spare.length === 0 ? "" : ` (${seconds(time(spare))}): read each before it goes, since these faults cannot imitate every mistake`}. ${String(idle.length)} noticed nothing and need a look.`,
        ...(of("reaches further").length === 0
            ? []
            : [
                  `${String(of("reaches further").length)} also load code outside what was asked, so nothing is said of them; ask about the whole package.`,
              ]),
        ...(of("not finished").length === 0 ? [] : [`${String(of("not finished").length)} are not judged yet, for want of time.`]),
    ];
    const kept = rows.filter(({ verdict }) => verdict !== "covered by others" && verdict !== "notices nothing");
    const spared = firstOf(spare);
    const others = firstOf(kept);
    const markdown = [
        `# ${title}`,
        "",
        ...summary.flatMap((line) => [line, ""]),
        "## Noticed only what others do too",
        "",
        "Of the faults tried, that is: small slips in the code. They cannot imitate a race, a hang, a cap that is ignored, or what a runtime or another program really does, and a test may be the only one that guards against such a mistake. Of the first 88 listed here (2026-12-31), at least 46 were. So for each, name the mistake it is there for and see whether a test that stays fails on it; delete it only then, and run `pnpm tests:worth --against` after.",
        "",
        ...table(
            ["Test", "Time", "Notices", "Record", "Noticed instead by"],
            spared.shown.map((row) => [cell(row.id), seconds(row.ms), String(row.notices), pastText(row), cell(row.by.slice(0, 2).join("; "))]),
        ),
        ...spared.note,
        "",
        "## Noticed nothing",
        "",
        "They passed whatever was broken. Some check a thing this does not break (a type, wording, a file on disk); the others check nothing.",
        "",
        ...table(
            ["Test", "Time", "Record"],
            firstOf(idle).shown.map((row) => [cell(row.id), seconds(row.ms), pastText(row)]),
        ),
        "",
        "## Nobody notices",
        "",
        "Broken this way, the code still passed every test that ran the line.",
        "",
        ...unnoticedRows(unnoticed),
        "",
        "## Staying",
        "",
        ...table(
            ["Test", "Why", "Time", "Notices", "Alone", "Record"],
            others.shown.map((row) => [cell(row.id), row.verdict, seconds(row.ms), String(row.notices), String(row.alone), pastText(row)]),
        ),
        ...others.note,
        ...unfitSection(measured),
        "",
    ];
    return { summary, markdown: markdown.join("\n") };
};

/** The page about a cleanup: what the old tests noticed that no test does now. */
export const comparisonPage = (title: string, compared: readonly Comparison[]): Page => {
    const lineOf = ({ dir, tests, unfit, noticedBefore, stillThere, lost, notReached, problem }: Comparison): string =>
        problem !== undefined
            ? `${dir}: not compared, ${problem}.`
            : `${dir}: ${many(tests.length, "test file")} changed or deleted, which noticed ${many(noticedBefore, "fault")}; ${String(stillThere)} of them can still happen, and ${String(lost.length)} would now go unnoticed.${
                  unfit.length === 0
                      ? ""
                      : ` ${many(unfit.length, "of those files does", "of those files do")} not run in full any more, so all it noticed is not known.`
              }${notReached === 0 ? "" : ` ${String(notReached)} not tried yet: run it again and it goes on from here.`}`;
    const summary = compared.flatMap((each) => [
        lineOf(each),
        ...each.lost.slice(0, 20).map(({ fault }) => `  ${place(fault)}  ${fault.kind}: ${plain(fault.was)}`),
    ]);
    const markdown = [
        `# ${title}`,
        ...compared.flatMap((each) => [
            "",
            lineOf(each),
            "",
            ...table(
                ["Nobody notices any more", "What was changed", "It read", "Noticed before by"],
                each.lost.map(({ fault, before }) => [place(fault), cell(fault.kind), code(fault.was), cell(before.slice(0, 2).join("; "))]),
            ),
            ...(each.unfit.length === 0
                ? []
                : ["", "Not known, since the old test does not run now:", "", ...each.unfit.map((line) => `- ${cell(line)}`)]),
        ]),
        "",
    ];
    return { summary, markdown: markdown.join("\n") };
};

const ORDER: readonly Ending[] = ["caught", "false alarm", "flaky", "both changed", "undone", "in the making", "unexplained"];
const day = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The page about past runs: what failures turned out to be. */
export const historyPage = (title: string, episodes: readonly Episode[], runs: string): Page => {
    const by = Map.groupBy(episodes, ({ ending }) => ending);
    const of = (ending: Ending): readonly Episode[] => by.get(ending) ?? [];
    const summary = [
        runs,
        `${many(episodes.length, "failure")} that a later run ended: ${ORDER.map((ending) => `${String(of(ending).length)} ${ending}`).join(", ")}.`,
    ];
    const worst = (ending: Ending): string[] =>
        table(
            ["Test", "Times", "Last"],
            [...Map.groupBy(of(ending), ({ dir, file, name }) => `${dir}/${file} > ${name}`)]
                .toSorted(([a, some], [b, more]) => more.length - some.length || (a < b ? -1 : 1))
                .slice(0, 50)
                .map(([id, found]) => [cell(id), String(found.length), day(Math.max(...found.map(({ failedAt }) => failedAt)))]),
        );
    // One that also fails with nothing changed may have passed again for no reason of the fix's.
    const flakes = Map.groupBy(of("flaky"), ({ dir, file, name }) => `${dir}/${file} > ${name}`);
    const doubt = (id: string): string => (flakes.has(id) ? ` (flaky ${many(flakes.get(id)?.length ?? 0, "time")} too)` : "");
    const markdown = [
        `# ${title}`,
        "",
        ...summary.flatMap((line) => [line, ""]),
        "## Caught",
        "",
        "The test failed, the code it loads was changed, and it passed without being touched.",
        "",
        ...table(
            ["When", "Test", "Fixed in", "Whose run"],
            of("caught")
                .toReversed()
                .slice(0, MOST_ROWS)
                .map(({ failedAt, dir, file, name, fixedIn, by: who }) => [
                    day(failedAt),
                    `${cell(`${dir}/${file} > ${name}`)}${doubt(`${dir}/${file} > ${name}`)}`,
                    cell(fixedIn.slice(0, 3).join(", ")),
                    cell(who),
                ]),
        ),
        "",
        "## False alarms",
        "",
        "Only the test was changed.",
        "",
        ...worst("false alarm"),
        "",
        "## Flaky",
        "",
        "Failed, then passed with nothing changed in its package or in what it loads.",
        "",
        ...worst("flaky"),
        "",
    ];
    return { summary, markdown: markdown.join("\n") };
};
