import type { Item } from "./wire";

/* WHAT A STRANGER MAY DRAW HERE. A description or a comment is markdown whoever could open the issue wrote, and the kit
   renders it sanitized: no script runs. This keeps the rest of it to what a document needs. Nothing of its own look (a
   `style` or one of the app's classes could lay a false button over the board), nothing to fill in, no picture fetched for
   somebody the project does not know (the request tells its server who reads, and when), and every link leaves for the forge
   it was written on, in a tab that is not told where from. */

export interface ForgeMarkup {
    // The item's page: what a relative link is relative to.
    readonly page: string;
    // Whether its pictures are drawn; otherwise each is a link to it.
    readonly pictures: boolean;
    // What a picture that is not drawn is called, before the words it has.
    readonly pictureWord: string;
}

// How GitHub says somebody may write to the repository. GitLab says nothing, so only the account's own words are known there.
const KNOWN: ReadonlySet<string> = new Set([`OWNER`, `MEMBER`, `COLLABORATOR`]);
export const picturesOf = ({ own, association }: Pick<Item, `own` | `association`>): boolean => own || KNOWN.has(association ?? ``);

// Gone with what they hold: a look, a drawing, a form's fields, a dialog (an open one stands over the page), and media, which
// would fetch as a picture does.
const DROPPED = `style, link, meta, svg, math, dialog, button, select, textarea, video, audio, source, track, input:not([type="checkbox"])`;
const KEPT_ATTRIBUTES: ReadonlySet<string> = new Set(
    `href src alt title width height align valign colspan rowspan start value type checked disabled open lang dir`.split(` `),
);
// The markdown engine's own marks: its code blocks' placeholders, a table's columns, a document's metadata.
const engineOwn = (name: string, value: string): boolean => name.startsWith(`data-md-`) || (name === `class` && value.split(` `).every((word) => word.startsWith(`md-`)));

const addressOf = (href: string, page: string): string | undefined => {
    const url = URL.canParse(href, page) ? new URL(href, page) : undefined;
    return url !== undefined && [`https:`, `http:`, `mailto:`].includes(url.protocol) ? url.href : undefined;
};

const leave = (link: HTMLAnchorElement, address: string): void => {
    link.href = address;
    link.target = `_blank`;
    link.rel = `noopener noreferrer nofollow`;
};

const drawPicture = (picture: HTMLImageElement, { page, pictures, pictureWord }: ForgeMarkup): void => {
    const address = addressOf(picture.getAttribute(`src`) ?? ``, page);
    if (pictures && address !== undefined) {
        picture.src = address;
        picture.setAttribute(`loading`, `lazy`);
        picture.setAttribute(`referrerpolicy`, `no-referrer`);
        return;
    }
    const words = picture.alt.trim();
    if (address === undefined || picture.closest(`a`) !== null) {
        picture.replaceWith(words === `` ? pictureWord : words);
        return;
    }
    const link = picture.ownerDocument.createElement(`a`);
    link.textContent = words === `` ? pictureWord : `${pictureWord}: ${words}`;
    leave(link, address);
    picture.replaceWith(link);
};

/** The markdown engine's pass over one text of the forge, after it is sanitized and before it is drawn. */
export const forgeMarkup =
    (markup: ForgeMarkup) =>
    (fragment: DocumentFragment): void => {
        for (const element of fragment.querySelectorAll(DROPPED)) {
            element.remove();
        }
        for (const element of fragment.querySelectorAll(`*`)) {
            // Their names, not `attributes` itself: that list is live, and one taken out of it is one passed over.
            for (const name of element.getAttributeNames()) {
                if (!KEPT_ATTRIBUTES.has(name) && !engineOwn(name, element.getAttribute(name) ?? ``)) {
                    element.removeAttribute(name);
                }
            }
        }
        for (const box of fragment.querySelectorAll(`input`)) {
            box.disabled = true;
        }
        // The links first: a picture's own is written whole.
        for (const link of fragment.querySelectorAll(`a`)) {
            const address = addressOf(link.getAttribute(`href`) ?? ``, markup.page);
            if (link.hasAttribute(`href`) && address !== undefined) {
                leave(link, address);
            } else {
                link.replaceWith(...link.childNodes);
            }
        }
        for (const picture of fragment.querySelectorAll(`img`)) {
            drawPicture(picture, markup);
        }
    };
