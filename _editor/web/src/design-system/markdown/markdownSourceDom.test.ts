// This module builds DOM, so it needs a document: jsdom rather than happy-dom, since happy-dom's parsing is not
// faithful enough to assert against. The module lives in `@intentic/ui/markdown` and is tested here beside the block
// splitter's suite.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { useHighlighter } from "@intentic/ui/highlighter";
import { blockBody, buildBlockElement, caretAtOffset, offsetOfCaret } from "@intentic/ui/markdown";

// The invariant: the element's text is the block's source. Reading an edit back, turning a caret into an offset, and
// saving the file all rest on it, so it is asserted for every shape of block rather than spot-checked.
const BLOCKS = {
    heading: `## A heading`,
    deepHeading: `###### Six deep`,
    paragraph: `Just some prose.`,
    wrappedParagraph: `A paragraph whose source\nis wrapped over two lines.`,
    bold: `Some **bold** text.`,
    italic: `Some *italic* and _also italic_ text.`,
    code: `Use \`const x = 1\` inline.`,
    codeWithTicks: "A ``code `span` with ticks`` here.",
    strikethrough: `This is ~~gone~~ now.`,
    link: `See [the docs](https://example.com) for more.`,
    linkSameTextAsHref: `See [a](a) there.`,
    image: `An image ![alt text](picture.png) inline.`,
    escape: `A literal \\* star and \\_ underscore.`,
    inlineHtml: `Some <b>raw html</b> in prose.`,
    nested: `A **bold [link](https://x.dev) inside** it.`,
    bullets: `- first\n- second\n- third`,
    ordered: `1. one\n2. two`,
    nestedBullets: `- top\n    - nested\n    - also nested`,
    tasks: `- [ ] undone\n- [x] done`,
    boldBullets: `- **first** item\n- second \`item\``,
    blockquote: `> quoted words\n> more of them`,
    fence: "```ts\nconst x = 1;\n```",
    fenceWithoutLanguage: "```\nplain words\n```",
    // Every fence spends most of its life unclosed: it is typed one line at a time.
    fenceUnclosed: "```ts\nconst x = 1;",
    fenceHoldingBlankLines: "```ts\nconst x = 1;\n\nconst y = 2;\n```",
    fenceWithTildes: `~~~ts\nconst x = 1;\n~~~`,
    // The inner delimiters are code: only a run of four closes this one.
    fenceHoldingAFence: "````md\n```ts\nx\n```\n````",
    fenceHoldingNothing: "```json\n```",
    mermaid: "```mermaid\nflowchart LR\n    a --> b\n```",
    indentedCode: `    const x = 1;`,
    table: `| a | b |\n| - | - |\n| 1 | 2 |`,
    tableAligned: `| a | b | c |\n| :-- | :-: | --: |\n| 1 | 2 | 3 |`,
    tableWithEscapedPipe: `| a | b |\n| - | - |\n| x \\| y | z |`,
    tableWithoutOuterPipes: `a | b\n- | -\n1 | 2`,
    tableWithInlineMarkup: "| **a** | `b` |\n| - | - |\n| [x](y.md) | z |",
    tableWithRaggedRow: `| a | b |\n| - | - |\n| 1 |`,
    rule: `---`,
    // One span since the splitter stopped reading it as a rule plus a heading: edited as the YAML it is.
    frontmatter: `---\ntitle: "A post"\ntags: ["one"]\n---`,
    ruleWithStars: `***`,
    ruleWithSpaces: `- - -`,
    htmlBlock: `<details>\n<summary>More</summary>\n</details>`,
    trailingSpaces: `A hard break  \nand the next line.`,
    // A space a browser typed at a line's end, until the next character arrives.
    listTypedSpace: `- [ ] Post\u00a0`,
    headingTypedSpace: `## Heading\u00a0`,
    paragraphTypedSpace: `Some **bold**\u00a0`,
    emptyish: ` `,
    unicode: `Emoji 🎉 and accents é in **bold é**.`,
};

describe(`buildBlockElement keeps the source as its text`, () => {
    for (const [name, source] of Object.entries(BLOCKS)) {
        test(`${name}`, () => {
            expect(blockBody(buildBlockElement(source)), `the block must read back as its source for ${name}`).toBe(source);
        });
    }
});

describe(`what it draws`, () => {
    test(`a note's [[link]] is drawn as a link to that note, its brackets the markup and its text the file's`, () => {
        const element = buildBlockElement(`Why [[Idempotency key]] says it, see [[Soft delete everything|the decision]].`);
        expect(blockBody(element)).toBe(`Why [[Idempotency key]] says it, see [[Soft delete everything|the decision]].`);
        const links = [...element.querySelectorAll<HTMLAnchorElement>(`a[data-md-wiki]`)];
        expect(links.map((link) => link.dataset[`mdWiki`])).toEqual([`Idempotency key`, `Soft delete everything`]);
        // Not a URL: no host follows it as one.
        expect(links.some((link) => link.hasAttribute(`href`) || link.dataset[`mdHref`] !== undefined)).toBe(false);
    });

    test(`a fence inside a longer fence is code, not the end of the block`, () => {
        const element = buildBlockElement("````md\n```ts\nx\n```\n````");
        expect([...element.querySelectorAll(`.md-code-fence .md-marker`)].map((node) => node.textContent)).toEqual(["````md", "````"]);
        expect([...element.querySelectorAll(`.md-code-line`)].map((node) => node.textContent)).toEqual(["```ts", `x`, "```"]);
    });

    test(`a closed mermaid fence carries a picture holder that is no part of its text`, () => {
        const source = "```mermaid\nflowchart LR\n    a --> b\n```";
        const element = buildBlockElement(source);
        const holder = element.querySelector<HTMLElement>(`.md-code-figure`);
        expect(holder?.dataset[`mdFigureCode`]).toBe(`flowchart LR\n    a --> b`);
        expect(holder?.getAttribute(`contenteditable`)).toBe(`false`);
        holder?.append(`label text a drawn diagram would hold`);
        expect(blockBody(element)).toBe(source);
    });

    test(`an escaped pipe is a character in a cell, not the boundary of one`, () => {
        const source = `| a | b |\n| - | - |\n| x \\| y | z |`;
        const element = buildBlockElement(source);
        expect([...element.querySelectorAll(`tr:last-child td`)]).toHaveLength(2);
        expect(blockBody(element)).toBe(source);
    });

    test(`a row a browser has wrapped in a box of its own still counts as one line`, () => {
        const source = `| a | b |\n| - | - |\n| 1 | 2 |`;
        const element = buildBlockElement(source);
        // What a browser can do to a table it is editing: the rows get a `tbody` they were not built with. Counting
        // the block's children would then read the whole table as one line and write that back to the file.
        const wrapper = document.createElement(`tbody`);
        wrapper.append(...element.children);
        element.appendChild(wrapper);
        expect(blockBody(element)).toBe(source);
    });
});

describe(`colour`, () => {
    const SOURCE = '```json\n{\n    "name": "acme.incidents"\n}\n```';

    // Real Shiki, because what is under test is whether its markup reassembles the source line for line; a stub
    // would only restate the shape this file already assumes. The grammar is loaded first so a cold import is not
    // charged to the wait, and both budgets below bound a hang rather than measure the highlight.
    test(`the body wears the highlighter's colours once they land, and still reads back as the file`, async () => {
        // Highlighting is async while building is not: the first draw of a block is always the plain one.
        expect(buildBlockElement(SOURCE).dataset[`mdColoured`]).toBeUndefined();
        await useHighlighter().ensureLang(`json`);
        await waitFor(() => expect(buildBlockElement(SOURCE).dataset[`mdColoured`]).toBe(``), { timeout: 10_000, interval: 10 });

        const element = buildBlockElement(SOURCE);
        const lines = [...element.querySelectorAll(`.md-code-line`)];
        const code = [`{`, `    "name": "acme.incidents"`, `}`];
        expect(lines.map((line) => line.textContent)).toEqual(code);
        // Colour is spans inside the line, and every character of the line is inside one of them.
        expect(lines.map((line) => [...line.querySelectorAll(`span[style]`)].map((span) => span.textContent).join(``))).toEqual(code);
        expect(blockBody(element)).toBe(SOURCE);
    }, 30_000);
});

describe(`caret offsets`, () => {
    // A caret position and a source offset are the same number, which removed the previous surface's guesswork about
    // where a click landed. Both directions are checked, against each other.
    test(`round-trip through every offset of a block with markup in it`, () => {
        const source = `A **bold** word and a [link](x.md).`;
        const element = buildBlockElement(source);
        for (let offset = 0; offset <= source.length; offset += 1) {
            const at = caretAtOffset(element, offset);
            expect(offsetOfCaret(element, at!.node, at!.offset), `offset ${offset} did not round-trip`).toBe(offset);
        }
    });

    test(`a caret reported on an element rather than in text still resolves`, () => {
        const element = buildBlockElement(`- one\n- two`);
        // What a browser reports for the boundary between two items.
        expect(offsetOfCaret(element, element, 1)).toBe(`- one\n`.length);
    });
});
