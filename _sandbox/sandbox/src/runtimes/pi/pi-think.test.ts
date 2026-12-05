import { createThinkFilter, type ThinkSplit } from "./pi-think.js";

/* Leaked reasoning told apart from prose as the deltas arrive (pi-think.ts). */

// Every delta through one filter and the block's end, joined.
const streamed = (...deltas: readonly string[]): ThinkSplit => {
    const filter = createThinkFilter();
    const parts = [...deltas.map((delta) => filter.push(delta)), filter.flush()];
    return { text: parts.map((part) => part.text).join(""), thinking: parts.map((part) => part.thinking).join("") };
};

test("reasoning in think tags that open the block streams as thinking, the answer after it as text", () => {
    expect(streamed("<think>The config says 8123.</think>\n\n8123")).toEqual({ text: "8123", thinking: "The config says 8123." });
    // Tags split anywhere across deltas, in any case and any of the kin.
    expect(streamed("\n<thi", "nk>hm", "m</th", "ink>Answer")).toEqual({ text: "Answer", thinking: "hmm" });
    expect(streamed("<REASONING>a", "</reasoning>b")).toEqual({ text: "b", thinking: "a" });
});

test("a block that never closes its tag was all reasoning", () => {
    expect(streamed("<think>still going", " and going")).toEqual({ text: "", thinking: "still going and going" });
});

test("a tag the prose only mentions, and text that only looked like a tag, go out as written", () => {
    expect(streamed("Wrap reasoning in <think> tags.")).toEqual({ text: "Wrap reasoning in <think> tags.", thinking: "" });
    expect(streamed("<b>bold</b> move")).toEqual({ text: "<b>bold</b> move", thinking: "" });
    expect(streamed("<th")).toEqual({ text: "<th", thinking: "" });
});

test("each block starts afresh", () => {
    const filter = createThinkFilter();
    expect(filter.push("Done.")).toEqual({ text: "Done.", thinking: "" });
    filter.flush();
    expect(filter.push("<think>next</think>ok")).toEqual({ text: "ok", thinking: "next" });
});
