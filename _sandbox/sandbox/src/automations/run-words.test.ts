import { runWords } from "./run-words.js";

// Closing messages as the marketing and tracking jobs of this sandbox wrote them on 2026-12-28.
test.each([
    ["one line, as asked for", "Published nothing; followed 2 verified niche accounts (@launqo, @vijayprav33n) — replies 0/12, follows 8/10 today.", undefined],
    [
        "a listing under its first sentence",
        "DONE: 6 batches were screened in this run, which is the limit.\npingdotgg/t3code, from 2026-03-01: read 2026-03-01 to 2026-06-20\nopenbot-hub/openbot, from 2026-08-13: 5810 titles left",
        "DONE: 6 batches were screened in this run, which is the limit.",
    ],
    ["markup and a heading over it", "## Result\n\n**Nothing** to post: `xgrow` found no [open question](https://x.com/i/1).\n\nMore below.", "Nothing to post: xgrow found no open question."],
    ["a colon into a list", "Two majors landed:\n\n- vite 9\n- zod 5\n\nThe rest waits.", "Two majors landed: vite 9; zod 5"],
    ["a line cut before its sentence ends", "Filed the invoice under\nDecember and told Ann.\n\nBye.", "Filed the invoice under December and told Ann."],
    ["a code block first", "```\n$ mkt done\n```\nReleased the slot.", "Released the slot."],
])("a closing message reads as its opening: %s", (_what, closing, opening) => {
    expect(runWords(closing)).toBe(opening ?? closing);
});

test("a message with no words of its own says nothing, and a long one is cut to a few lines", () => {
    expect(runWords(" \n")).toBeUndefined();
    expect(runWords("# Done\n\n```\nok\n```")).toBeUndefined();
    const cut = runWords("word ".repeat(200)) ?? "";
    expect(cut).toHaveLength(320);
    expect(cut.endsWith("…")).toBe(true);
});
