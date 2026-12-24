import { indexOfTerm, quoteOf, searchable, searchTermOf, SNIPPET_CHARS } from "./agent-search.js";

// Spaces are part of what was asked for: trimmed away, " ui " could only ever mean "ui", inside "build" and "quit" too.
test("a term keeps its spaces at the ends and folds a run of them to one", () => {
    expect(searchTermOf(" ui ")).toBe(" ui ");
    expect(searchTermOf("fix  the\tbug ")).toBe("fix the bug ");
});

test("spaces never count toward the floor", () => {
    expect(searchable("ui")).toBe(true);
    expect(searchable(" a ")).toBe(false);
    expect(searchable("   ")).toBe(false);
});

// A line's own ends read as spaces, so asking for the word still finds it where a line opens or closes with it.
test("a spaced term finds the whole word, the line's own ends counting as spaces", () => {
    expect(indexOfTerm("rebuild the ui panel", " ui ")).toBe(11);
    expect(indexOfTerm("rebuild the quiet panel", " ui ")).toBe(-1);
    expect(indexOfTerm("ui first", " ui ")).toBe(0);
    expect(indexOfTerm("make a ui", " ui ")).toBe(6);
    expect(indexOfTerm("build", "ui")).toBe(1);
});

const filler = (words: number): string => "filler ".repeat(words).trim();

// Centred on the hit, a quote opened mid-word ("…les. omen has 118 GB") and put the hit past a narrow card's clamp.
test("a quote is cut between words, the hit near its start", () => {
    const quote = quoteOf(`${filler(40)} the browser half reads ${filler(40)}`, "browser", false);
    expect(quote).toMatch(/^…filler .*the browser half reads .* filler…$/u);
    expect(quote.indexOf("browser")).toBeLessThan(40);
    expect(quote.length).toBeLessThanOrEqual(SNIPPET_CHARS + 2);
});

test("a message that says it early is quoted from its own opening", () => {
    expect(quoteOf("open the browser", "browser", false)).toBe("open the browser");
    expect(quoteOf("the demo is up, and both browsers reached the live app", "browser", false)).toBe(
        "the demo is up, and both browsers reached the live app",
    );
});

test("a hit at the end of a long line keeps the words before it", () => {
    expect(quoteOf(`${filler(40)} in a browser`, "browser", false)).toMatch(/^…(?:filler )+in a browser$/u);
});

// "artifacts/browser/after.png" is a file the agent wrote, not a conversation about browsers.
test("the word itself is quoted before the same letters inside a path", () => {
    const line = `saved to artifacts/browser/after.png ${filler(40)} the browser refused`;
    expect(quoteOf(line, "browser", false)).toContain("the browser refused");
    expect(quoteOf(`saved to artifacts/browser/after.png ${filler(40)}`, "browser", false)).toContain("artifacts/browser/");
});

test("a lead that is one long path begins at a folder", () => {
    expect(quoteOf(`${filler(40)} /work/.intentic/records/artifacts/images/browser/after.png`, "browser", false)).toMatch(/^…\/.*browser\/after\.png$/u);
});

test("marks that only format the words are left out of the quote, unless they were asked for", () => {
    expect(quoteOf("## Result The **browser** half of [the plan](https://a.dev/x) runs `pnpm test`", "browser", false)).toBe(
        "Result The browser half of the plan runs pnpm test",
    );
    expect(quoteOf("| Area | State | |---|---| | browser | done |", "browser", false)).toBe("| Area | State | | browser | done |");
    expect(quoteOf("run `pnpm test` in **the browser**", "**the", false)).toBe("run `pnpm test` in **the browser**");
    expect(quoteOf("called mcp__browser__browser_click", "browser_click", false)).toBe("called mcp__browser__browser_click");
});
