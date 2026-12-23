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

    it("numbers on where a list goes on after a code block", () => {
        const html = `<ol><li>Ask.</li></ol><pre><code>ask</code></pre><ol start="2"><li>Read.</li><li>Close.</li></ol>`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" })).toBe("1. Ask.\n\n```\nask\n```\n\n2. Read.\n3. Close.");
    });

    it("keeps two links apart that only the page's own spacing separates", () => {
        const html = `<p><a href="/a/">One</a><a href="/b/">Two</a></p>`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" })).toBe("[One](https://intentic.dev/a/) [Two](https://intentic.dev/b/)");
    });

    it("keeps a code block's indentation and aligned columns while prose is re-flowed", () => {
        const html = `<p>Two   spaces  go.</p><pre data-language="json"><code>{\n    "a": 1,\n    "b": [2]\n}</code></pre><pre><code>ic sandbox fix      # repair\nic sandbox logs     # read</code></pre>`;
        expect(htmlToMarkdown(html, { origin: "https://intentic.dev" })).toBe(
            'Two spaces go.\n\n```json\n{\n    "a": 1,\n    "b": [2]\n}\n```\n\n```\nic sandbox fix      # repair\nic sandbox logs     # read\n```',
        );
    });
});
