import type { Fault } from "./faults.ts";
import { caseId, type Measured, type Tried } from "./measure.ts";

// WHAT EACH TEST IS FOR, from what it noticed and what the record of past runs says it caught. A suggestion to delete is
// made only for a case that others already stand behind in full, and it stays a suggestion.

/** What the record of runs says about one case (episodes.ts). */
export interface Past {
    readonly caught: number;
    readonly falseAlarms: number;
    readonly flakes: number;
}

export type Verdict =
    /** Something breaks that no other test notices. */
    | "only one"
    /** It failed for a real fault once, whatever else would have. */
    | "has caught"
    /** Its subject is one a missed fault is dearest in: access, money, someone's data. */
    | "guards"
    /** Others notice all it does, and it was kept to stand in for the ones that were not. */
    | "kept"
    /** Every fault it notices is noticed by a test that is kept. */
    | "covered by others"
    /** It passed whatever was broken in the code it runs. */
    | "notices nothing"
    /** It also loads code nobody asked about, where it may be the only one. */
    | "reaches further"
    /** Time ran out before every fault it could notice was tried. */
    | "not finished";

export interface Row {
    readonly id: string;
    readonly file: string;
    readonly name: string;
    readonly ms: number;
    /** How many faults it notices, and how many of them nobody else does. */
    readonly notices: number;
    readonly alone: number;
    readonly past?: Past | undefined;
    readonly verdict: Verdict;
    /** For one covered by others: who notices what it does. */
    readonly by: readonly string[];
}

// By the words of a test's path and title. Broad on purpose: a test kept for nothing costs its run time.
const DEAR = [
    /auth|secret|token|crypt|credential|password|passkey|login|session|signed|signature|certificate|acme|csr|ssh|tls/iu,
    /permission|grant|access|allow|den(?:y|ied)|refus|forbid|polic|guard|fence|jail|sandbox|contain|outside|trust|symlink|travers/iu,
    /escape|sanitiz|neutrali|inject|xss|forg|spoof|redact|privacy|evidence/iu,
    /billing|payment|invoice|charge|refund|price|stripe|subscription|quota/iu,
    /backup|restore|migrat|delete|remov|trash|purge|prune|wipe|overwrit|rollback|data.?loss|corrupt/iu,
];

const isDear = (id: string): boolean => DEAR.some((words) => words.test(id));

// Every case standing behind a fault. A file that fell over whole stands behind it with each of its cases: any one that
// is left still fails to load.
const casesBehind = ({ noticed }: Tried, casesOf: ReadonlyMap<string, readonly string[]>): string[] => [
    ...new Set(noticed.flatMap((noticer) => casesOf.get(noticer) ?? [noticer])),
];

interface Standing {
    readonly fault: Fault;
    readonly own: readonly string[];
    readonly others: readonly string[];
}

// The fewest cases that still notice everything, starting from the ones that stay whatever happens. Ties go to the
// quicker case, then to the name, so the same measurement always keeps the same ones.
const keptAmong = (standing: readonly Standing[], start: ReadonlySet<string>, ms: ReadonlyMap<string, number>): Set<string> => {
    const kept = new Set(start);
    let open = standing.filter(({ own, others }) => others.length === 0 && !own.some((id) => kept.has(id)));
    while (open.length > 0) {
        const counts = new Map<string, number>();
        for (const id of open.flatMap(({ own }) => own)) {
            counts.set(id, (counts.get(id) ?? 0) + 1);
        }
        const [best] = [...counts].toSorted(([a, many], [b, more]) => more - many || (ms.get(a) ?? 0) - (ms.get(b) ?? 0) || (a < b ? -1 : 1));
        if (best === undefined) {
            break;
        }
        kept.add(best[0]);
        open = open.filter(({ own }) => !own.includes(best[0]));
    }
    return kept;
};

export const verdictsOf = (
    measured: Measured,
    options: { past: ReadonlyMap<string, Past>; reaches: (file: string) => boolean; open: (file: string) => boolean },
): Row[] => {
    const own = measured.tests.filter((test) => test.own);
    const cases = own.flatMap(({ file, cases: passing }) =>
        Object.entries(passing).map(([name, ms]) => ({ id: caseId(file, name), file, name, ms })),
    );
    const casesOf = new Map([...Map.groupBy(cases, ({ file }) => file)].map(([file, found]) => [file, found.map(({ id }) => id)]));
    const known = new Set(cases.map(({ id }) => id));
    const standing = measured.tried.map((tried): Standing => {
        const behind = casesBehind(tried, casesOf);
        return { fault: tried.fault, own: behind.filter((id) => known.has(id)), others: behind.filter((id) => !known.has(id)) };
    });
    const noticedBy = new Map<string, Standing[]>();
    for (const each of standing) {
        for (const id of each.own) {
            (noticedBy.get(id) ?? noticedBy.set(id, []).get(id))?.push(each);
        }
    }
    const aloneOf = (id: string): number => (noticedBy.get(id) ?? []).filter((each) => each.own.length === 1 && each.others.length === 0).length;
    const stays = new Set(
        cases
            .filter(
                ({ id, file }) =>
                    aloneOf(id) > 0 || (options.past.get(id)?.caught ?? 0) > 0 || isDear(id) || options.reaches(file) || options.open(file),
            )
            .map(({ id }) => id),
    );
    const kept = keptAmong(standing, stays, new Map(cases.map(({ id, ms }) => [id, ms])));
    const verdictOf = (id: string, file: string): Verdict => {
        if (aloneOf(id) > 0) {
            return "only one";
        }
        if ((options.past.get(id)?.caught ?? 0) > 0) {
            return "has caught";
        }
        if (isDear(id)) {
            return "guards";
        }
        if (options.open(file)) {
            return "not finished";
        }
        if (options.reaches(file)) {
            return "reaches further";
        }
        return !noticedBy.has(id) ? "notices nothing" : kept.has(id) ? "kept" : "covered by others";
    };
    return cases
        .map(({ id, file, name, ms }): Row => {
            const verdict = verdictOf(id, file);
            const behind = (noticedBy.get(id) ?? []).flatMap((each) => [...each.own.filter((other) => kept.has(other)), ...each.others].slice(0, 1));
            return {
                id,
                file,
                name,
                ms,
                notices: noticedBy.get(id)?.length ?? 0,
                alone: aloneOf(id),
                past: options.past.get(id),
                verdict,
                by: verdict === "covered by others" ? [...new Set(behind)] : [],
            };
        })
        .toSorted((a, b) => (a.id < b.id ? -1 : 1));
};
