// Needs jsdom: DOMPurify has no `sanitize` under node, and happy-dom strips tags but keeps `<script>` content, worse
// than nothing. Only this file needs a document; the rest of the suite stays on node.
import "@intentic/testing/dom";
import { ref, watchEffect } from "vue";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { copyCodeFromEvent, createStreamingMarkdown as createEngineStream, escapeHtml, renderMarkdown as renderEngine } from "@intentic/ui/markdown";
import { waitFor } from "@intentic/testing/bun";
import { createStreamingMarkdown, markdownParseCount, renderMarkdown, type RenderedMarkdown, settledEnd } from "./renderMarkdown";
import { useMarkdown } from "./useMarkdown";

// A rendered document is a list of parts: prose runs as HTML, figures as data. These read it as a reader would see
// it: which run is which. `prose` is not the whole document; a figure has no html.
const prose = (parts: RenderedMarkdown): string => parts.flatMap((part) => (part.kind === `html` ? [part.html] : [])).join(``);
const runs = (parts: RenderedMarkdown): number => parts.filter((part) => part.kind === `html`).length;

// renderMarkdown must never throw and always returns a string, since the chat bubble re-runs it every delta.
const INPUTS: unknown[] = [
    ``,
    `plain text`,
    `| A | St`, // mid table header
    `\`\`\`ts\nconst x =`, // unclosed code fence
    `- one\n- tw`, // mid list item
    `> quote\n\n# H\n\n[link](http://x.ai)`,
    `<div>raw <span>html`,
    `a`.repeat(50_000),
    undefined,
    null,
    123,
    { not: `a string` },
];

test("renderMarkdown never throws and always returns a string for any input", () => {
    for (const input of INPUTS) {
        // @ts-expect-error: deliberately exercising non-string inputs that could slip in mid-stream.
        const output = renderMarkdown(input);
        expect(typeof output).toBe(`string`);
    }
});

// The code-block placeholder and the pattern replacing it are two halves of one seam, joined through the sanitizer's
// DOM. Colour hasn't landed on a first render (grammar loads on demand); that's the fallback state asserted here.
describe(`code blocks`, () => {
    it(`substitutes a fenced block for the code-block markup, with its language label`, () => {
        const html = renderMarkdown("```ts\nconst a = 1;\n```");
        expect(html).toContain(`class="ui-code md-code"`);
        expect(html).toContain(`>ts</span>`);
        expect(html).toContain(`md-code-copy`);
        expect(html).not.toContain(`data-md-code`);
    });

    it(`renders the code inertly while highlighting is unavailable`, () => {
        const html = renderMarkdown("```html\n<script>alert(1)</script>\n```");
        expect(html).toContain(`&lt;script&gt;`);
        expect(html).not.toContain(`<script>`);
    });

    it(`handles a fence with no language`, () => {
        const html = renderMarkdown("```\nplain\n```");
        expect(html).toContain(`md-code`);
        expect(html).toContain(`plain`);
        expect(html).not.toContain(`md-code-lang`);
        expect(html).toContain(`aria-label="Copy code"`);
    });

    it(`names the language in the button's label, where hovering is not required to reach it`, () => {
        expect(renderMarkdown("```powershell\nGet-Service\n```")).toContain(`aria-label="Copy powershell code"`);
    });

    it(`keeps blocks distinct when a message has several`, () => {
        const html = renderMarkdown("```ts\nfirst();\n```\n\n```py\nsecond()\n```");
        expect(html).toContain(`first();`);
        expect(html).toContain(`second()`);
        expect(html).not.toContain(`data-md-code`);
    });
});

// A fence info is what an author wrote (`jsonc`), not a grammar id; a figure fence (figures.ts) reaches here as a
// code block when it can't render as a component. Both map onto a shipped grammar; colour proves the mapping ran.
describe(`fence infos mapped onto a shipped grammar`, () => {
    // Highlighting loads asynchronously and lands via re-render; polls until colour shows or the deadline passes. Sized
    // generous since the whole colour stack (Shiki core, themes, grammar) loads cold, still under `testTimeout`.
    const DEADLINE_MS = 10_000;
    const colours = async (source: string): Promise<boolean> => {
        let html = ``;
        const stop = watchEffect(
            () => {
                html = renderMarkdown(source);
            },
            { flush: `sync` },
        );
        const until = performance.now() + DEADLINE_MS;
        while (!html.includes(`--shiki-dark:`) && performance.now() < until) {
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        stop();
        return html.includes(`--shiki-dark:`);
    };

    it(`colours a jsonc fence with the json grammar`, async () => {
        expect(await colours('```jsonc\n{ "a": 1 } // and a comment\n```')).toBe(true);
    });

    it(`colours a figure fence as the JSON its body is`, async () => {
        expect(await colours('```stats\n{ "items": [{ "label": "Files", "value": "70" }] }\n```')).toBe(true);
    });

    // Names the fence's own info string, not the resolved grammar: aliasing decides highlighting, never the label.
    it(`still names the fence's own info string`, () => {
        expect(renderMarkdown('```jsonc\n{ "a": 1 }\n```')).toContain(`>jsonc</span>`);
    });
});

// A whole answer that is only a block marker (`4.`, `-`, `#`) parses to markup with no visible text; the bubble
// renders an empty box. This pins the fallback that shows the source instead, without swallowing visible markup.
describe(`markup that would render invisibly`, () => {
    it(`shows a bare ordered-list marker as the text it is`, () => {
        expect(renderMarkdown(`4.`)).toContain(`4.`);
        expect(renderMarkdown(`4.`)).not.toContain(`<ol`);
    });

    it(`covers the other markers a one-line answer can be`, () => {
        for (const source of [`#`, `-`, `1)`, `>`]) {
            expect(renderMarkdown(source)).toContain(escapeHtml(source));
        }
    });

    it(`recovers the same way on a streaming tail frame`, () => {
        expect(prose(createStreamingMarkdown(() => undefined).render(`4.`))).toContain(`4.`);
    });

    it(`leaves markup that is visible without text alone`, () => {
        expect(renderMarkdown(`---`)).toContain(`<hr>`);
        expect(renderMarkdown(`![a](x.png)`)).toContain(`<img`);
        expect(renderMarkdown("```\n\n```")).toContain(`md-code`);
    });

    it(`leaves ordinary prose and real lists alone`, () => {
        expect(renderMarkdown(`4. four`)).toContain(`<ol`);
        expect(renderMarkdown(`Done.`)).toBe(`<p>Done.</p>\n`);
    });
});

// Headings: ATX h1-h4 (styled) plus h5/h6 (marked produces, prose.css does not style). Heading text must come
// through as its element, not escaped source, so the surface can style it and the outline can find it.
describe(`headings`, () => {
    it(`renders ## as an h2`, () => {
        expect(renderMarkdown(`## Section`)).toContain(`<h2>`);
        expect(renderMarkdown(`## Section`)).toContain(`Section`);
    });

    it(`renders every ATX level`, () => {
        expect(renderMarkdown(`# One`)).toContain(`<h1>`);
        expect(renderMarkdown(`## Two`)).toContain(`<h2>`);
        expect(renderMarkdown(`### Three`)).toContain(`<h3>`);
        expect(renderMarkdown(`#### Four`)).toContain(`<h4>`);
    });

    it(`renders a setext h2 (underlined with dashes)`, () => {
        expect(renderMarkdown(`Heading\n------`)).toContain(`<h2>`);
    });

    it(`preserves inline markup inside a heading`, () => {
        const html = renderMarkdown(`## The **bold** part`);
        expect(html).toContain(`<h2>`);
        expect(html).toContain(`<strong>bold</strong>`);
    });

    it(`renders headings inside a full document with prose around them`, () => {
        const html = renderMarkdown(`# Title\n\nIntro paragraph.\n\n## Section\n\nBody text.`);
        expect(html).toContain(`<h1>`);
        expect(html).toContain(`<h2>`);
        expect(html).toContain(`Intro paragraph.`);
    });
});

describe(`streaming split`, () => {
    const settledOf = (text: string): string => text.slice(0, settledEnd(text, 0));

    it(`settles a completed paragraph only once the next block has arrived`, () => {
        expect(settledOf(`Hello there.\n\n`)).toBe(``);
        expect(settledOf(`Hello there.\n\nNext`)).toBe(`Hello there.\n\n`);
    });

    it(`treats a blank line inside an OPEN fence as content, not a boundary`, () => {
        const text = "Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n";
        expect(settledOf(text)).toBe("Intro\n\n");
    });

    it(`settles past a closed fence`, () => {
        const text = "```ts\nconst a = 1;\n```\n\nAfter";
        expect(settledOf(text)).toBe("```ts\nconst a = 1;\n```\n\n");
    });

    it(`refuses to split two list blocks: an ordered list would restart at 1`, () => {
        expect(settledOf(`1. first\n\n2. second\n\n3. third`)).toBe(``);
    });

    it(`still settles a paragraph that is followed by a list`, () => {
        expect(settledOf(`Steps:\n\n- one\n`)).toBe(`Steps:\n\n`);
    });

    it(`refuses to split before an indented continuation line`, () => {
        expect(settledOf(`- item\n\n    continued body\n`)).toBe(``);
    });

    // Byte-identical prevents Vue from patching that v-html, preserving the DOM, and any text selected in it, while
    // the tail keeps writing.
    it(`renders the settled part byte-identically across frames and only grows the tail`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const first = stream.render(`Done paragraph.\n\nStill wri`);
        const second = stream.render(`Done paragraph.\n\nStill writing here`);
        expect(first[0]).toEqual(second[0]);
        expect(prose(first.slice(0, 1))).toContain(`Done paragraph.`);
        expect(prose(second.slice(1))).toContain(`Still writing here`);
        expect(prose(second.slice(1))).not.toContain(`Done paragraph.`);
    });

    it(`concatenates to the same visible text as a whole-message render`, () => {
        const text = `# Title\n\nSome prose with \`code\`.\n\n- a\n- b\n\nTail sentence.`;
        const stream = createStreamingMarkdown(() => undefined);
        const strip = (html: string): string =>
            html
                .replace(/<[^>]*>/g, ``)
                .replace(/\s+/g, ` `)
                .trim();
        expect(strip(prose(stream.render(text)))).toBe(strip(renderMarkdown(text)));
    });

    // Re-parsing the settled prefix every frame would make a turn's cost quadratic in its length; only the tail
    // re-parses per frame. An exact count means a dropped memo fails loudly instead of just getting slower.
    it(`re-parses the settled prefix once per completed block, not once per frame`, () => {
        const text = `Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.\n\nDelta tail`;
        const stream = createStreamingMarkdown(() => undefined);
        const before = markdownParseCount();
        for (let end = 1; end <= text.length; end += 1) {
            stream.render(text.slice(0, end));
        }
        // Three boundaries settle (each confirmed by the next block's first character); every frame parses the tail.
        expect(markdownParseCount() - before).toBe(text.length + 3);
    });

    it(`starts over when the source is rewritten rather than appended`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        stream.render(`First version.\n\nMore text`);
        const rewritten = stream.render(`Different entirely.\n\nOther`);
        expect(prose(rewritten)).toContain(`Different entirely.`);
        expect(prose(rewritten)).not.toContain(`First version.`);
    });

    // A long answer is held in runs, each parsed until it closes. Every block that settles used to have everything
    // settled before it parsed again, so what an answer cost grew with the square of its length.
    describe(`over a long answer`, () => {
        const paragraph = (index: number): string => `Paragraph ${index} says what changed in \`file${index}.ts\` and **why**, at an ordinary length.\n\n`;
        const paragraphs = (count: number, from = 0): string => Array.from({ length: count }, (_, index) => paragraph(from + index)).join(``);
        const stream = (text: string, step = 97): { parts: RenderedMarkdown; parsed: number } => {
            let parsed = 0;
            const streaming = createEngineStream((fragment) => {
                parsed += fragment.textContent?.length ?? 0;
            });
            let parts: RenderedMarkdown = [];
            for (let end = step; end < text.length + step; end += step) {
                parts = streaming.render(text.slice(0, end));
            }
            return { parts, parsed };
        };
        // One run's markup beside another's is the whole document's, but for the white space between blocks.
        const markup = (html: string): string => html.replace(/>\s+</g, `><`).trim();

        it(`parses text in proportion to its length`, () => {
            const once = stream(paragraphs(100)).parsed;
            const fourfold = stream(paragraphs(400)).parsed;
            expect(fourfold / once).toBeLessThan(5);
        });

        it(`never touches a closed run again`, () => {
            const streaming = createEngineStream();
            const early = streaming.render(paragraphs(120));
            const late = streaming.render(paragraphs(240));
            expect(early.length).toBeGreaterThan(2);
            // Everything but the run still taking blocks and the tail.
            const closed = early.slice(0, -2);
            expect(late.slice(0, closed.length)).toEqual([...closed]);
        });

        it(`writes the same markup as the whole answer rendered at once`, () => {
            const blocks = [
                paragraph(1),
                `## A heading\n\n`,
                `- one\n- two\n\n`,
                `1. first\n\n2. second\n\n   a paragraph inside it\n\n3. third\n\n`,
                "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n",
                `| a | b |\n|---|---|\n| 1 | 2 |\n\n`,
                `> quoted\n> twice\n\n`,
                `---\n\n`,
            ];
            const text = `${blocks.join(``).repeat(30)}The end.`;
            const { parts } = stream(text);
            expect(runs(parts)).toBeGreaterThan(3);
            expect(markup(prose(parts))).toBe(markup(renderEngine(text)));
        });

        it(`keeps a list whole when it is still growing as a run closes`, () => {
            const list = Array.from({ length: 80 }, (_, index) => `${index + 1}. item number ${index + 1} of a long list\n\n`).join(``);
            const text = `${paragraphs(20)}${list}After the list.\n\nThe end.`;
            const { parts } = stream(text);
            expect(prose(parts).match(/<ol/g)).toHaveLength(1);
            expect(markup(prose(parts))).toBe(markup(renderEngine(text)));
        });

        it(`resolves a link whose definition arrives at the very end`, () => {
            const text = `See [the docs][ref] first.\n\n${paragraphs(80)}[ref]: https://example.com/docs\n\nThe end.`;
            const { parts } = stream(text);
            expect(prose(parts)).toContain(`href="https://example.com/docs"`);
            expect(markup(prose(parts))).toBe(markup(renderEngine(text)));
        });

        it(`resolves a link to a definition far above it`, () => {
            const text = `[ref]: https://example.com/docs\n\n${paragraphs(80)}See [the docs][ref] last.\n\nThe end.`;
            expect(prose(stream(text).parts)).toContain(`href="https://example.com/docs"`);
        });

        it(`leaves raw HTML open across the blocks it wraps`, () => {
            const text = `<details><summary>More</summary>\n\n${paragraphs(80)}</details>\n\nAfter it.\n\nThe end.`;
            const { parts } = stream(text);
            const holder = document.createElement(`div`);
            holder.innerHTML = prose(parts);
            expect(holder.querySelectorAll(`details > p`)).toHaveLength(80);
        });

        it(`keeps a document's metadata at its top and nowhere else`, () => {
            const text = `---\ntitle: "Notes"\n---\n\n${paragraphs(80)}The end.`;
            const html = prose(stream(text).parts);
            expect(html.match(/<[a-z]+ class="md-frontmatter"/g)).toHaveLength(1);
            expect(html.indexOf(`md-frontmatter`)).toBeLessThan(html.indexOf(`Paragraph 0 `));
        });

        // A picture's bytes and the workspace tree its links resolve against arrive while the answer is still being written.
        it(`draws a closed run again when what its decorator read changes, and only that run`, () => {
            const landed = ref(false);
            let decorated = 0;
            const streaming = createEngineStream((fragment) => {
                decorated += 1;
                const image = fragment.querySelector(`img`);
                image?.setAttribute(`src`, landed.value ? `blob:here` : `data:,`);
            });
            const text = `![shot](a.png)\n\n${paragraphs(120)}`;
            for (let end = 97; end < text.length; end += 97) {
                streaming.render(text.slice(0, end));
            }
            const before = streaming.render(text);
            expect(runs(before)).toBeGreaterThan(3);
            expect(prose(before)).toContain(`data:,`);
            const settled = decorated;

            landed.value = true;
            const after = streaming.render(text);
            expect(prose(after)).toContain(`blob:here`);
            expect(after.slice(1)).toEqual(before.slice(1));
            // The picture's run and the tail, which every frame parses.
            expect(decorated - settled).toBe(2);
        });

        it(`hands back the same figure once its run has closed`, () => {
            const streaming = createEngineStream();
            const opening = "Intro.\n\n```mermaid\nflowchart LR\n    a --> b\n```\n\n";
            const figureIn = (parts: RenderedMarkdown): RenderedMarkdown[number] | undefined => parts.find((part) => part.kind === `figure`);
            const early = figureIn(streaming.render(`${opening}${paragraphs(60)}`));
            expect(early).toEqual(expect.any(Object));
            expect(figureIn(streaming.render(`${opening}${paragraphs(200)}`))).toBe(early);
        });
    });
});

// A live turn renders figures as it streams, since a diagram is often the last thing written and the turn runs on after
// it. Mermaid's own question is whether it can draw a body; this pins when a fence becomes a figure as the text grows.
describe(`streaming a document with a figure in it`, () => {
    const DIAGRAM = '```mermaid\nflowchart LR\n    a["One"] --> b["Two"]\n```';

    it(`leaves a half-written fence as prose, so no diagram is drawn from a partial body`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const parts = stream.render('Here it is.\n\n```mermaid\nflowchart LR\n    a["One"] -->');
        expect(parts.every((part) => part.kind === `html`)).toBe(true);
        expect(prose(parts)).toContain(`flowchart LR`);
    });

    // A closed fence with nothing after it would never settle, holding it as arrow syntax until the turn ends.
    it(`draws a closed fence the answer ends on, without waiting for a block after it`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const parts = stream.render(`Here it is.\n\n${DIAGRAM}`);
        expect(parts.filter((part) => part.kind === `figure`)).toHaveLength(1);
        expect(prose(parts)).toContain(`Here it is.`);
        expect(prose(parts)).not.toContain(`flowchart LR`);
    });

    // A figure comes back by identity while its prefix is unchanged, so mermaid never redraws, re-imports its
    // grammars, or flashes its placeholder mid-answer.
    it(`hands back the same figure as the turn writes on`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const before = stream.render(`Intro.\n\n${DIAGRAM}\n\nAfter.\n\nStill wri`);
        const after = stream.render(`Intro.\n\n${DIAGRAM}\n\nAfter.\n\nStill writing here`);
        const figure = before.find((part) => part.kind === `figure`);
        expect(figure).toEqual(expect.any(Object));
        expect(after.find((part) => part.kind === `figure`)).toBe(figure);
    });

    it(`cuts the document into runs around the figure, in reading order`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const parts = stream.render(`Intro.\n\n${DIAGRAM}\n\nAfter.\n\nTail`);
        expect(parts.map((part) => part.kind)).toEqual([`html`, `figure`, `html`, `html`]);
        expect(runs(parts)).toBe(3);
        expect(prose(parts.slice(0, 1))).toContain(`Intro.`);
        expect(prose(parts.slice(2))).toContain(`After.`);
    });
});

// A shared `highlightVersion` bump invalidates every markdown computed reading it, so an unbatched bump re-renders
// once per block. Bounded two ways: MAX_HIGHLIGHT_BLOCKS scheduled at most, and the bump waits for the batch to drain.
describe(`code block highlighting is bounded`, () => {
    const doc = (blocks: number): string =>
        Array.from({ length: blocks }, (_, i) => `Prose ${i}\n\n\`\`\`ts\nexport const thing${i} = ${i};\n\`\`\`\n`).join(`\n`);

    it(`re-renders a heavily fenced document a bounded number of times, not once per block`, async () => {
        const source = doc(400);
        let renders = 0;
        const stop = watchEffect(
            () => {
                renderMarkdown(source);
                renders += 1;
            },
            { flush: `sync` },
        );
        // A timer fires only once the loop yields; the storm ran in microtasks, so reaching here matters too.
        await new Promise((resolve) => setTimeout(resolve, 500));
        stop();
        // One initial render, plus at most a couple as colour batches settle.
        expect(renders).toBeLessThanOrEqual(5);
        expect(renders).toBeGreaterThan(0);
    });
});

// A finished message holds its parse: colour landing re-runs only the code-block swap, never marked and DOMPurify, since
// every mounted message with a code block re-renders on each bump.
describe(`a finished message's parse`, () => {
    it(`survives its highlights landing: the render re-runs, the parse does not`, async () => {
        const body = useMarkdown(`Prose.\n\n\`\`\`ts\nexport const kept = 1;\n\`\`\`\n`, false);
        let renders = 0;
        const before = markdownParseCount();
        const stop = watchEffect(
            () => {
                void body.value;
                renders += 1;
            },
            { flush: `sync` },
        );
        // Shiki's own line markup, absent from the plain fallback.
        await waitFor(() => expect(prose(body.value)).toContain(`class="line"`));
        stop();
        expect(renders).toBeGreaterThan(1);
        expect(markdownParseCount() - before).toBe(1);
    });
});

// One delegated listener on the container, bound to press and click, over markup living inside v-html. Exists because a
// streaming re-render can swap the pressed button before release, so a plain click handler would silently miss.
describe(`code block copy`, () => {
    const surface = (html: string): HTMLElement => {
        const container = document.createElement(`div`);
        container.className = `md-prose`;
        container.innerHTML = html;
        container.addEventListener(`pointerdown`, copyCodeFromEvent);
        container.addEventListener(`click`, copyCodeFromEvent);
        document.body.replaceChildren(container);
        return container;
    };

    // jsdom has no clipboard; this stub resolves like a granted one and records what was written.
    const written: string[] = [];
    beforeEach(() => {
        written.length = 0;
        Object.defineProperty(navigator, `clipboard`, {
            configurable: true,
            value: {
                writeText: (text: string): Promise<void> => {
                    written.push(text);
                    return Promise.resolve();
                },
            },
        });
    });

    const press = (button: Element, init: MouseEventInit = {}): void => {
        button.dispatchEvent(new MouseEvent(`pointerdown`, { bubbles: true, ...init }));
    };

    it(`copies the block's code on the press`, async () => {
        const container = surface(renderMarkdown("```ts\nexport const pressed = 1;\n```"));
        press(container.querySelector(`.md-code-copy`) as Element);
        await Promise.resolve();
        expect(written).toEqual([`export const pressed = 1;`]);
    });

    it(`still copies when the block's DOM is replaced before the mouse comes up`, async () => {
        const source = "```ts\nexport const streamed = 2;\n```";
        const container = surface(renderMarkdown(source));
        press(container.querySelector(`.md-code-copy`) as Element);
        // Simulates the render that lands between press and release: a whole new subtree.
        container.innerHTML = renderMarkdown(`${source}\n\nAnd the next sentence arrives.`);
        container.dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await Promise.resolve();
        // Once: the trailing click asks for the same text again, absorbed by the already-copied state.
        expect(written).toEqual([`export const streamed = 2;`]);
    });

    it(`shows the acknowledgment on the renders that follow, not by poking the button`, async () => {
        const source = "```ts\nexport const flashed = 3;\n```";
        const container = surface(renderMarkdown(source));
        press(container.querySelector(`.md-code-copy`) as Element);
        await Promise.resolve();
        // The pressed button is gone in a live turn; the render itself carries the copied state.
        const after = renderMarkdown(source);
        expect(after).toContain(`md-code-copied`);
        expect(after).toContain(`>Copied</button>`);
        // Only the block that was copied: a document's other blocks are untouched by it.
        expect(renderMarkdown("```ts\nexport const other = 4;\n```")).not.toContain(`md-code-copied`);
    });

    it(`ignores a press that is not the primary button`, async () => {
        const container = surface(renderMarkdown("```ts\nexport const rightClicked = 5;\n```"));
        press(container.querySelector(`.md-code-copy`) as Element, { button: 2 });
        await Promise.resolve();
        expect(written).toEqual([]);
    });

    // Chrome refuses a clipboard write from an unfocused document, so the module-global `navigator` fails when the
    // button is in another realm. The write goes through the button's own window; an iframe stands in for that realm.
    it(`writes through the window the button lives in, not this realm's`, async () => {
        const frame = document.createElement(`iframe`);
        document.body.appendChild(frame);
        const other = frame.contentWindow as Window & typeof globalThis;
        const outThere: string[] = [];
        Object.defineProperty(other.navigator, `clipboard`, {
            configurable: true,
            value: {
                writeText: (text: string): Promise<void> => {
                    outThere.push(text);
                    return Promise.resolve();
                },
            },
        });
        const container = other.document.createElement(`div`);
        container.innerHTML = renderMarkdown("```ts\nexport const elsewhere = 7;\n```");
        container.addEventListener(`pointerdown`, copyCodeFromEvent);
        other.document.body.replaceChildren(container);

        (container.querySelector(`.md-code-copy`) as HTMLElement).dispatchEvent(new other.MouseEvent(`pointerdown`, { bubbles: true }));
        await Promise.resolve();

        expect(outThere).toEqual([`export const elsewhere = 7;`]);
        expect(written).toEqual([]);
    });

    it(`works from the keyboard, where a click is the only event raised`, async () => {
        const container = surface(renderMarkdown("```ts\nexport const keyed = 6;\n```"));
        (container.querySelector(`.md-code-copy`) as HTMLElement).dispatchEvent(new MouseEvent(`click`, { bubbles: true }));
        await Promise.resolve();
        expect(written).toEqual([`export const keyed = 6;`]);
    });
});

// A table is the one block whose SPACING the reader judges before the words: prose.css sizes the columns, and this
// pass (markdown/tables.ts) gives it the facts CSS cannot read — where a token may break, which column is numeric.
describe(`tables`, () => {
    const table = (markdown: string): HTMLTableElement => {
        const container = document.createElement(`div`);
        container.innerHTML = renderMarkdown(markdown);
        return container.querySelector(`table`) as HTMLTableElement;
    };
    const cells = (rendered: HTMLTableElement, selector: string): HTMLElement[] => [...rendered.querySelectorAll<HTMLElement>(selector)];

    it(`breaks a long path at its separators, and nowhere else`, () => {
        const cell = table(`| Where |\n| --- |\n| /history/transcripts/solid-condor-urdu.jsonl |`).querySelector(`td`)!;

        expect(cell.querySelectorAll(`wbr`).length).toBe(4);
        expect([...cell.childNodes].filter((node) => node.nodeType === 3).map((node) => node.textContent)).toEqual([
            `/`,
            `history/`,
            `transcripts/`,
            `solid-condor-urdu.`,
            `jsonl`,
        ]);
    });

    it(`leaves the text itself untouched, so the cell copies out as it was written`, () => {
        const path = `${WORKSPACE_ROOT}/${STATE_DIR}/records/artifacts/image.png`;
        expect(table(`| Where |\n| --- |\n| ${path} |`).querySelector(`td`)!.textContent).toBe(path);
    });

    it(`keeps a short token whole — a flag is a unit, not a place to wrap`, () => {
        const rendered = table(`| Flag | What |\n| --- | --- |\n| \`--budget\` | Caps the answer |`);

        expect(rendered.querySelectorAll(`wbr`).length).toBe(0);
        expect(rendered.querySelector(`code`)!.textContent).toBe(`--budget`);
    });

    it(`adds no break after a hyphen, which already breaks on its own`, () => {
        expect(table(`| Id |\n| --- |\n| solid-condor-urdu-and-then-some |`).querySelectorAll(`wbr`).length).toBe(0);
    });

    it(`marks the cell whose token no column can place, and only that one`, () => {
        const rendered = table(
            `| Commit | Tree |\n| --- | --- |\n| \`2882b90fc\` | \`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\` |`,
        );

        expect(cells(rendered, `td[data-md-break]`).map((cell) => cell.textContent)).toEqual([
            `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`,
        ]);
    });

    it(`reads a numeric column right, header included`, () => {
        const rendered = table(`| Package | Files |\n| --- | --- |\n| _sandbox | 1544 |\n| _editor | 707 |`);

        expect(cells(rendered, `[align="right"]`).map((cell) => cell.textContent)).toEqual([`Files`, `1544`, `707`]);
    });

    it(`says which columns are a few characters wide and which hold sentences, header included`, () => {
        const rendered = table(`| Step | Relay | Note |\n| --- | --- | --- |\n| 1 | K1, then K2 or K3 | Hold until the cone has bent halfway |`);

        expect(cells(rendered, `th`).map((cell) => cell.getAttribute(`data-md-col`))).toEqual([`short`, null, `text`]);
        expect(cells(rendered, `td`).map((cell) => cell.getAttribute(`data-md-col`))).toEqual([`short`, null, `text`]);
    });

    it(`counts a percentage, a sign and a currency as numbers, and a version or a time as words`, () => {
        const rendered = table(
            `| Cost | Coverage | Version | Active |\n| --- | --- | --- | --- |\n| $4.36 | +1.4% | 1.2.3 | 20:42 |\n| $18.02 | -0.2% | 4.5.6 | 21:03 |`,
        );

        expect(cells(rendered, `thead [align="right"]`).map((cell) => cell.textContent)).toEqual([`Cost`, `Coverage`]);
    });

    it(`leaves a numeric column alone where the markdown aligned it itself`, () => {
        const rendered = table(`| N |\n| :--- |\n| 1 |\n| 2 |`);

        expect(rendered.querySelector(`th`)!.getAttribute(`align`)).toBe(`left`);
        expect(cells(rendered, `[align="right"]`)).toEqual([]);
    });

    it(`keeps the markdown's own centring through the sanitizer`, () => {
        expect(table(`| A |\n| :---: |\n| x |`).querySelector(`th`)!.getAttribute(`align`)).toBe(`center`);
    });

    it(`touches nothing outside a table: a path in a paragraph is prose, not a column`, () => {
        expect(renderMarkdown(`See /history/transcripts/solid-condor-urdu.jsonl for the record.`)).not.toContain(`<wbr>`);
    });
});

// The `---` block a document may open with. Left to marked it is a rule plus a setext heading, which makes the file's
// metadata its largest type and the first entry in the outline rail.
describe(`document metadata`, () => {
    const POST = `---\ntitle: "One worktree per agent"\ntags: ["engineering"]\n---\n\nThe working tree is what breaks.\n`;

    it(`renders the block as metadata rather than as a heading and a rule`, () => {
        const html = renderMarkdown(POST);

        expect(html).toContain(`class="md-frontmatter"`);
        expect(html).toContain(`<dt>title</dt><dd>One worktree per agent</dd>`);
        expect(html).not.toContain(`<h2`);
        expect(html).not.toContain(`<hr>`);
    });

    it(`leaves the document after it as the prose it is`, () => {
        expect(renderMarkdown(POST)).toContain(`<p>The working tree is what breaks.</p>`);
    });

    it(`keeps a rule in the middle of a document a rule`, () => {
        const html = renderMarkdown(`Intro.\n\n---\n\nOutro.\n`);

        expect(html).toContain(`<hr>`);
        expect(html).not.toContain(`md-frontmatter`);
    });

    it(`leaves metadata quoted inside a fenced block as code`, () => {
        expect(renderMarkdown("```md\n---\ntitle: x\n---\n```")).not.toContain(`md-frontmatter`);
    });

    it(`renders a document that is only metadata`, () => {
        const html = renderMarkdown(`---\nname: review\n---\n`);

        expect(html).toContain(`<dt>name</dt><dd>review</dd>`);
        expect(html).not.toContain(`---`);
    });

    it(`survives the sanitizer with a value that is markup`, () => {
        const html = renderMarkdown(`---\ntitle: <img src=x onerror=alert(1)>\n---\n\nBody.\n`);

        expect(html).not.toContain(`<img`);
        expect(html).toContain(`&lt;img`);
    });

    it(`draws no header until the closing fence has streamed in`, () => {
        const stream = createStreamingMarkdown(() => undefined);

        expect(prose(stream.render(`---\ntitle: "One worktree`))).not.toContain(`md-frontmatter`);
        expect(prose(stream.render(POST))).toContain(`md-frontmatter`);
    });
});

// Finished prose parses once per window, not once per mount: a chat reopened, a phone switching tabs, a page of older
// turns — each used to parse every message again. Only while the tree its links resolved against stands.
describe(`finished prose across mounts`, () => {
    it(`parses the same words once for every surface showing them`, () => {
        const words = `Parsed once across mounts: \`src/app/main.ts\` changed.`;
        const before = markdownParseCount();
        void useMarkdown(words, false).value;
        void useMarkdown(words, false).value;
        expect(markdownParseCount() - before).toBe(1);

        // Whose workspace the words are about is part of what a parse means: another agent's copy links elsewhere.
        void useMarkdown(words, false, `agent-2`).value;
        expect(markdownParseCount() - before).toBe(2);
    });

    // The picture cache lets go of pictures nothing shows, and revokes their addresses with them.
    it(`never draws a picture from an address its cache has let go`, () => {
        const held = ref(`blob:first`);
        const picture = (): string => held.value;
        const words = `Look at this: ![shot](shots/a.png)`;
        expect(prose(useMarkdown(words, false, undefined, picture).value)).toContain(`src="blob:first"`);

        held.value = `blob:second`;
        expect(prose(useMarkdown(words, false, undefined, picture).value)).toContain(`src="blob:second"`);
    });
});
