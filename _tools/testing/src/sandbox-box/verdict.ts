// What a case claims and how a run is held to it. A claim that is not true yet says so, `today: "fails"`, and says why. The
// suite passes while it fails, and stops passing the day it holds: whoever fixed it then makes the line `today: "holds"`,
// and from there on it is a gate.

interface Claim {
    /** What has to be true while the fault is there, as a sentence. */
    readonly expect: string;
}

export type Check<Part extends string = string> = Claim &
    (
        | { readonly today: "holds" }
        | {
              readonly today: "fails";
              /** What makes it fail, for whoever reads the line without having seen the fault. */
              readonly because: string;
              /** The rebuilt parts of the daemon it holds with, and fails without: named by whoever builds one, once this passes with it on. */
              readonly holdsWith?: readonly Part[];
          }
    );

export interface Found {
    readonly held: boolean;
    /** What was seen, in a few words with its figures. */
    readonly saw: string;
    readonly figures?: Readonly<Record<string, number>>;
}

/**
 * `held`: as it should be, and as stated. `known`: fails as stated. `broke`: stated to hold, and does not. `fixed`: stated to
 * fail, and holds. The last two fail the suite.
 */
export type Verdict = "held" | "known" | "broke" | "fixed";

export interface Judged extends Found {
    readonly check: string;
    readonly expect: string;
    readonly verdict: Verdict;
}

const stated = (check: Check, on: ReadonlySet<string>): "holds" | "fails" =>
    check.today === "holds" || check.holdsWith?.some((part) => on.has(part)) === true ? "holds" : "fails";

const verdictOf = (held: boolean, statement: "holds" | "fails"): Verdict => {
    if (statement === "holds") {
        return held ? "held" : "broke";
    }
    return held ? "fixed" : "known";
};

export const judge = <Name extends string>(
    checks: Readonly<Record<Name, Check>>,
    found: Readonly<Record<Name, Found>>,
    on: ReadonlySet<string>,
): readonly Judged[] =>
    // SAFETY: the keys of a record typed by its names.
    (Object.keys(checks) as Name[]).map((name) => ({
        ...found[name],
        check: name,
        expect: checks[name].expect,
        verdict: verdictOf(found[name].held, stated(checks[name], on)),
    }));

const FAILING: ReadonlySet<Verdict> = new Set(["broke", "fixed"]);

export const passes = (judged: readonly Judged[]): boolean => !judged.some(({ verdict }) => FAILING.has(verdict));

const MARK: Readonly<Record<Verdict, string>> = { held: "✓", known: "~", broke: "✗", fixed: "!" };

const worst = (judged: readonly Judged[]): Verdict =>
    (["broke", "fixed", "known"] as const).find((verdict) => judged.some((one) => one.verdict === verdict)) ?? "held";

/** One case in one line: its worst news first, then the rest. */
export const lineOf = (
    { name, breaks }: { readonly name: string; readonly breaks: string },
    judged: readonly Judged[],
    on: ReadonlySet<string>,
): string => {
    const flip = on.size === 0 ? 'make its line today: "holds"' : `make its line today: "holds", or name the one of ${[...on].join(", ")} it takes in its holdsWith`;
    const said = (verdict: Verdict, words: string): readonly string[] =>
        judged.filter((one) => one.verdict === verdict).map((one) => `${words}${one.expect} (${one.saw})`);
    const parts = [...said("broke", "NO LONGER: "), ...said("fixed", `NOW HOLDS, so ${flip}: `), ...said("known", "not yet: "), ...said("held", "")];
    return `${MARK[worst(judged)]} ${name}, ${breaks}. ${parts.join("; ")}`;
};
