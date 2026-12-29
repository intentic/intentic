// MAY AN ENGINE THAT PASSED ITS CHECK BE PUBLISHED, by how fast it is? For browser-engine.yml, after compare.ts put the
// published engine (A) against the new one (B):
//
//   node scripts/speed/gate.ts <compare.ts's JSON> <the published engine's folder> [--accepted]
//
// On the same Chromium the difference is ours, and a slowdown the run proves stops it, unless it was chosen (`--accepted`,
// which is for whoever starts the workflow by hand to say): a patch may be worth its memory. Another Chromium has fixes for what
// sites can break in by, and is worth more than its speed: it is published with a warning. So is one that nothing could be
// said of, for want of an engine to compare it with or because the measuring broke.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { FIGURES, type FigureName } from "./figures.ts";
import { named, report, type Result } from "./report.ts";

/**
 * How much slower is worth stopping an engine for: all of the interval has to lie beyond it. It matters for the memory, the
 * one figure so steady that a run proves a percent of it. In nine rounds of an engine against a copy of itself the two were
 * 1.1% apart (standard deviation) and never more than 2.8%, so the mean of a dozen is up to 1% off. The margin is twice
 * that, for so little may come from where the compiler put the code alone. The times are far less steady (README.md), and
 * there it is the interval that decides.
 */
export const MARGIN = 0.02;

export interface Decision {
    readonly isHeld: boolean;
    readonly level: "error" | "warning" | "notice";
    readonly says: string;
}

export const decide = (isPublished: boolean, result: Pick<Result, "a" | "b" | "figures"> | undefined, isAccepted = false): Decision => {
    if (!isPublished) {
        return { isHeld: false, level: "notice", says: "No engine is published yet, so there is none to compare the speed of this one with." };
    }
    if (result === undefined) {
        return {
            isHeld: false,
            level: "warning",
            says: "Whether this engine is slower than the published one is not known, for the measuring broke. That holds nothing back.",
        };
    }
    const { a, b, figures } = result;
    const slower = (Object.keys(FIGURES) as FigureName[]).flatMap((name) => {
        const found = figures[name];
        return found !== undefined && found.low > MARGIN ? [named(name, found)] : [];
    });
    if (slower.length === 0) {
        return { isHeld: false, level: "notice", says: `No slowdown is proven against the published engine (Chromium ${a.chromium}).` };
    }
    const list = slower.join("; ");
    if (isAccepted) {
        return {
            isHeld: false,
            level: "warning",
            says: `This engine is slower than the published one, which was accepted, so it is published. ${list}`,
        };
    }
    return a.chromium === b.chromium
        ? {
              isHeld: true,
              level: "error",
              says: `This engine is slower than the published one on the same Chromium ${b.chromium}, so not by Chromium's doing, and is not published. ${list}`,
          }
        : {
              isHeld: false,
              level: "warning",
              says: `Chromium ${b.chromium} is slower than ${a.chromium}, which is published. It has security fixes, so it is published all the same. ${list}`,
          };
};

const main = ([json = "", published = "", accepted]: readonly string[]): void => {
    const result = existsSync(json) ? (JSON.parse(readFileSync(json, "utf8")) as Result) : undefined;
    const { isHeld, level, says } = decide(existsSync(published), result, accepted === "--accepted");
    console.log(`::${level}::${says}`);
    const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
    if (output !== undefined) {
        appendFileSync(output, `held=${isHeld}\n`);
    }
    if (summary !== undefined) {
        appendFileSync(summary, `### Speed\n\n${says}\n\n${result === undefined ? "" : report(result)}\n`);
    }
    process.exitCode = isHeld ? 1 : 0;
};

if (import.meta.main) {
    main(process.argv.slice(2));
}
