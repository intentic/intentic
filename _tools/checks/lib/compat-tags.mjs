/* COMPAT TAGS: a branch kept only for an older far end says which, and from what release it is dead.

   `// compat(daemon<1.260.0): why` on a fallback branch reads "this serves a daemon older than 1.260.0, the first
   release that has what the other branch needs". Once the daemon floor (peer-floors.mjs) is 1.260.0 or later, every
   daemon the editor still serves has it, so the branch is dead and compat-tags.mjs fails until it goes. The same in a
   block comment, a Vue template comment or a `#` comment. How a line is read is here, apart from the walk, so the
   check's test can pin it. */
import { allowedAt } from "./allow.mjs";
import { compareReleases, isRelease } from "./peer-floors.mjs";

// `compat(` … `):` on one line. A call such as Rust's `io.compat()` has no colon after its paren, so it is not a tag.
const TAG = /\bcompat\(([^()\n]*)\)(:?)([^\n]*)/gu;
const BODY = /^([a-z][a-z0-9-]*)<(\S+)$/u;

// What is wrong with each tag on `text`'s lines, against `floors` (peer id to its floor). Each finding is
// `{ line, tag, problem }`; a well-formed live tag is none.
export const tagFindings = (text, floors) => {
    const findings = [];
    for (const [index, line] of text.split("\n").entries()) {
        for (const [, body, colon, rest] of line.matchAll(TAG)) {
            if (colon !== ":") {
                continue;
            }
            const at = { line: index + 1, tag: `compat(${body})` };
            const parts = BODY.exec(body.trim());
            if (parts === null || !isRelease(parts[2])) {
                findings.push({ ...at, problem: `not a tag: write compat(<peer><<x.y.z>): <why>, the release that first has what the other branch needs` });
                continue;
            }
            const [, peer, version] = parts;
            const floor = floors.get(peer);
            if (floor === undefined) {
                findings.push({ ...at, problem: `names no peer with a floor (${[...floors.keys()].join(", ")}): a far end joins once it has one` });
            } else if (compareReleases(version, floor) <= 0) {
                findings.push({ ...at, problem: `dead: the ${peer} floor is ${floor}, so every ${peer} served has ${version}; delete this branch and keep the other` });
            } else if (rest.replace(/(?:\*\/|--!?>)\s*$/u, "").trim() === "") {
                findings.push({ ...at, problem: `says no why: name what the older ${peer} lacks after the colon` });
            }
        }
    }
    return findings;
};

// Every well-formed tag on `text`'s lines as `{ line, peer, version, why }` (1-based line), in order: what the floor
// planner (_tools/scripts/release/compat-floor-plan.mjs) lists. Malformed ones are tagFindings' to report.
export const compatTags = (text) => {
    const tags = [];
    for (const [index, line] of text.split("\n").entries()) {
        for (const [, body, colon, rest] of line.matchAll(TAG)) {
            const parts = colon === ":" ? BODY.exec(body.trim()) : null;
            if (parts !== null && isRelease(parts[2])) {
                tags.push({ line: index + 1, peer: parts[1], version: parts[2], why: rest.replace(/(?:\*\/|--!?>)\s*$/u, "").trim() });
            }
        }
    }
    return tags;
};

/* UNTAGGED FALLBACKS: a comment saying a branch is there for an older daemon, with no tag saying until when. A sandbox is
   its daemon here, so "an older sandbox" says the same. Only a comment on the branch's own line or in the comment block
   ending just above it counts: one on a declaration or a doc comment describes, it does not branch. "The old sandbox"
   is the one a switch left behind, not an earlier release, so a bare "old" counts only without "the". */
const SUBJECT = String.raw`(?:daemons?|sandbox(?:es)?)`;
const OLDER = new RegExp(
    String.raw`\b(?:older ${SUBJECT}|(?<!\bthe )old ${SUBJECT}|${SUBJECT} (?:that |which )?predates?|${SUBJECT} from before|${SUBJECT} older than)\b`,
    "iu",
);
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|<!--|\{\/\*)/u;
const TRAILING = /(?:\/\/|\/\*|<!--).*$/u;
// A line that branches: a statement that chooses, a fallback operator or a ternary, a caught failure, a route probe, or
// a Vue condition.
const BRANCH =
    /^\s*(?:\}\s*)?(?:if|else|switch|case|catch|try)\b|\?\?|\s\?\s|\|\||&&|\.catch\(|\b(?:supportsRoute|advertisesRoute)\(|\bv-(?:if|else-if|else|show)\b/u;

// The comment block around 0-based `at`, as [first, last] line indexes.
const blockAround = (lines, at) => {
    let first = at;
    let last = at;
    while (first > 0 && COMMENT_LINE.test(lines[first - 1])) {
        first -= 1;
    }
    while (last + 1 < lines.length && COMMENT_LINE.test(lines[last + 1])) {
        last += 1;
    }
    return [first, last];
};

// The 0-based line a comment on line `at` speaks for, with the lines of the comment that say it, or undefined when it says
// nothing of an older daemon.
const fallbackSaidAt = (lines, at) => {
    const line = lines[at];
    if (COMMENT_LINE.test(line)) {
        if (!OLDER.test(line)) {
            return undefined;
        }
        const [first, last] = blockAround(lines, at);
        return { branch: last + 1, comment: lines.slice(first, last + 1).join("\n") };
    }
    const trailing = TRAILING.exec(line)?.[0];
    return trailing !== undefined && OLDER.test(trailing) ? { branch: at, comment: trailing } : undefined;
};

/**
 * Each branch in `text` a comment says is there for an older daemon (on its line, or in the comment block just above it)
 * with no compat tag in that comment or on that line and no `allow(compat-untagged)`, as `{ line }` (1-based), in order.
 */
export const untaggedFallbacks = (text) => {
    const lines = text.split("\n");
    const found = new Set();
    for (const [at, line] of lines.entries()) {
        const said = line.includes("aemon") || /sandbox/iu.test(line) ? fallbackSaidAt(lines, at) : undefined;
        if (said === undefined || found.has(said.branch + 1)) {
            continue;
        }
        const code = (lines[said.branch] ?? "").replace(TRAILING, "");
        if (BRANCH.test(code) && !`${said.comment}\n${lines[said.branch]}`.includes("compat(") && !allowedAt(lines, said.branch + 1, "compat-untagged")) {
            found.add(said.branch + 1);
        }
    }
    return [...found].toSorted((a, b) => a - b).map((line) => ({ line }));
};
