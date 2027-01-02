import { formatDateTime } from "@intentic/ui/format";
import { t } from "@intentic/ui/i18n";
import { renderMarkdown } from "@intentic/ui/markdown";
import type { SavedEntry, SavedPart } from "./entries";
import { plainMarkdown } from "./words";

/* THE CONVERSATION AS ONE PLAIN ARTICLE: real headings, paragraphs, lists and tables, with no class or control of the
   app's in it. The paper, the web page and the Word file are this same article, each in its own dress. */

/** From how many prompts on a conversation is worth a list of them. */
export const CONTENTS_FROM = 4;

export interface SavedConversation {
    readonly title: string;
    // How long it is, when it was shared and what it holds, as the page says it over the first message.
    readonly facts: string;
    readonly entries: readonly SavedEntry[];
    // What was asked, in order: an entry's place is its place here.
    readonly asked: readonly string[];
}

export interface ArticleFiles {
    // A picture's address where the article is drawn, and its name.
    readonly picture: (path: string) => string | undefined;
    readonly called: (path: string) => string;
    // What stands for a page the agent showed; without it, the page is named and no more.
    readonly page?: ((path: string, title: string, height: number | undefined) => HTMLElement | undefined) | undefined;
}

type Held = Node | string;
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...held: readonly Held[]): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag);
    if (className !== ``) {
        element.className = className;
    }
    element.append(...held);
    return element;
};

const LINKED = /^(?:https?|mailto|tel):/iu;

// The kit's markup for a surface of the app, down to what it means: a code block without its bar and its button, no class
// and no identity of the app's, and only links that lead somewhere from a file.
const plain = (html: string): DocumentFragment => {
    const template = document.createElement(`template`);
    template.innerHTML = html;
    for (const block of template.content.querySelectorAll(`.md-code`)) {
        const code = block.querySelector(`code`);
        const lang = block.querySelector(`.md-code-lang`)?.textContent ?? ``;
        const pre = make(`pre`, ``, make(`code`, ``, ...(code?.childNodes ?? [])));
        if (lang !== ``) {
            pre.dataset[`lang`] = lang;
        }
        block.replaceWith(pre);
    }
    for (const element of template.content.querySelectorAll(`[class], [id], [tabindex]`)) {
        element.removeAttribute(`class`);
        element.removeAttribute(`id`);
        element.removeAttribute(`tabindex`);
    }
    for (const link of template.content.querySelectorAll(`a`)) {
        if (!LINKED.test(link.getAttribute(`href`) ?? ``)) {
            link.replaceWith(...link.childNodes);
        }
    }
    // A picture the answer named by address was never in the copy; its words stand for it, and nothing is fetched for it.
    for (const picture of template.content.querySelectorAll(`img`)) {
        picture.replaceWith(picture.alt);
    }
    return template.content;
};

const markdownBlock = (className: string, markdown: string): HTMLElement => make(`div`, className, plain(renderMarkdown(plainMarkdown(markdown))));

// As typed: a blank line parts two paragraphs, and every other line break stands.
const typedBlock = (text: string): HTMLElement =>
    make(
        `div`,
        `words typed`,
        ...text
            .trim()
            .split(/\n[ \t]*\n+/u)
            .map((paragraph) => make(`p`, ``, paragraph)),
    );

const stepBlock = ({ step }: Extract<SavedPart, { kind: "step" }>): HTMLElement => {
    const block = make(`div`, `step`);
    const line = make(`p`, `step-line`, make(`strong`, ``, step.name));
    for (const [tag, text] of [
        [`code`, step.about],
        [`small`, step.outcome],
    ] as const) {
        if (text !== undefined) {
            line.append(` `, make(tag, ``, text.replaceAll(/\s+/gu, ` `)));
        }
    }
    block.append(line);
    if (step.depth > 0) {
        block.dataset[`depth`] = String(Math.min(3, step.depth));
    }
    if (step.text !== ``) {
        block.append(markdownBlock(`step-held`, step.text));
    }
    return block;
};

const picturesBlock = (paths: readonly string[], files: ArticleFiles): readonly Held[] => {
    const drawn = paths.flatMap((path) => {
        const src = files.picture(path);
        if (src === undefined) {
            return [];
        }
        const picture = make(`img`, ``);
        picture.src = src;
        picture.alt = files.called(path);
        picture.dataset[`path`] = path;
        return [picture];
    });
    return drawn.length === 0 ? [] : [make(`div`, drawn.length === 1 ? `pictures` : `pictures several`, ...drawn)];
};

const partBlocks = (part: SavedPart, files: ArticleFiles): readonly Held[] => {
    switch (part.kind) {
        case `words`:
            return [part.typed ? typedBlock(part.text) : markdownBlock(`words`, part.text)];
        case `step`:
            return [stepBlock(part)];
        case `aside`:
            return [make(`p`, `aside`, part.text)];
        case `page`: {
            const drawn = files.page?.(part.path, part.title, part.height);
            const named = make(`p`, `aside`, t(`viewer.save.pageNamed`, { title: part.title }));
            return drawn === undefined ? [named] : [make(`div`, `page`, drawn, named)];
        }
        default:
            return picturesBlock(part.paths, files);
    }
};

const anchor = (place: number): string => `q${place}`;

const entrySection = (entry: SavedEntry, files: ArticleFiles): HTMLElement => {
    const who = make(`p`, `who`, make(`strong`, ``, entry.name));
    if (entry.at !== undefined && entry.speaker !== `agent`) {
        who.append(` `, make(`time`, ``, formatDateTime(entry.at)));
    }
    const section = make(`section`, entry.speaker, who, ...entry.parts.flatMap((part) => partBlocks(part, files)));
    if (entry.place !== undefined) {
        section.id = anchor(entry.place);
    }
    return section;
};

// A prompt on one line of paper, cut between words.
const LINE = 92;
const oneLine = (text: string): string => {
    const characters = [...text];
    return characters.length <= LINE ? text : `${characters.slice(0, LINE).join(``).replace(/\s+\S*$/u, ``)}…`;
};

const contentsOf = (asked: readonly string[]): readonly HTMLElement[] => {
    if (asked.length < CONTENTS_FROM) {
        return [];
    }
    const list = make(
        `ol`,
        ``,
        ...asked.map((line, index) => {
            const link = make(`a`, ``, oneLine(line));
            link.setAttribute(`href`, `#${anchor(index + 1)}`);
            return make(`li`, ``, link);
        }),
    );
    return [make(`nav`, `contents`, make(`p`, `who`, make(`strong`, ``, t(`viewer.save.contents`))), list)];
};

export const articleOf = ({ title, facts, entries, asked }: SavedConversation, files: ArticleFiles): HTMLElement =>
    make(
        `article`,
        ``,
        make(`header`, ``, make(`h1`, ``, title), make(`p`, `facts`, facts)),
        ...contentsOf(asked),
        ...entries.map((entry) => entrySection(entry, files)),
    );
