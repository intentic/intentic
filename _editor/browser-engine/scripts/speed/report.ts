// WHAT A RUN SAYS, to a person and to the workflow.
import { FIGURES, type FigureName } from "./figures.ts";
import type { Compared, Pair } from "./stats.ts";
import type { Side } from "./browser.ts";

/** A side, and which Chromium it is by its own word. */
export type Known = Side & { readonly chromium: string };

/** All of a run, as it is kept: what each round measured, so that anybody can work it out again, and what came of it. */
export interface Result {
    readonly a: Known;
    readonly b: Known;
    readonly minutes: number;
    /** The computer, and how much it had to do as the rounds began (the system's own count of the last minute). */
    readonly processors: string;
    readonly loads: readonly number[];
    readonly rounds: Partial<Record<FigureName, readonly Pair[]>>;
    readonly figures: Partial<Record<FigureName, Compared>>;
}

const percent = (part: number): string => `${part > 0 ? "+" : ""}${(part * 100).toFixed(1)}%`;
const figure = (value: number): string => (value < 100 ? value.toFixed(1) : value.toFixed(0));

export const named = (name: FigureName, { change, low, high }: Compared): string =>
    `${FIGURES[name].name}: ${percent(change)} (${percent(low)} to ${percent(high)})`;

/** The figures as a small table, and under it what they are of and how they are to be read. */
export const report = ({ a, b, figures, loads, minutes, processors }: Omit<Result, "rounds">): string => {
    const rows = (Object.keys(FIGURES) as FigureName[]).flatMap((name) => {
        const found = figures[name];
        if (found === undefined) {
            return [];
        }
        const { unit } = FIGURES[name];
        const cells = [
            FIGURES[name].name,
            `${figure(found.a)} ${unit}`.trim(),
            `${figure(found.b)} ${unit}`.trim(),
            percent(found.change),
            `${percent(found.low)} to ${percent(found.high)}`,
            found.verdict,
            `${(found.findable * 100).toFixed(1)}%`,
            found.rounds,
        ];
        return [`| ${cells.join(" | ")} |`];
    });
    const side = ({ chromium, engine, program, switches }: Known): string =>
        [`Chromium ${chromium} in ${engine} under ${program}`, ...switches.map((one) => `\`${one}\``)].join(" with ");
    return [
        "| | A | B | B is slower or larger by | 95% interval | Verdict | Finds | Rounds |",
        "|---|---:|---:|---:|---:|---|---:|---:|",
        ...rows,
        "",
        `A is ${side(a)}, B is ${side(b)}: ${minutes.toFixed(0)} minutes on ${processors}, with a load of ${Math.min(...loads).toFixed(1)} to ${Math.max(...loads).toFixed(1)}.`,
        "Each difference is the mean of those within the rounds (of their logarithms), and its interval Student's, of 95% for the whole table together.",
        "Finds: how large a difference has to be for a run like this one to see it four times in five.",
        "",
    ].join("\n");
};
