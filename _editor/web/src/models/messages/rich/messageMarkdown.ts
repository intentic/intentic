import { lexBlocks, lexInline, type MarkdownDecorator, type MarkdownToken } from "@intentic/ui/markdown";

// A CONTACT'S WORDS AS MARKDOWN. A message, a report and a task's lines are written by agents as often as by people, and
// agents write markdown; drawn as plain text it reads as a wall of asterisks. They go through the product's one engine
// (ui markdown/render.ts), and then through the pass here, which is stricter than any other surface's because the words
// are another sandbox's:
//
// - Only what markdown itself writes survives. The engine's sanitizer lets through whatever HTML a document carries with
//   its `style` and `class`, which is fine for a file in the reader's own workspace and not for a stranger: a `class`
//   would wear this app's own utilities (a box laid over the conversation), a `style` would fetch an address.
// - Nothing is fetched. A picture is drawn only when it names a file the message itself carries; any other becomes a link
//   to its address, since loading it would tell the sender when, and from where, the message was read.
// - A link says where it goes. One that leaves keeps its label, with its host beside it when the label does not name
//   that host, and opens in a tab of its own. Any other (a path, a place in this app, this machine's own ports) is no link
//   here at all: it would resolve against the reader's workspace or sandbox, not the sender's.

/** The kinds whose words a contact (or an agent here) wrote, drawn as markdown; every other kind's line stays plain. */
export const writesMarkdown = (kind: string): boolean => kind === `message` || kind === `report` || kind.startsWith(`task.`);

// Elements markdown writes, and the few the engine authors around them (a table's break points, a document's metadata).
const KEPT = new Set(
    `p br wbr strong b em i del s code pre kbd sub sup blockquote ul ol li h1 h2 h3 h4 h5 h6 hr a img table thead tbody tr th td input details summary div span dl dt dd`
        .toUpperCase()
        .split(` `),
);
// Elements dropped with everything in them: their text is not prose (a stylesheet) or they draw from an address.
const DROPPED = new Set(`STYLE SVG MATH VIDEO AUDIO SOURCE TRACK PICTURE TEMPLATE SELECT TEXTAREA BUTTON OPTION DATALIST MAP AREA CANVAS NOSCRIPT TITLE`.split(` `));
// The attributes an element may keep besides the engine's own `data-md-…` marks.
const ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
    A: [`href`],
    IMG: [`src`, `alt`, `title`],
    TH: [`align`],
    TD: [`align`],
    OL: [`start`],
    INPUT: [`type`, `checked`, `disabled`],
    DETAILS: [`open`],
};

const unwrap = (element: Element): void => element.replaceWith(...element.childNodes);

// One element, cut down to what markdown gives it: its engine marks, its own few attributes and the engine's classes.
const strip = (element: Element): void => {
    const kept = ATTRIBUTES[element.tagName] ?? [];
    // Its names copied first: the element's own list shrinks as attributes go.
    for (const name of Array.from(element.attributes, (attribute) => attribute.name)) {
        if (name === `class`) {
            const own = [...element.classList].filter((token) => token.startsWith(`md-`));
            if (own.length === 0) {
                element.removeAttribute(`class`);
            } else {
                element.setAttribute(`class`, own.join(` `));
            }
        } else if (!kept.includes(name) && !name.startsWith(`data-md-`)) {
            element.removeAttribute(name);
        }
    }
};

/** A file a picture's `src` names beside the message (`shot.png`, `./shot.png`), or undefined for any address. */
export const fileNamed = (src: string): string | undefined => {
    if (src === `` || /^(?:[a-z][a-z0-9+.-]*:|\/|#)/iu.test(src)) {
        return undefined;
    }
    try {
        const name = decodeURIComponent(src.split(/[?#]/u, 1)[0] ?? ``).replace(/^\.\//u, ``);
        return name === `` || name.includes(`/`) ? undefined : name;
    } catch {
        // allow(silent-catch): a malformed escape names no file, so the picture reads as its words.
        return undefined;
    }
};

// This machine's own ports: in the agent chat such a link opens the sandbox's preview, and a contact's would open the
// reader's, not the sender's.
const LOOPBACK = /^(?:localhost|.*\.localhost|0\.0\.0\.0|127(?:\.\d{1,3}){3}|\[::1?\])$/iu;

/** Where a link leaves to, when it does: a web address off this machine, or a mail address. */
export const outwardLink = (href: string): URL | undefined => {
    const url = URL.parse(href.trim());
    if (url === null) {
        return undefined;
    }
    if (url.protocol === `mailto:`) {
        return url;
    }
    return (url.protocol === `https:` || url.protocol === `http:`) && !LOOPBACK.test(url.hostname) ? url : undefined;
};

// What a link is known by beside its label: its host without `www.`, or a mail's address.
const destinationOf = (url: URL): string => (url.protocol === `mailto:` ? decodeURIComponent(url.pathname) : url.hostname.replace(/^www\./iu, ``));

const cleanLink = (anchor: Element): void => {
    const href = anchor.getAttribute(`href`) ?? ``;
    const url = outwardLink(href);
    const label = (anchor.textContent ?? ``).trim();
    if (url === undefined) {
        // No link here: its words stay, and where it pointed is said after them when they do not say it.
        if (href !== `` && !href.startsWith(`#`) && !label.includes(href)) {
            anchor.after(` (${href})`);
        }
        unwrap(anchor);
        return;
    }
    anchor.setAttribute(`href`, url.href);
    anchor.setAttribute(`target`, `_blank`);
    anchor.setAttribute(`rel`, `noopener noreferrer nofollow`);
    anchor.setAttribute(`title`, url.href);
    const destination = destinationOf(url);
    if (!label.toLowerCase().includes(destination.toLowerCase())) {
        const said = anchor.ownerDocument.createElement(`span`);
        said.className = `md-link-host`;
        said.textContent = destination;
        anchor.after(` `, said);
    }
};

/**
 * What a surface answers for a picture the words name by file: its address, undefined while its bytes are on their way,
 * or `null` when the message carries no picture of that name.
 */
export type MessagePicture = (name: string) => string | null | undefined;

// One transparent pixel: what a picture on its way draws, which asks nothing of anyone (markdownImages.ts).
const PENDING = `data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7`;

const cleanPicture = (image: Element, picture: MessagePicture | undefined): void => {
    const src = image.getAttribute(`src`) ?? ``;
    const alt = (image.getAttribute(`alt`) ?? ``).trim();
    const name = fileNamed(src);
    const drawn = name === undefined || picture === undefined ? null : picture(name);
    if (name !== undefined && drawn !== null) {
        image.setAttribute(`src`, drawn ?? PENDING);
        image.toggleAttribute(`data-md-pending`, drawn === undefined);
        image.setAttribute(`data-message-picture`, name);
        return;
    }
    // Not a file of this message: its address as a link when it has one out, its words otherwise.
    if (outwardLink(src) === undefined) {
        image.replaceWith(alt);
        return;
    }
    const link = image.ownerDocument.createElement(`a`);
    link.setAttribute(`href`, src);
    link.textContent = alt === `` ? src : alt;
    image.replaceWith(link);
    cleanLink(link);
};

// A task list's box, which markdown writes checked or not and never lets be pressed.
const cleanInput = (input: Element): void => {
    if (input.getAttribute(`type`) === `checkbox`) {
        input.setAttribute(`disabled`, ``);
    } else {
        input.remove();
    }
};

/** How wide the corner's time and ticks are, as the words' last line leaves room for them. */
export const META_ROOM = `--message-meta-room`;

/**
 * The pass over a message's sanitized words (the rules above), in place. `picture` draws the pictures the words name
 * among the message's own files; `room` leaves space at the end of a closing paragraph's last line, where the bubble
 * sets its time (as wide as the surface's `--message-meta-room`).
 */
export const messageDecorator =
    (options: { readonly picture?: MessagePicture; readonly room?: () => boolean } = {}): MarkdownDecorator =>
    (fragment) => {
        for (const element of fragment.querySelectorAll(`*`)) {
            if (!fragment.contains(element)) {
                continue;
            }
            if (DROPPED.has(element.tagName)) {
                element.remove();
            } else if (!KEPT.has(element.tagName)) {
                unwrap(element);
            } else {
                strip(element);
            }
        }
        // Pictures first: one that is not the message's own becomes a link, which is then cleaned as it is made.
        fragment.querySelectorAll(`img`).forEach((image) => cleanPicture(image, options.picture));
        fragment.querySelectorAll(`a:not([target])`).forEach(cleanLink);
        fragment.querySelectorAll(`input`).forEach(cleanInput);
        const last = fragment.lastElementChild;
        if (options.room?.() === true && last?.tagName === `P`) {
            const spacer = last.ownerDocument.createElement(`span`);
            spacer.setAttribute(`aria-hidden`, `true`);
            spacer.setAttribute(`style`, `display:inline-block;width:var(${META_ROOM})`);
            last.append(spacer);
        }
    };

// Every token under these, however a block nests them: a list's items, a table's cells, a paragraph's own.
const within = (tokens: readonly MarkdownToken[]): MarkdownToken[] =>
    tokens.flatMap((token) => [
        token,
        ...within(token.tokens ?? []),
        ...within(token.items ?? []),
        ...within([...(token.header ?? []), ...(token.rows ?? []).flat()].flatMap((cell) => cell.tokens)),
    ]);

/** The files the words name as pictures (`![chart](cohorts.png)`), in order, each once: what a message draws in place. */
export const picturesNamed = (text: string): string[] => {
    const names = within(lexBlocks(text) ?? []).flatMap((token) => (token.type === `image` && token.href !== undefined ? (fileNamed(token.href) ?? []) : []));
    return [...new Set(names)];
};

// Blocks that want the column's width rather than a chat bubble's: a table, code, a heading over sections.
const WIDE = new Set([`table`, `code`, `heading`, `hr`]);

/** What shape the words take: whether they hold a block a narrow bubble would cramp, and whether they end on a line of text. */
export const shapeOf = (text: string): { readonly wide: boolean; readonly endsOnLine: boolean } => {
    const blocks = (lexBlocks(text) ?? []).filter((token) => token.type !== `space`);
    const last = blocks.at(-1)?.type;
    return { wide: blocks.some((token) => WIDE.has(token.type)), endsOnLine: last === `paragraph` || last === `text` };
};

// One inline token's words: a code span's without its ticks, an escape's without its backslash, a picture's as nothing.
const wordsOf = (token: MarkdownToken): string => {
    switch (token.type) {
        case `codespan`:
            return token.raw.replace(/^`+\s?|\s?`+$/gu, ``);
        case `escape`:
            return token.raw.slice(1);
        case `image`:
        case `html`:
            return ``;
        case `br`:
            return ` `;
        default:
            return token.tokens === undefined ? token.raw : token.tokens.map(wordsOf).join(``);
    }
};

// What a block's marks leave in a line once its lines are run together: the marker the line opens with (a heading's, a
// quote's, a list item's), a heading's or a fence's anywhere, and a table's bars and rule.
const OPENING_MARK = /^(?:\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/u;
const INNER_MARK = /(?:^|\s)(?:#{1,6}(?=\s)|(?:```|~~~)\w*)/gu;
const TABLE_RULE = /\|?(?:\s*:?-{3,}:?\s*\|)+/gu;
const BARS = /\s*\|\s*/gu;

/**
 * A line of markdown as the words it says, for where a message is shown in one line (the list's last-said line): the
 * daemon hands the first of its words with the lines already run together, so a block's marks are taken out by shape.
 */
export const plainLine = (preview: string): string => {
    const unmarked = preview.replace(OPENING_MARK, ``).replace(INNER_MARK, ` `);
    // A table is told by its rule (`|---|---|`); bars in a line without one are the writer's own.
    const untabled = TABLE_RULE.test(unmarked) ? unmarked.replace(TABLE_RULE, ` `).replace(BARS, ` `) : unmarked;
    TABLE_RULE.lastIndex = 0;
    const tokens = lexInline(untabled);
    const words = tokens === undefined ? untabled : tokens.map(wordsOf).join(``);
    return words.replace(/\s+/gu, ` `).trim();
};
