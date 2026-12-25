import { indexedLine, matchOf, quoteOf, searchable, searchTermOf, SNIPPET_CHARS, termHits } from "./agent-search.js";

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

const together = (term: string, ...lines: string[]): string[] => lines.filter((line) => matchOf(line, term, false) === "together");

test("a space at either end asks for the edge of a word, whatever stands beyond it", () => {
    const lines = ["ic first", "make an ic", "the IC, then", "(ic)", "`ic`", "an icon", "public", "topic "];
    expect(together(" ic ", ...lines)).toEqual(lines.slice(0, 5));
    expect(together(" ic", ...lines)).toEqual(lines.slice(0, 6));
    // Two letters start a word anyway, so a space after them leaves only the word; longer, it is any word's end.
    expect(together("ic ", ...lines)).toEqual(lines.slice(0, 5));
    expect(together("lic ", ...lines)).toEqual(["public"]);
});

test("two letters start a word, three stand anywhere, and two characters of Chinese are a word wherever they are", () => {
    expect(together("ui", "ui kit", "rebuild", "a quiet one")).toEqual(["ui kit"]);
    expect(together("uil", "ui kit", "rebuild")).toEqual(["rebuild"]);
    expect(together("搜索", "全文搜索功能")).toEqual(["全文搜索功能"]);
});

test("a space between words is any gap, and punctuation is as typed", () => {
    expect(together("sign in", "sign in", "the sign-in page", "sign **in**", "signing")).toEqual(["sign in", "the sign-in page", "sign **in**"]);
    expect(together("front.sock", "/run/front.sock", "front sock")).toEqual(["/run/front.sock"]);
    expect(together("c++ (a|b)", "in C++ (a|b)", "in c")).toEqual(["in C++ (a|b)"]);
});

test("words apart in one line are a weaker match, each where a word starts", () => {
    expect(matchOf("the chat beside a sidebar of any width", "sidebar width chat", false)).toBe("apart");
    expect(matchOf("the sidebar width chat", "sidebar width chat", false)).toBe("together");
    expect(matchOf("a sidebar of any width", "sidebar width chat", false)).toBeUndefined();
    expect(matchOf("width of the rebar", "bar width", false)).toBeUndefined();
    expect(matchOf("Width of the Bar", "bar width", true)).toBeUndefined();
});

test("the marks are what was found: the words together, else each of them once", () => {
    const marked = (text: string, term: string): string[] => termHits(text, term, false).map(({ start, end }) => text.slice(start, end));
    expect(marked("the ui, and quiet UI", " ui ")).toEqual(["ui", "UI"]);
    expect(marked("sidebar and side by width", "side sidebar width")).toEqual(["sidebar", "side", "width"]);
    // A word's own parts, each found again inside it, are not marked a second time.
    expect(marked("a-b-c then x", "x a-b-c b c")).toEqual(["a-b-c", "x"]);
    expect(marked("anything", " ")).toEqual([]);
});

test("an indexed line is its words one space apart, a space at either end", () => {
    expect(indexedLine("Fix `front.sock`, (Żółty) — now!")).toBe(" fix front sock żółty now ");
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
