// Needs jsdom: the decorator works on the sanitized DOM, and DOMPurify needs a real document to build it.
import "@intentic/testing/dom";
import { computed, shallowRef } from "vue";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { treeCache, treeCacheModule } from "../../testing/treeCache";

// The link half of the decorator reads the workspace tree's query for its container root, as does a prose picture named
// by its container path; empty unless a test seeds it.
jest.doMock("../queryPersistence", treeCacheModule);

const { PENDING_PICTURE } = await import("./markdownImages");
const { cachedParse } = await import("./useMarkdown");
const { renderParsedMarkdown } = await import("./renderMarkdown");
const { sizedPlaceholder } = await import("./pictureSizes");
const { fileLinkDecorator } = await import("./renderMarkdown");
const { renderMarkdown: renderEngine } = await import("@intentic/ui/markdown");

// What the surface draws a workspace path from: the files asked about, and a URL that lands when the test says so.
// Reactive like the app's picture cache (lazyByPath), since redrawing when the bytes land is part of what is pinned.
const landed = shallowRef<Readonly<Record<string, string>>>({});
const asked: string[] = [];
const draw = (path: string): string | undefined => {
    asked.push(path);
    return landed.value[path];
};

const renderIn = (dir: string, source: string): string => renderEngine(source, fileLinkDecorator({ dir, picture: draw }));

// Every picture's `src` as the document would draw it, in document order.
const sources = (html: string): (string | null)[] => {
    const holder = document.createElement(`div`);
    holder.innerHTML = html;
    return [...holder.querySelectorAll(`img`)].map((image) => image.getAttribute(`src`));
};

beforeEach(() => {
    landed.value = {};
    asked.length = 0;
    treeCache.clear();
});

const SHOT = `.intentic/records/artifacts/browser/shot.png`;

// What a picture asks the workspace for, in a document of a folder and in agent prose, which has none and reads from the root.
it.each<[string | undefined, string, string]>([
    [`docs/`, `./img/flow.png`, `docs/img/flow.png`],
    [`docs/guides/`, `../img/flow.png`, `docs/img/flow.png`],
    [`docs/`, `../logo.png`, `logo.png`],
    [``, `assets/../logo.png`, `logo.png`],
    // The file past a query or a fragment, an escaped name read back.
    [`docs/`, `img/a.png?raw=true`, `docs/img/a.png`],
    [`docs/`, `img/a.png#gh-dark-mode-only`, `docs/img/a.png`],
    [`docs/`, `img/my%20shot.png`, `docs/img/my shot.png`],
    [undefined, `./docs/img/flow.png`, `docs/img/flow.png`],
    // What an agent writes for a screenshot it took: left as written, the browser asked the app for \`/work/...\`.
    [undefined, `${WORKSPACE_ROOT}/${SHOT}`, SHOT],
])(`in %j, ![](%s) is drawn from %s once its bytes land`, (dir, src, path) => {
    const html = computed(() => renderEngine(`![x](${src})`, fileLinkDecorator({ dir, picture: draw })));
    expect(sources(html.value)).not.toEqual([src]);
    expect(asked).toEqual([path]);
    landed.value = { [path]: `blob:app/x` };
    expect(sources(html.value)).toEqual([`blob:app/x`]);
});

it.each<[string | undefined, string]>([
    [`docs/`, `../../secret.png`],
    [`docs/`, `img/../../../secret.png`],
    [`docs/`, `img/%E0%A4%A.png`],
    [undefined, `../secret.png`],
    [undefined, `/etc/secret.png`],
])(`in %j, draws nothing and asks nothing for %s, which no file of the workspace is, nor waits for it`, (dir, src) => {
    const html = renderEngine(`![x](${src})`, fileLinkDecorator({ dir, picture: draw }));
    expect([sources(html), html.includes(`data-md-pending`), asked]).toEqual([[``], false, []]);
});

it(`leaves a picture with an address of its own as written, and every one where no source was given`, () => {
    const own = [`https://example.com/a.png`, `data:image/png;base64,AAAA`, `//cdn.example.com/a.png`];
    for (const dir of [`docs/`, undefined]) {
        expect(sources(renderEngine(own.map((src) => `![x](${src})`).join(` `), fileLinkDecorator({ dir, picture: draw })))).toEqual(own);
    }
    expect(sources(renderEngine(`![flow](img/flow.png)`, fileLinkDecorator({ dir: `docs/` })))).toEqual([`img/flow.png`]);
    expect(asked).toEqual([]);
});

it(`stops waiting for a file with nothing to draw`, () => {
    const html = renderEngine(
        `![a](wait.png) ![b](gone.png)`,
        fileLinkDecorator({ dir: `docs/`, picture: (path) => (path === `docs/gone.png` ? null : undefined) }),
    );
    const holder = document.createElement(`div`);
    holder.innerHTML = html;
    expect([...holder.querySelectorAll(`img`)].map((image) => image.hasAttribute(`data-md-pending`))).toEqual([true, false]);
});

it(`redraws a chat message the parse cache holds once its picture lands`, () => {
    const scoped = (_scope: unknown, path: string): string | undefined => draw(path);
    const html = computed(() =>
        renderParsedMarkdown(cachedParse(`![shot](shots/redraw.png)`, undefined, scoped))
            .map((part) => (part.kind === `html` ? part.html : ``))
            .join(``),
    );
    expect(sources(html.value)).toEqual([PENDING_PICTURE]);
    landed.value = { "shots/redraw.png": `blob:app/redraw` };
    expect(sources(html.value)).toEqual([`blob:app/redraw`]);
    // Once drawn, the parse is held again rather than redone on every read.
    const parsed = cachedParse(`![shot](shots/redraw.png)`, undefined, scoped);
    expect(cachedParse(`![shot](shots/redraw.png)`, undefined, scoped)).toBe(parsed);
});

describe(`a picture offered in more than one version`, () => {
    const PICTURE = `<picture>\n  <source media="(prefers-color-scheme: dark)" srcset="img/dark.png">\n  <img src="img/light.png" alt="flow">\n</picture>`;

    const sourceOf = (html: string): { srcset: string | null; media: string | null } => {
        const holder = document.createElement(`div`);
        holder.innerHTML = html;
        const source = holder.querySelector(`source`);
        return { srcset: source?.getAttribute(`srcset`) ?? null, media: source?.getAttribute(`media`) ?? null };
    };

    it(`resolves a <source srcset> the way it resolves an <img src>`, () => {
        landed.value = { "docs/img/dark.png": `blob:app/dark`, "docs/img/light.png": `blob:app/light` };
        const html = renderIn(`docs/`, PICTURE);
        expect(sourceOf(html).srcset).toBe(`blob:app/dark`);
        expect(sources(html)).toEqual([`blob:app/light`]);
    });

    it(`keeps a candidate's width or density, and leaves out one whose bytes have not landed`, () => {
        landed.value = { "docs/img/a.png": `blob:app/a` };
        const html = renderIn(`docs/`, `<picture><source srcset="img/a.png 1x, img/b.png 2x, https://x.dev/c.png 3x"><img src="x.png"></picture>`);
        expect(sourceOf(html).srcset).toBe(`blob:app/a 1x, https://x.dev/c.png 3x`);
    });

    it(`picks the version for the app's look, not the operating system's`, () => {
        const inScheme = (scheme: `light` | `dark`): string | null =>
            sourceOf(renderEngine(PICTURE, fileLinkDecorator({ dir: `docs/`, picture: draw, scheme }))).media;
        expect(inScheme(`dark`)).toBe(`all`);
        expect(inScheme(`light`)).toBe(`not all`);
        // Without a look to answer to, the query is left for the browser.
        expect(sourceOf(renderIn(`docs/`, PICTURE)).media).toBe(`(prefers-color-scheme: dark)`);
    });
});

describe(`a picture this sandbox has drawn before`, () => {
    // The document as the page holds it, with each picture's bytes landed at the given natural size and its `load` fired.
    const loadIn = (html: string, width: number, height: number): void => {
        const holder = document.createElement(`div`);
        holder.innerHTML = html;
        document.body.append(holder);
        for (const image of holder.querySelectorAll(`img`)) {
            image.removeAttribute(`data-md-pending`);
            Object.defineProperty(image, `naturalWidth`, { value: width });
            Object.defineProperty(image, `naturalHeight`, { value: height });
            image.dispatchEvent(new Event(`load`));
        }
        holder.remove();
    };

    const imageIn = (html: string): HTMLImageElement | null => {
        const holder = document.createElement(`div`);
        holder.innerHTML = html;
        return holder.querySelector(`img`);
    };

    it(`waits in a placeholder of the size it last loaded at, not a guessed shape`, () => {
        const first = imageIn(renderIn(`notes/`, `![shot](shot.png)`));
        expect(first?.getAttribute(`src`)).toBe(PENDING_PICTURE);
        expect(first?.hasAttribute(`data-md-sized`)).toBe(false);
        expect(first?.dataset[`mdPicture`]).toBe(`notes/shot.png`);

        landed.value = { "notes/shot.png": `blob:app/shot` };
        loadIn(renderIn(`notes/`, `![shot](shot.png)`), 640, 480);

        landed.value = {};
        const again = imageIn(renderIn(`notes/`, `![shot](shot.png)`));
        expect(again?.getAttribute(`src`)).toBe(sizedPlaceholder({ width: 640, height: 480 }));
        expect(again?.hasAttribute(`data-md-pending`)).toBe(true);
        expect(again?.hasAttribute(`data-md-sized`)).toBe(true);
    });

    it(`keeps the placeholder's own size out of what it remembers`, () => {
        // A pending picture's load is its placeholder's, one pixel square, and says nothing about the picture.
        const holder = document.createElement(`div`);
        holder.innerHTML = renderIn(`other/`, `![x](x.png)`);
        document.body.append(holder);
        const image = holder.querySelector(`img`);
        Object.defineProperty(image, `naturalWidth`, { value: 1 });
        Object.defineProperty(image, `naturalHeight`, { value: 1 });
        image?.dispatchEvent(new Event(`load`));
        holder.remove();
        expect(imageIn(renderIn(`other/`, `![x](x.png)`))?.getAttribute(`src`)).toBe(PENDING_PICTURE);
    });
});
