import { chunkMessage, openFenceAfter, tablesToCode, toWhatsAppText } from "./chunks.js";

test.each([
    ["at a paragraph break rather than mid-sentence", `${"a".repeat(30)} ${"b".repeat(30)}\n\n${"c".repeat(40)}`, 80, [`${"a".repeat(30)} ${"b".repeat(30)}`, "c".repeat(40)]],
    ["at the last line break with no paragraph near", `${"x".repeat(50)}\n${"y".repeat(50)}`, 80, ["x".repeat(50), "y".repeat(50)]],
    ["at the last space with no line break near", `${"x".repeat(50)} ${"y".repeat(50)}`, 80, ["x".repeat(50), "y".repeat(50)]],
    ["hard at the ceiling with nowhere to break", "abcdefg", 3, ["abc", "def", "g"]],
    ["never between the halves of an emoji", "ab😀cd", 3, ["ab", "😀c", "d"]],
])("a long reply is cut %s", (_where, text, max, chunks) => {
    expect(chunkMessage(text, max)).toEqual(chunks);
});

test("a code block cut in two is closed in the first message and reopened, language included, in the next", () => {
    const code = Array.from({ length: 12 }, (_, line) => `const value${line} = ${line};`).join("\n");
    const reply = `Here is the fix:\n\n\`\`\`ts\n${code}\n\`\`\`\n\nThat is all.`;
    const chunks = chunkMessage(reply, 160);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
        expect(chunk.length).toBeLessThanOrEqual(160);
        // Every message balances its own fences: nothing renders as an unclosed block.
        expect(openFenceAfter(chunk)).toBeUndefined();
    }
    expect(chunks[1]?.startsWith("```ts\n")).toBe(true);
    // Nothing of the code is lost or doubled across the cut.
    const rejoined = chunks.join("\n").replaceAll("\n```\n```ts\n", "\n");
    for (let line = 0; line < 12; line += 1) {
        expect(rejoined.split(`const value${line} = ${line};`)).toHaveLength(2);
    }
});

test("openFenceAfter reads tildes and longer runs, and a closer must match the opener's character", () => {
    expect(openFenceAfter("~~~python\nprint(1)")).toEqual({ marker: "~~~", opener: "~~~python" });
    expect(openFenceAfter("````\n```\nstill open")).toEqual({ marker: "````", opener: "````" });
    expect(openFenceAfter("```js\nx\n```")).toBeUndefined();
    expect(openFenceAfter("```\nx\n~~~")).toEqual({ marker: "```", opener: "```" });
});

test("a Markdown table becomes an aligned code block, everything around it kept", () => {
    const text = ["Results:", "", "| Test | Status |", "| --- | :---: |", "| **login** | passed |", "| redirect loop | `failed` |", "", "Done."].join("\n");
    expect(tablesToCode(text)).toBe(
        ["Results:", "", "```", "Test           Status", "-------------  ------", "login          passed", "redirect loop  failed", "```", "", "Done."].join("\n"),
    );
});

test("pipes inside a code block are not a table", () => {
    const text = ["```", "| a | b |", "| --- | --- |", "```"].join("\n");
    expect(tablesToCode(text)).toBe(text);
});

/* Markdown a model writes out of habit becomes WhatsApp's own marks; what WhatsApp already renders stays as written. */

test.each([
    ["**Deploy** is __done__, ~~maybe~~", "*Deploy* is _done_, ~maybe~"],
    ["## Release **notes**\nall good", "*Release notes*\nall good"],
    ["#  C# notes ##\n# a\n#\nb", "*C# notes*\n*a*\n#\nb"],
    ["see [the docs](https://intentic.dev/docs)", "see the docs (https://intentic.dev/docs)"],
    ["[intentic.dev](https://intentic.dev/)", "https://intentic.dev/"],
    ["[Foo](https://en.wikipedia.org/wiki/Foo_(bar))", "Foo (https://en.wikipedia.org/wiki/Foo_(bar))"],
    ["![](https://example.com/a.png)", "https://example.com/a.png"],
    // What WhatsApp already renders, code included, and what is no mark at all.
    ["*already bold* and _italic_", "*already bold* and _italic_"],
    ["run `**not bold**` then\n```\n# not a heading\n**x**\n```\n**after**", "run `**not bold**` then\n```\n# not a heading\n**x**\n```\n*after*"],
    ["2 ** 3 is 8, issue #12", "2 ** 3 is 8, issue #12"],
])("WhatsApp gets %j as its own marks", (markdown, sent) => {
    expect(toWhatsAppText(markdown)).toBe(sent);
});

// Reading to the end of the text from every mark runs past the test's own deadline at this length.
test.each(["![", "![](!", "**a ", "__a ", "~~a "])("opening marks nothing closes are left as written, however many: %s", (mark) => {
    const text = mark.repeat(120_000);
    expect(toWhatsAppText(text) === text).toBe(true);
});

test("a heading with a long run of markers inside keeps them", () => {
    const words = `${"#".repeat(200_000)}x`;
    expect(toWhatsAppText(`# ${words}`) === `*${words}*`).toBe(true);
});
