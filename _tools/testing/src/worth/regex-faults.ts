// Ways to break a regular expression's source, each still a valid one: an anchor dropped, a character class that lets in
// what it kept out or loses one of its members, a flag dropped. A pattern is where escapers, parsers and guards keep
// their rules, and none of that shows up in the operators around it: before these, the check scored the test that
// `escapeHtml` replaces all five active characters as one that notices nothing (2026-12-31).

export interface RegexFault {
    readonly text: string;
    readonly kind: string;
}

// Members a class loses one at a time; past this many they are a table, and three say whether it is tested.
const MEMBERS = 8;

interface CharClass {
    readonly start: number;
    readonly end: number;
    readonly negated: boolean;
    /** Each member as a slice of the source: a character, an escape or a range. */
    readonly members: readonly (readonly [number, number])[];
}

const atomEnd = (source: string, at: number): number => {
    if (source[at] !== "\\") {
        return at + 1;
    }
    const long = /^\\(?:u\{[^}]*\}|u[\da-fA-F]{4}|x[\da-fA-F]{2}|[pP]\{[^}]*\}|c[A-Za-z]|k<[^>]*>)/u.exec(source.slice(at));
    return at + (long === null ? 2 : long[0].length);
};

const classAt = (source: string, start: number): CharClass | undefined => {
    const negated = source[start + 1] === "^";
    const members: [number, number][] = [];
    let at = start + (negated ? 2 : 1);
    while (at < source.length && source[at] !== "]") {
        const from = at;
        at = atomEnd(source, at);
        if (source[at] === "-" && at + 1 < source.length && source[at + 1] !== "]") {
            at = atomEnd(source, at + 1);
        }
        members.push([from, at]);
    }
    return at >= source.length ? undefined : { start, end: at + 1, negated, members };
};

/** `literal` is a regular expression as written: `/source/flags`. */
export const regexFaults = (literal: string): RegexFault[] => {
    const close = literal.lastIndexOf("/");
    const [source, flags] = [literal.slice(1, close), literal.slice(close + 1)];
    const found: RegexFault[] = [];
    const add = (changed: string, kind: string, changedFlags = flags): void => {
        try {
            // Only a pattern the engine takes: one it refuses breaks the file's loading, which any test notices. An empty
            // one would read as a comment.
            if (changed !== "" && String(new RegExp(changed, changedFlags)) !== literal) {
                found.push({ text: `/${changed}/${changedFlags}`, kind });
            }
        } catch {
            // not a pattern
        }
    };
    const without = (from: number, to: number): string => source.slice(0, from) + source.slice(to);
    for (let at = 0; at < source.length;) {
        const char = source[at];
        if (char === "[") {
            const set = classAt(source, at);
            // A class of sets (the v flag) nests; it is left alone.
            if (set === undefined || flags.includes("v")) {
                return found;
            }
            add(set.negated ? without(at + 1, at + 2) : `${source.slice(0, at + 1)}^${source.slice(at + 1)}`, "character class inverted");
            if (set.members.length > 1) {
                for (const [from, to] of set.members.slice(0, MEMBERS)) {
                    add(without(from, to), `character class without ${source.slice(from, to)}`);
                }
            }
            at = set.end;
        } else {
            if (char === "^" || char === "$") {
                add(without(at, at + 1), `anchor ${char} dropped`);
            }
            at = atomEnd(source, at);
        }
    }
    for (const flag of flags.replaceAll(/[duv]/gu, "")) {
        add(source, `flag ${flag} dropped`, flags.replace(flag, ""));
    }
    return found;
};
