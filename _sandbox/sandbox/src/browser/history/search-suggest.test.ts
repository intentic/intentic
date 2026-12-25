import { parseSuggestions } from "@intentic/sandbox-contract/schemas/browsing";
import { searchSuggester, type SuggestDeps } from "./search-suggest.js";

// What a search engine's answer is made into, and what a slow or broken engine costs the address bar (nothing).

test.each([
    [`["q",["a","b",42],[],{"google:suggesttype":[]}]`, ["a", "b"]],
    [`[{"phrase":"vue"},{"phrase":"vueling"}]`, ["vue", "vueling"]],
    [`<html>captcha</html>`, []],
    [`{"error":"rate limited"}`, []],
])("both answer shapes are read, and anything else suggests nothing: %s", (answer, suggestions) => {
    expect(parseSuggestions(answer)).toEqual(suggestions);
});

test.each<readonly [string, SuggestDeps["fetch"]]>([
    ["fails", () => Promise.reject(new TypeError("fetch failed"))],
    ["refuses", async () => new Response("", { status: 429 })],
    // Never answers on its own; the suggester's own deadline ends the wait.
    ["does not answer in time", (_url, init) => new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason)))],
])("an engine that %s is answered as nothing, not an error", async (_case, fetch) => {
    expect(await searchSuggester({ fetch, timeoutMs: 20 })("x", "brave")).toEqual({ q: "x", suggestions: [] });
});

test("the same text again is answered from the cache; an empty answer is not kept", async () => {
    const answers = [[], ["router login"], ["router google"]];
    const asked: string[] = [];
    const suggest = searchSuggester({
        fetch: async (url) => {
            asked.push(new URL(url).host);
            return Response.json(["router", answers.shift()]);
        },
    });
    expect((await suggest("router", "brave")).suggestions).toEqual([]);
    expect((await suggest("router", "brave")).suggestions).toEqual(["router login"]);
    expect((await suggest("Router ", "brave")).suggestions).toEqual(["router login"]);
    // Another engine is another question.
    expect((await suggest("router", "google")).suggestions).toEqual(["router google"]);
    expect(asked).toHaveLength(3);
});
