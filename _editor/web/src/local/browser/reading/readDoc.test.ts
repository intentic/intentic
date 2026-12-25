import "@intentic/testing/dom";
import { readDoc } from "./readDoc";
import { wordsOf } from "./readingDoc";

const url = `https://harbour.example/tides/today`;
const LINE = `The tide comes in twice a day, and twice a day the harbour is another place, as whoever forgot a rope finds out. `;
const html = (body: string, head = ``): string => `<!doctype html><html lang="en"><head><title>High water</title>${head}</head><body>${body}</body></html>`;
const ARTICLE = `<nav><a href="/">Home</a></nav><article><h1>High water</h1><p class="byline">Ann Keeper</p><p>${LINE.repeat(4)}</p><p>${LINE.repeat(4)}<a href="../ports">Ports</a></p></article><script>document.title = "ran"</script>`;

it(`makes a document of a page's article, its title said once and none of its code run`, async () => {
    const doc = await readDoc({ url, kind: `html`, text: html(ARTICLE, `<meta property="og:site_name" content="The Harbour">`) });
    expect(doc).toMatchObject({ title: `High water`, site: `The Harbour`, lang: `en` });
    expect(doc?.blocks.some((block) => block.kind === `heading`)).toBe(false);
    const said = JSON.stringify(doc?.blocks);
    expect(said).toContain(`https://harbour.example/ports`);
    expect(said).not.toMatch(/Home|document\.title/u);
    expect(document.title).not.toBe(`ran`);
});

it(`reads the addresses of a page from where that page says they are`, async () => {
    const doc = await readDoc({ url, kind: `html`, text: html(ARTICLE, `<base href="https://cdn.example/a/b/">`) });
    expect(JSON.stringify(doc?.blocks)).toContain(`https://cdn.example/a/ports`);
});

it.each([
    [`High water | Harbour`, `<article><h1>High water</h1>`, `High water`],
    [`High water | The Harbour News of the North`, `<article><h1>High water</h1>`, `High water`],
    [`High water at noon | Harbour`, `<h1>High water at noon</h1><article>`, `High water at noon`],
    [`Harbour: high water at noon`, `<h1>Harbour</h1><article>`, `Harbour: high water at noon`],
])(`calls a page titled "%s" by its own name`, async (title, headed, name) => {
    const text = html(ARTICLE.replace(`<article><h1>High water</h1>`, headed)).replace(`<title>High water</title>`, `<title>${title}</title>`);
    expect((await readDoc({ url, kind: `html`, text }))?.title).toBe(name);
});

it(`takes a site's own Markdown as it said it`, async () => {
    const text = `---\ntitle: High water\nauthor: Ben Keeper\ndate: 2026-11-02\n---\n\n# High water\n\n${LINE.repeat(3)}\n\n- one\n- [ports](../ports)\n\n\`\`\`js\nconst a = 1;\n\`\`\`\n\n<script>x()</script>\n`;
    const doc = await readDoc({ url, kind: `markdown`, text });
    expect(doc).toMatchObject({ title: `High water`, byline: `Ben Keeper`, site: `harbour.example`, published: new Date(2026, 10, 2).getTime() });
    expect(doc?.blocks.map(({ kind }) => kind).slice(0, 3)).toEqual([`paragraph`, `list`, `code`]);
    expect(doc?.blocks[2]).toMatchObject({ text: `const a = 1;`, lang: `js` });
    expect(JSON.stringify(doc?.blocks)).toContain(`https://harbour.example/ports`);
});

it(`calls Markdown with no title of its own by its first heading`, async () => {
    const doc = await readDoc({ url, kind: `markdown`, text: `# Low water\n\n${LINE.repeat(3)}` });
    expect(doc?.title).toBe(`Low water`);
    const [first] = doc?.blocks ?? [];
    expect(first?.kind === `paragraph` ? wordsOf(first.of) : ``).toContain(`The tide comes in`);
});

it(`finds nothing to read in a page that is a form, or that a script writes`, async () => {
    expect(await readDoc({ url, kind: `html`, text: html(`<div id="root"></div><script>render()</script>`) })).toBeUndefined();
    expect(await readDoc({ url, kind: `html`, text: html(`<form><label>Name <input></label><button>Send</button></form>`) })).toBeUndefined();
});
