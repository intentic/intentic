import { describe, expect, it } from "bun:test";
import { CEILING_CHARS, declaredBound, middleCut, selfBounded, withCutMarker } from "../bounded-output.mjs";

const INFINITE = Number.POSITIVE_INFINITY;
const lines = (count, width = 20) => `${Array.from({ length: count }, (_, index) => `${String(index).padStart(width, "x")}`).join("\n")}\n`;

describe("declaredBound", () => {
    // 2026-12-07: the cleaners cut this from 208 lines to 90, and the model read the page again.
    it("reads the webq line the cleaners cut", () => {
        expect(declaredBound(`webq "https://example.com/docs" --query "rate limits" --budget 9000 2>&1 | tail -n +3 | head -220`)).toEqual({
            lines: 220,
            chars: 9000 * 8 + 4000,
        });
    });

    it.each([
        ["rg foo | head -40", 40],
        ["rg foo | head", 10],
        ["rg foo | head -n 40", 40],
        ["rg foo | head -n40", 40],
        ["rg foo | head --lines=40", 40],
        ["cargo test 2>&1 | tail -40", 40],
        ["tail -n 20 /tmp/log 2>/dev/null", 20],
        ["head -50 a.txt b.txt", 104],
        ["sed -n '1,80p' a.ts", 80],
        ["sed -n 1,80p src/*.ts", 80],
        ["sed -n '1,80p;200,240p' a.ts", 121],
        ["sed -n -e 10,20p a.ts", 11],
        ["sed -ne '5,+4p' a.ts", 5],
        ["sed 20q a.ts", 20],
        ["git log --oneline | head -20 | cut -c1-80", 20],
        ["sed -n 26,40p out.txt | cut -c1-400", 15],
        ["rg x | sort | uniq -c | head -20", 20],
        ["rg -n x -A3 | head -40", 40],
        ["cat notes.txt | grep -m 3 todo", 6],
        ["wc -l a b c", 4],
        ["git log --oneline -3", 3],
        ["git -C /work log --oneline -n 5 -- src", 5],
        ["FOO=1 timeout 30 rg x | head -5", 5],
        // Every pipeline bounded or silent: the cd, the separator, the redirect into a file.
        ['cd /work/intentic && rg -n "x" src | head -60; rg -n y . | head -60', 120],
        ["echo ===; sed -n 1,10p a.ts", 11],
        ["rg x src > /tmp/hits; head -50 /tmp/hits", 50],
    ])("reads %j as %d lines", (command, count) => {
        expect(declaredBound(command)?.lines).toBe(count);
    });

    it("reads byte counts, token budgets and per-file match counts", () => {
        expect(declaredBound("head -c 2000 big.json")).toEqual({ lines: INFINITE, chars: 2300 });
        expect(declaredBound("fileq read doc.pdf --budget 4000")).toEqual({ lines: INFINITE, chars: 36_000 });
        // Per file over a tree: bounded, but only the ceiling can measure it.
        expect(declaredBound("rg -m 3 foo")).toEqual({ lines: INFINITE, chars: INFINITE });
        expect(declaredBound("rg -n foo --max-count=2 src")).toEqual({ lines: INFINITE, chars: INFINITE });
        expect(declaredBound("grep -nm5 foo file.txt")).toEqual({ lines: INFINITE, chars: INFINITE });
    });

    // Near misses: each looks bounded and is not, or is read with less than certainty, so the cleaners keep it.
    it.each([
        ["rg -n foo | cut -c1-200", "a width bound, not a length one"],
        ["cut -c1-100 app.min.js", "a width bound over a file"],
        ["tail -n +100 build.log", "from line 100 to the end"],
        ["head -n -5 a.txt", "all but the last five"],
        ["tail -f app.log", "never ends"],
        ["sed -n '10,$p' a.ts", "to the end"],
        ["sed -n '/start/,/end/p' a.ts", "a regex range"],
        ["sed 's/a/b/' a.ts", "every line"],
        ["sed -i -n 1,5p a.ts", "an in-place edit"],
        ["head -50 src/*.ts", "a count per file over a glob"],
        ["wc -l src/*.ts", "a line per file over a glob"],
        ["git log -3", "a commit is many lines"],
        ["git log --oneline --stat -3", "--stat adds lines"],
        ["rg x | head -$N", "a count that is a variable"],
        ["rg x | head -5 | awk '{print $1}'", "a stage after the bound not read"],
        ["rg x | tr , '\\n' | head -5 | tr ' ' '\\n'", "tr can split lines"],
        ["cd x && cat a.ts; rg y | head", "one unbounded pipeline"],
        ["ls; rg x | head", "one unbounded pipeline"],
        ["cd /x && mkdir -p y", "nothing declared"],
        ["for f in a b; do head -5 $f; done", "a loop"],
        ["(rg x) | head", "a subshell"],
        ["rg $(cat pattern.txt) | head -5", "a command substitution"],
        ["rg x | head -5 &", "a background job"],
        ["cat <<EOF | head\nx\nEOF", "a heredoc"],
        ["bash -lc 'rg x | head'", "a nested shell"],
        ["head -5 a.txt >&2", "stdout sent elsewhere"],
        ["rg x |", "a pipe with no right side"],
    ])("leaves %j to the cleaners (%s)", (command) => {
        expect(declaredBound(command)).toBeUndefined();
    });
});

describe("selfBounded", () => {
    it("holds a bound its output kept", () => {
        expect(selfBounded("cargo build 2>&1 | head -20", lines(20))).toBe(true);
    });

    // cargo writes to stderr, which the pipe to head never sees.
    it("breaks a bound an earlier stage's stderr overran", () => {
        expect(selfBounded("cargo build | head -20", lines(300))).toBe(false);
        expect(selfBounded("head -c 2000 big.json", "x".repeat(10_000))).toBe(false);
    });

    it("says nothing of a command that declares no bound", () => {
        expect(selfBounded("cat a.ts", lines(5))).toBeUndefined();
    });
});

describe("middleCut", () => {
    it("leaves text within the ceiling alone", () => {
        expect(middleCut("x".repeat(CEILING_CHARS))).toBeUndefined();
    });

    it("keeps whole lines from each end when it can", () => {
        const text = lines(4000).trimEnd();
        const cut = middleCut(text);
        expect(text.startsWith(cut.head)).toBe(true);
        expect(text.endsWith(cut.tail)).toBe(true);
        expect(cut.head.endsWith("\n")).toBe(true);
        expect(text[text.length - cut.tail.length - 1]).toBe("\n");
        expect(cut.head.length + cut.tail.length).toBeLessThanOrEqual(CEILING_CHARS);
        expect(cut.head.length + cut.tail.length).toBeGreaterThan(CEILING_CHARS - 50);
        expect(cut.chars).toBe(text.length - cut.head.length - cut.tail.length);
    });

    // FreeHand's own halves, exactly, where no line break is near enough.
    it("cuts inside a line no break is near", () => {
        const text = "a".repeat(60_000) + "b".repeat(60_000);
        const cut = middleCut(text);
        expect(cut).toMatchObject({ head: "a".repeat(20_000), tail: "b".repeat(20_000), chars: 80_000, lines: 0 });
        expect(withCutMarker(cut, "/logs/raw-output/x.log")).toBe(
            `${"a".repeat(20_000)}\n… 80000 chars (0 lines) elided: retrieve-output /logs/raw-output/x.log [pattern] prints them …\n${"b".repeat(20_000)}`,
        );
        expect(withCutMarker(cut, undefined)).toContain("\n… 80000 chars (0 lines) elided …\n");
    });
});
