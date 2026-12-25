import { decodeEntities } from "./xml.js";

test.each([
    ["&lt;b&gt; &quot;x&quot; &apos;y&apos; &amp; &#233; &#xE9;", `<b> "x" 'y' & é é`],
    // An escaped escape is the text of one.
    ["&amp;lt; &#38;amp;", "&lt; &amp;"],
    // No character has this number: a damaged file keeps the words around it.
    ["a &#x110000; b &#99999999; c", "a &#x110000; b &#99999999; c"],
])("%s decodes in one pass", (written, text) => {
    expect(decodeEntities(written)).toBe(text);
});
