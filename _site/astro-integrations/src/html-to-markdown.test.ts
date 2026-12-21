import { extractContent, htmlToMarkdown } from "./html-to-markdown.mjs";

const page = (main: string): string => `<html><body><nav>Menu</nav><main>${main}</main><footer>Links</footer></body></html>`;

describe("extractContent", () => {
    it("reads a page's one article, without the chrome around it", () => {
        expect(extractContent(page(`<nav>Docs menu</nav><article class="docs-article"><h1>Quickstart</h1></article>`))).toBe("<h1>Quickstart</h1>");
    });

    it("reads all of main when its articles are cards in a list", () => {
        const main = `<h1>Pricing</h1><article>Free</article><article>Hosted</article><h2>Questions</h2>`;
        expect(extractContent(page(main))).toBe(main);
    });

    it("reads main when there is no article, and nothing when there is no main either", () => {
        expect(extractContent(page("<h1>Home</h1>"))).toBe("<h1>Home</h1>");
        expect(extractContent("<body><p>loose</p></body>")).toBe("");
    });
});

describe("htmlToMarkdown", () => {
    it("keeps one image of a screenshot's two skins", () => {
        const html = `<img class="shot-dark" src="/a-dark.webp" alt="The board"><img class="shot-light w-full" src="/a-light.webp" alt="The board">`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" }).trim()).toBe("![The board](https://intentic.dev/a-dark.webp)");
    });

    it("attaches a hidden colon to the word before it, not as a word of its own", () => {
        const html = `<p><span>A package install<span class="sr-only">:</span></span><span>pnpm add</span></p>`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" })).toBe("A package install: pnpm add");
    });

    it("keeps a code block's indentation and aligned columns while prose is re-flowed", () => {
        const html = `<p>Two   spaces  go.</p><pre data-language="json"><code>{\n    "a": 1,\n    "b": [2]\n}</code></pre><pre><code>ic sandbox fix      # repair\nic sandbox logs     # read</code></pre>`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" })).toBe(
            'Two spaces go.\n\n```json\n{\n    "a": 1,\n    "b": [2]\n}\n```\n\n```\nic sandbox fix      # repair\nic sandbox logs     # read\n```',
        );
    });
});
