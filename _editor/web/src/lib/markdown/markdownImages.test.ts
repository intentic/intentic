// Needs jsdom: the decorator works on the sanitized DOM, and DOMPurify needs a real document to build it.
import "@intentic/testing/dom";
import { computed, shallowRef } from "vue";
import { WORKSPACE_ROOT } from "@intentic/constants";
import { treeCache, treeCacheModule } from "../../testing/treeCache";

// The link half of the decorator reads the workspace tree's query for its container root, as does a prose picture named
// by its container path; empty unless a test seeds it.
jest.doMock("../queryPersistence", treeCacheModule);
const { workspaceTreeKeyFor } = await import("../files/workspaceTreeCache");

const { PENDING_PICTURE, picturePathIn, prosePicturePath } = await import("./markdownImages");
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

describe(`picturePathIn`, () => {
    it(`resolves a relative picture against the document's folder`, () => {
        expect(picturePathIn(`docs/`, `img/flow.png`)).toBe(`docs/img/flow.png`);
        expect(picturePathIn(`docs/`, `./img/flow.png`)).toBe(`docs/img/flow.png`);
        expect(picturePathIn(`docs/guides/`, `../img/flow.png`)).toBe(`docs/img/flow.png`);
    });

    it(`normalizes a root document's pictures too, rather than taking them as written`, () => {
        expect(picturePathIn(``, `./logo.png`)).toBe(`logo.png`);
        expect(picturePathIn(``, `assets/../logo.png`)).toBe(`logo.png`);
    });

    it(`never climbs out of the workspace, even by one level`, () => {
        expect(picturePathIn(``, `../secret.png`)).toBeUndefined();
        expect(picturePathIn(`docs/`, `../../secret.png`)).toBeUndefined();
        expect(picturePathIn(`docs/`, `img/../../../secret.png`)).toBeUndefined();
        // Up to the root and back down is inside.
        expect(picturePathIn(`docs/`, `../logo.png`)).toBe(`logo.png`);
    });

    it(`leaves every picture with an address of its own alone`, () => {
        for (const src of [
            `https://example.com/a.png`,
            `http://example.com/a.png`,
            `data:image/png;base64,AAAA`,
            `blob:https://app.example/1234`,
            `mailto:someone@example.com`,
            `#figure`,
            `//cdn.example.com/a.png`,
            `/absolute/a.png`,
            ``,
        ]) {
            expect(picturePathIn(`docs/`, src)).toBeUndefined();
        }
    });

    it(`reads the file past a query or a fragment, and decodes an escaped name`, () => {
        expect(picturePathIn(`docs/`, `img/a.png?raw=true`)).toBe(`docs/img/a.png`);
        expect(picturePathIn(`docs/`, `img/a.png#gh-dark-mode-only`)).toBe(`docs/img/a.png`);
        expect(picturePathIn(`docs/`, `img/my%20shot.png`)).toBe(`docs/img/my shot.png`);
        expect(picturePathIn(`docs/`, `img/%E0%A4%A.png`)).toBeUndefined();
    });
});

describe(`pictures in a previewed document`, () => {
    it(`asks for the picture's workspace path, with a neutral src until its bytes land`, () => {
        expect(sources(renderIn(`docs/`, `![flow](img/flow.png)`))).toEqual([PENDING_PICTURE]);
        expect(asked).toEqual([`docs/img/flow.png`]);
    });

    it(`draws the picture once its bytes have landed, and leaves an addressed one as written`, () => {
        landed.value = { "docs/img/flow.png": `blob:app/flow` };
        expect(sources(renderIn(`docs/`, `![flow](img/flow.png) ![web](https://example.com/a.png)`))).toEqual([
            `blob:app/flow`,
            `https://example.com/a.png`,
        ]);
        expect(asked).toEqual([`docs/img/flow.png`]);
    });

    it(`redraws the document when the bytes land, since the render read them`, () => {
        const html = computed(() => renderIn(`docs/`, `![flow](img/flow.png)`));
        expect(sources(html.value)).toEqual([PENDING_PICTURE]);
        landed.value = { "docs/img/flow.png": `blob:app/flow` };
        expect(sources(html.value)).toEqual([`blob:app/flow`]);
    });

    it(`asks for nothing outside the workspace, and draws nothing for it`, () => {
        expect(sources(renderIn(`docs/`, `![x](../../../etc/secret.png)`))).toEqual([``]);
        expect(asked).toEqual([]);
    });

    it(`leaves pictures alone where no source was given`, () => {
        expect(sources(renderEngine(`![flow](img/flow.png)`, fileLinkDecorator({ dir: `docs/` })))).toEqual([`img/flow.png`]);
        expect(sources(renderEngine(`![flow](img/flow.png)`, fileLinkDecorator({})))).toEqual([`img/flow.png`]);
        expect(asked).toEqual([]);
    });
});

describe(`pictures in agent prose`, () => {
    const seedRoot = (agent?: string): void => {
        treeCache.setQueryData(workspaceTreeKeyFor({ agent }), { root: WORKSPACE_ROOT, tree: [] });
    };
    const renderProse = (source: string, agent?: string): string => renderEngine(source, fileLinkDecorator({ agent, picture: draw }));

    it(`draws a picture named by its container path from the workspace, not from the app's own server`, () => {
        seedRoot();
        // What an agent writes for a screenshot it took: left as written, the browser asked the app for `/work/...`.
        const shot = `${WORKSPACE_ROOT}/.intentic/records/artifacts/browser/before-dark.png`;
        expect(sources(renderProse(`| Before |\n|---|\n| ![before](${shot}) |`))).toEqual([PENDING_PICTURE]);
        expect(asked).toEqual([`.intentic/records/artifacts/browser/before-dark.png`]);
        landed.value = { ".intentic/records/artifacts/browser/before-dark.png": `blob:app/before` };
        expect(sources(renderProse(`![before](${shot})`))).toEqual([`blob:app/before`]);
    });

    it(`reads a relative picture from the workspace's root, since prose has no folder`, () => {
        expect(sources(renderProse(`![flow](./docs/img/flow.png)`))).toEqual([PENDING_PICTURE]);
        expect(asked).toEqual([`docs/img/flow.png`]);
    });

    it(`resolves a container path in the conversation's own copy`, () => {
        seedRoot(`egg-1`);
        expect(prosePicturePath(`${WORKSPACE_ROOT}/shots/a.png`, { agent: `egg-1` })).toBe(`shots/a.png`);
    });

    it(`reads a container path before any tree has loaded, as a phone's chat never loads one`, () => {
        expect(sources(renderProse(`![x](${WORKSPACE_ROOT}/a.png)`))).toEqual([PENDING_PICTURE]);
        expect(asked).toEqual([`a.png`]);
    });

    it(`draws nothing, and asks nothing, for a file outside the workspace`, () => {
        seedRoot();
        expect(sources(renderProse(`![x](/etc/secret.png) ![y](../secret.png)`))).toEqual([``, ``]);
        expect(asked).toEqual([]);
    });

    it(`leaves a picture with an address of its own as written`, () => {
        expect(sources(renderProse(`![a](https://example.com/a.png) ![b](data:image/png;base64,AAAA) ![c](//cdn.example.com/c.png)`))).toEqual([
            `https://example.com/a.png`,
            `data:image/png;base64,AAAA`,
            `//cdn.example.com/c.png`,
        ]);
        expect(asked).toEqual([]);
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

describe(`a picture whose bytes are on their way`, () => {
    const pending = (html: string): boolean[] => {
        const holder = document.createElement(`div`);
        holder.innerHTML = html;
        return [...holder.querySelectorAll(`img`)].map((image) => image.hasAttribute(`data-md-pending`));
    };

    it(`is marked pending until they land, and a file with nothing to draw is not`, () => {
        const answers: Record<string, string | null> = { "docs/gone.png": null };
        const drawFrom = (path: string): string | null | undefined => answers[path];
        const render = (): string => renderEngine(`![a](wait.png) ![b](gone.png) ![c](https://x.dev/c.png)`, fileLinkDecorator({ dir: `docs/`, picture: drawFrom }));
        expect(pending(render())).toEqual([true, false, false]);
        answers[`docs/wait.png`] = `blob:app/wait`;
        expect(pending(render())).toEqual([false, false, false]);
    });

    it(`is never pending when it climbs out of the workspace, since nothing will ever land`, () => {
        expect(pending(renderIn(`docs/`, `![x](../../../etc/secret.png)`))).toEqual([false]);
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

    it(`draws a placeholder whose natural size is the picture's`, () => {
        const svg = decodeURIComponent(sizedPlaceholder({ width: 1200, height: 300 }).replace(`data:image/svg+xml,`, ``));
        expect(svg).toBe(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="300"/>`);
    });
});
