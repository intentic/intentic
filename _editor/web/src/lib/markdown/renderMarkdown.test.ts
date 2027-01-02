// Needs jsdom: DOMPurify has no `sanitize` under node, and happy-dom strips tags but keeps `<script>` content, worse
// than nothing. Only this file needs a document; the rest of the suite stays on node.
import "@intentic/testing/dom";
import { computed, ref, watchEffect } from "vue";
import { copyCodeFromEvent, createStreamingMarkdown as createEngineStream, highlightsSettled, renderMarkdown as renderEngine } from "@intentic/ui/markdown";
import { waitFor } from "@intentic/testing/bun";
import { createStreamingMarkdown, markdownParseCount, renderMarkdown, type RenderedMarkdown, settledEnd } from "./renderMarkdown";
import { useMarkdown } from "./useMarkdown";

// A rendered document is a list of parts: prose runs as HTML, figures as data. These read it as a reader would see
// it: which run is which. `prose` is not the whole document; a figure has no html.
const prose = (parts: RenderedMarkdown): string => parts.flatMap((part) => (part.kind === `html` ? [part.html] : [])).join(``);
const runs = (parts: RenderedMarkdown): number => parts.filter((part) => part.kind === `html`).length;
const figureIn = (parts: RenderedMarkdown): RenderedMarkdown[number] | undefined => parts.find((part) => part.kind === `figure`);
// The rendered document as the page holds it.
const page = (html: string): HTMLElement => {
    const holder = document.createElement(`div`);
    holder.innerHTML = html;
    return holder;
};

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

// Colour hasn't landed on a first render (grammar loads on demand); that fallback is the state asserted here.
it(`renders each fenced block as inert code, with nothing left of the placeholder it was swapped in for`, () => {
    const html = renderMarkdown("```html\n<script>alert(1)</script>\n```\n\n```\nplain\n```");
    expect([...page(html).querySelectorAll(`.md-code code`)].map((code) => code.textContent?.trim())).toEqual([`<script>alert(1)</script>`, `plain`]);
    expect(html).not.toContain(`data-md-code`);
});

// A fence info is what an author wrote (`jsonc`, a figure's `stats`), not a grammar id: colour proves it was mapped.
it.each([`\`\`\`jsonc\n{ "a": 1 } // and a comment\n\`\`\``, `\`\`\`stats\n{ "items": [{ "label": "Files", "value": "70" }] }\n\`\`\``])(
    `colours %j as the JSON it is`,
    async (source) => {
        const html = computed(() => renderMarkdown(source));
        await waitFor(() => expect(html.value).toContain(`--shiki-dark:`));
    },
);

// A whole answer that is only a block marker parses to markup with no visible text, an empty bubble: its source shows.
it.each([`4.`, `1)`, `#`, `-`, `>`])(`shows a bare %s as the text it is, streamed or whole`, (source) => {
    for (const html of [renderMarkdown(source), prose(createStreamingMarkdown(() => undefined).render(source))]) {
        expect(page(html).textContent?.trim()).toBe(source);
    }
});

it.each([`---`, `![a](x.png)`, "```\n\n```", `4. four`])(`leaves markup that shows by itself alone: %j`, (source) => {
    expect(page(renderMarkdown(source)).querySelector(`hr, img, .md-code, ol`)).not.toBeNull();
});

describe(`streaming split`, () => {
    it.each([
        [`a paragraph the next block has not confirmed`, `Hello there.\n\n`, ``],
        [`a paragraph it has`, `Hello there.\n\nNext`, `Hello there.\n\n`],
        [`a blank line inside an open fence, which is content`, "Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;\n", "Intro\n\n"],
        [`a closed fence`, "```ts\nconst a = 1;\n```\n\nAfter", "```ts\nconst a = 1;\n```\n\n"],
        [`two list blocks, which would restart an ordered list at 1`, `1. first\n\n2. second\n\n3. third`, ``],
        [`a paragraph a list follows`, `Steps:\n\n- one\n`, `Steps:\n\n`],
        [`an indented continuation line`, `- item\n\n    continued body\n`, ``],
    ])(`settles as far as is final for %s`, (_what, text, settled) => {
        expect(text.slice(0, settledEnd(text, 0))).toBe(settled);
    });

    // Byte-identical prevents Vue from patching that v-html, preserving the DOM, and any text selected in it, while
    // the tail keeps writing.
    it(`renders the settled part byte-identically across frames and only grows the tail`, () => {
        const stream = createStreamingMarkdown(() => undefined);
        const first = stream.render(`Done paragraph.\n\nStill wri`);
        const second = stream.render(`Done paragraph.\n\nStill writing here`);
        expect(first[0]).toEqual(second[0]);
        expect(prose(second.slice(1))).toBe(`<p>Still writing here</p>\n`);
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
        const paragraph = (index: number): string =>
            `Paragraph ${index} says what changed in \`file${index}.ts\` and **why**, at an ordinary length.\n\n`;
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

        it(`never touches a closed run again`, () => {
            const streaming = createEngineStream();
            const early = streaming.render(paragraphs(120));
            const late = streaming.render(paragraphs(240));
            expect(early.length).toBeGreaterThan(2);
            // Everything but the run still taking blocks and the tail.
            const closed = early.slice(0, -2);
            expect(late.slice(0, closed.length)).toEqual([...closed]);
        });

        it.each([
            [
                `every kind of block`,
                `${[
                    paragraph(1),
                    `## A heading\n\n`,
                    `- one\n- two\n\n`,
                    `1. first\n\n2. second\n\n   a paragraph inside it\n\n3. third\n\n`,
                    "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n",
                    `| a | b |\n|---|---|\n| 1 | 2 |\n\n`,
                    `> quoted\n> twice\n\n`,
                    `---\n\n`,
                ]
                    .join(``)
                    .repeat(30)}The end.`,
            ],
            [
                `a list still growing as a run closes`,
                `${paragraphs(20)}${Array.from({ length: 80 }, (_, index) => `${index + 1}. item number ${index + 1} of a long list\n\n`).join(``)}After the list.\n\nThe end.`,
            ],
            [`a link defined at the very end`, `See [the docs][ref] first.\n\n${paragraphs(80)}[ref]: https://example.com/docs\n\nThe end.`],
            [`a link defined far above`, `[ref]: https://example.com/docs\n\n${paragraphs(80)}See [the docs][ref] last.\n\nThe end.`],
            [`metadata at its top`, `---\ntitle: "Notes"\n---\n\n${paragraphs(80)}The end.`],
        ])(`writes the same markup as the whole answer rendered at once: %s`, (_what, text) => {
            const { parts } = stream(text);
            expect(runs(parts)).toBeGreaterThan(1);
            expect(markup(prose(parts))).toBe(markup(renderEngine(text)));
        });

        it(`leaves raw HTML open across the blocks it wraps`, () => {
            const text = `<details><summary>More</summary>\n\n${paragraphs(80)}</details>\n\nAfter it.\n\nThe end.`;
            const { parts } = stream(text);
            expect(page(prose(parts)).querySelectorAll(`details > p`)).toHaveLength(80);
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
            const early = figureIn(streaming.render(`${opening}${paragraphs(60)}`));
            expect(early).toEqual(expect.any(Object));
            expect(figureIn(streaming.render(`${opening}${paragraphs(200)}`))).toBe(early);
        });
    });
});

// A live turn renders figures as it streams, since a diagram is often the last thing written and the turn runs on after
// it. A half-written fence is prose, so no diagram is drawn from a partial body; a closed one is a figure at once, with
// nothing after it, and comes back by identity so mermaid never redraws it as the turn writes on.
it(`draws a streamed diagram once, when its fence closes`, () => {
    const stream = createStreamingMarkdown(() => undefined);
    const opening = 'Intro.\n\n```mermaid\nflowchart LR\n    a["One"] -->';
    expect(prose(stream.render(opening))).toContain(`flowchart LR`);
    const closed = `${opening} b["Two"]\n\`\`\``;
    expect(stream.render(closed).map((part) => part.kind)).toEqual([`html`, `figure`]);
    const before = stream.render(`${closed}\n\nAfter.\n\nStill wri`);
    expect(before.map((part) => part.kind)).toEqual([`html`, `figure`, `html`, `html`]);
    expect(figureIn(stream.render(`${closed}\n\nAfter.\n\nStill writing here`))).toBe(figureIn(before));
});

// A shared `highlightVersion` bump invalidates every markdown computed reading it, so an unbatched bump re-renders
// once per block. Bounded two ways: MAX_HIGHLIGHT_BLOCKS scheduled at most, and the bump waits for the batch to drain.
describe(`code block highlighting is bounded`, () => {
    const doc = (blocks: number): string =>
        Array.from({ length: blocks }, (_, i) => `Prose ${i}\n\n\`\`\`ts\nexport const thing${i} = ${i};\n\`\`\`\n`).join(`\n`);

    it(`re-renders a heavily fenced document a bounded number of times, not once per block`, async () => {
        const source = doc(400);
        let renders = 0;
        let html = ``;
        const stop = watchEffect(
            () => {
                html = renderMarkdown(source);
                renders += 1;
            },
            { flush: `sync` },
        );
        await waitFor(() => expect(html).toContain(`class="line"`));
        stop();
        // One initial render, plus at most a couple as colour batches settle.
        expect(renders).toBeLessThanOrEqual(5);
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

// The pass that gives a table the facts CSS cannot read: where a token may break, which column is numeric.
describe(`tables`, () => {
    const table = (markdown: string): HTMLElement => page(renderMarkdown(markdown));
    const texts = (rendered: HTMLElement, selector: string): (string | null)[] =>
        [...rendered.querySelectorAll(selector)].map((cell) => cell.textContent);

    it(`breaks a long path at its separators alone, copying out as it was written`, () => {
        const path = `/history/transcripts/solid-condor-urdu.jsonl`;
        const rendered = table(`| Where | Id | Flag |\n| --- | --- | --- |\n| ${path} | solid-condor-urdu-and-then-some | \`--budget\` |`);
        const pieces = [...rendered.querySelector(`td`)!.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
        expect(pieces.map((node) => node.textContent)).toEqual([`/`, `history/`, `transcripts/`, `solid-condor-urdu.`, `jsonl`]);
        // A hyphen already breaks on its own, and a flag is a unit.
        expect(rendered.querySelectorAll(`wbr`)).toHaveLength(pieces.length - 1);
        expect(texts(rendered, `td`)).toEqual([path, `solid-condor-urdu-and-then-some`, `--budget`]);
    });

    it(`reads a column of numbers right, header included, and versions, times and what the markdown aligned as they stand`, () => {
        const rendered = table(
            `| Cost | Coverage | Version | Active | N |\n| --- | --- | --- | --- | :--- |\n| $4.36 | +1.4% | 1.2.3 | 20:42 | 1 |\n| $18.02 | -0.2% | 4.5.6 | 21:03 | 2 |`,
        );
        expect(texts(rendered, `[align="right"]`)).toEqual([`Cost`, `Coverage`, `$4.36`, `+1.4%`, `$18.02`, `-0.2%`]);
        expect(texts(rendered, `th[align="left"]`)).toEqual([`N`]);
    });
});

// The `---` block a document may open with. Left to marked it is a rule plus a setext heading, which makes the file's
// metadata its largest type and the first entry in the outline rail.
describe(`document metadata`, () => {
    it(`is drawn apart from the document after it, markup in a value kept inert`, () => {
        const rendered = page(renderMarkdown(`---\ntitle: <img src=x onerror=alert(1)>\n---\n\nThe working tree.\n`));
        expect(rendered.querySelector(`.md-frontmatter dd`)?.textContent).toBe(`<img src=x onerror=alert(1)>`);
        expect(rendered.querySelector(`h2, hr, img`)).toBeNull();
        expect(rendered.querySelector(`p`)?.textContent).toBe(`The working tree.`);
    });
    it.each([`Intro.\n\n---\n\nOutro.\n`, "```md\n---\ntitle: x\n---\n```", `---\ntitle: "One worktree`])(`is not read into %j`, (source) => {
        expect(prose(createStreamingMarkdown(() => undefined).render(source))).not.toContain(`md-frontmatter`);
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

// A file saved from a page is written once: it waits for the colours of every block asked for, and for nothing else.
it(`settles when the last highlight asked for has landed, and at once when none was`, async () => {
    await highlightsSettled();
    const code = [1, 2, 3].map((each) => `\`\`\`ts\nconst settled = ${each};\n\`\`\``).join(`\n\n`);
    expect(renderMarkdown(code)).not.toContain(`--shiki-dark:`);
    await Promise.all([highlightsSettled(), highlightsSettled()]);
    expect(page(renderMarkdown(code)).querySelectorAll(`pre .line`)).toHaveLength(3);
});
