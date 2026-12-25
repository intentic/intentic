import { renderMarkdown, splitFrontmatter } from "@intentic/ui/markdown";
import type { LocalBrowserSource } from "../../../app/environments/localHost";
import { hostOf } from "../localTabs";
import { blocksOf } from "./blocksOf";
import { type Block, type ReadingDoc, wordsOf } from "./readingDoc";

/* WHAT A PAGE HAS TO SAY, made into a document (readingDoc.ts). A site that answers with Markdown said it itself. HTML is
   parsed into a tree nothing of which runs or loads, and what is the article of it is found as Firefox's reader view finds
   it (Mozilla's Readability). */

/** Fewer words than this is no page to read: a form, a list of links, a site that writes itself with a script. */
const LETTERS = 200;

const lettersIn = (blocks: readonly Block[]): number =>
    blocks.reduce((sum, block) => {
        switch (block.kind) {
            case `heading`:
            case `paragraph`:
                return sum + wordsOf(block.of).length;
            case `quote`:
                return sum + lettersIn(block.of);
            case `list`:
                return sum + block.items.reduce((of, item) => of + lettersIn(item), 0);
            case `code`:
                return sum + block.text.length;
            case `table`:
                return sum + block.rows.flat().reduce((of, cell) => of + wordsOf(cell).length, 0);
            default:
                return sum;
        }
    }, 0);

const said = (text: string | null | undefined): string | undefined => {
    const trimmed = text?.replace(/\s+/gu, ` `).trim();
    return trimmed === undefined || trimmed === `` ? undefined : trimmed;
};
const whenOf = (text: string | null | undefined): number | undefined => {
    // A day alone is that day where it is read, and not the evening before it west of Greenwich.
    const at = Date.parse(/^\d{4}-\d{2}-\d{2}$/u.test(text ?? ``) ? `${text}T00:00` : (text ?? ``));
    return Number.isFinite(at) ? at : undefined;
};
const directionOf = (text: string | null | undefined): `ltr` | `rtl` | undefined => (text === `rtl` || text === `ltr` ? text : undefined);

/** Its title is said above it once. */
const underTitle = (blocks: readonly Block[], title: string): readonly Block[] => {
    const at = blocks.findIndex((block) => block.kind === `heading`);
    const first = blocks[at];
    const same = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ``);
    return at >= 0 && at < 3 && first?.kind === `heading` && same(wordsOf(first.of)) === same(title) ? blocks.toSpliced(at, 1) : blocks;
};

const made = (doc: { readonly [Key in keyof ReadingDoc]: ReadingDoc[Key] | undefined } & { readonly title: string; readonly blocks: readonly Block[] }): ReadingDoc | undefined => {
    const blocks = underTitle(doc.blocks, doc.title);
    // SAFETY: only what was not said is left out.
    return lettersIn(blocks) < LETTERS ? undefined : ({ ...Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)), blocks } as ReadingDoc);
};

/** The page's title without its site's name beside it, where a heading of the page says which part of it is its own: one in
    the article, or as much of the title as a site's name is not. */
const ownName = (page: Document): string | undefined => {
    const title = said(page.title) ?? ``;
    return [...page.querySelectorAll(`h1`)]
        .map((heading) => ({ name: said(heading.textContent) ?? ``, isIn: heading.closest(`article, main`) !== null }))
        .filter(({ name, isIn }) => name !== `` && (title.startsWith(name) || title.endsWith(name)) && (isIn || name.length * 2 >= title.length))
        .toSorted((one, other) => other.name.length - one.name.length)[0]?.name;
};

const ADDRESSES = [`href`, `src`, `poster`, `data-src`, `data-original`, `data-lazy-src`] as const;
/** What finds the article writes out addresses as this window's own page would have them: they are written out before. */
const writtenOut = (page: Document, url: string): string => {
    const base = page.querySelector(`base[href]`)?.getAttribute(`href`);
    const from = base != null && URL.canParse(base, url) ? new URL(base, url).href : url;
    for (const element of page.querySelectorAll(ADDRESSES.map((name) => `[${name}]`).join(`, `))) {
        for (const name of ADDRESSES) {
            const written = element.getAttribute(name);
            if (written !== null && !/^\s*(?:data|javascript):/iu.test(written) && URL.canParse(written, from)) {
                element.setAttribute(name, new URL(written, from).href);
            }
        }
    }
    page.querySelectorAll(`base`).forEach((element) => element.remove());
    return from;
};

const fromHtml = async ({ url, text }: LocalBrowserSource): Promise<ReadingDoc | undefined> => {
    const { Readability } = await import(`@mozilla/readability`);
    const page = new DOMParser().parseFromString(text, `text/html`);
    const lang = said(page.documentElement.getAttribute(`lang`));
    const base = writtenOut(page, url);
    const name = ownName(page);
    // The names of its classes say which language a block of code is in.
    const article = new Readability(page, { keepClasses: true, serializer: (node) => node }).parse();
    if (!(article?.content instanceof Element)) {
        return undefined;
    }
    return made({
        title: name ?? said(article.title) ?? hostOf(url),
        byline: said(article.byline),
        site: said(article.siteName) ?? hostOf(url),
        published: whenOf(article.publishedTime),
        lang: said(article.lang) ?? lang,
        dir: directionOf(article.dir),
        blocks: blocksOf(article.content, base),
    });
};

const fromMarkdown = ({ url, text }: LocalBrowserSource): ReadingDoc | undefined => {
    const matter = splitFrontmatter(text);
    const field = (...names: readonly string[]): string | undefined =>
        said(matter?.matter.fields?.find(({ key }) => names.includes(key.toLowerCase()))?.values.join(`, `));
    const page = new DOMParser().parseFromString(renderMarkdown(matter?.rest ?? text), `text/html`);
    const blocks = blocksOf(page.body, url);
    const first = blocks.find((block) => block.kind === `heading`);
    return made({
        title: field(`title`) ?? (first?.kind === `heading` ? said(wordsOf(first.of)) : undefined) ?? hostOf(url),
        byline: field(`author`, `authors`, `byline`),
        site: hostOf(url),
        published: whenOf(field(`date`, `published`)),
        lang: field(`lang`, `language`),
        dir: undefined,
        blocks,
    });
};

/** The document `source` is, or nothing where there is none in it to read. */
export const readDoc = async (source: LocalBrowserSource): Promise<ReadingDoc | undefined> => (source.kind === `markdown` ? fromMarkdown(source) : fromHtml(source));
