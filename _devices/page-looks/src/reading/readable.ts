// WHETHER A PAGE IS ONE TO READ: an article, a post, a page of a manual, which the browser can then show as a document of its
// own (the app's browser/reading.rs). As Firefox tells one for its reader view: enough words in paragraphs, so a page of
// links, a form or an app is none.

export interface Reads {
    readonly say: `reads`;
    readonly page: string;
    readonly yes: boolean;
}

/** What is round an article and not in it, by the names sites give it. */
const ROUND =
    /-ad-|ai2html|banner|breadcrumbs|combx|comment|community|cover-wrap|disqus|extra|footer|gdpr|header|legends|menu|related|remark|replies|rss|shoutbox|sidebar|skyscraper|social|sponsor|supplemental|ad-break|agegate|pagination|pager|popup|yom-remote/iu;
const MAYBE = /and|article|body|column|content|main|mathjax|shadow/iu;
/** A paragraph shorter than this says nothing of what the page is. */
const SHORT = 140;
const ENOUGH = 20;

const isRound = (part: Element): boolean => {
    const named = `${part.className} ${part.id}`;
    return ROUND.test(named) && !MAYBE.test(named);
};

export const isReadable = (page: Document, at: Pick<Location, `pathname` | `protocol`>): boolean => {
    // The front of a site leads to what is read there.
    if (!/^https?:$/.test(at.protocol) || at.pathname === `/`) {
        return false;
    }
    let score = 0;
    for (const part of page.querySelectorAll(`p, pre, article`)) {
        if (isRound(part) || part.matches(`li p`) || part.checkVisibility?.() === false) {
            continue;
        }
        const { length } = (part.textContent ?? ``).trim();
        if (length >= SHORT) {
            score += Math.sqrt(length - SHORT);
        }
        if (score > ENOUGH) {
            return true;
        }
    }
    return false;
};

/** Looked at as the page is read, as it is there with all it has, and once more for one that writes itself. */
const LATER_MS = 2500;

export class Readable {
    private said: string | undefined;

    constructor(private readonly say: (word: Reads) => void) {}

    begin(): void {
        this.said = undefined;
        if (document.readyState === `loading`) {
            document.addEventListener(`DOMContentLoaded`, this.look, { once: true });
        } else {
            this.look();
        }
        if (document.readyState !== `complete`) {
            addEventListener(`load`, this.look, { once: true });
        }
        setTimeout(this.look, LATER_MS);
    }

    /** Gone back to, a page the engine held on to is there with nothing begun in it again. */
    listen(): void {
        addEventListener(`pageshow`, this.back);
    }

    private readonly back = ({ persisted }: PageTransitionEvent): void => {
        if (persisted) {
            this.again();
        }
    };

    /** The page went on to another address without a new document. */
    readonly again = (): void => {
        this.said = undefined;
        this.look();
        setTimeout(this.look, LATER_MS);
    };

    private readonly look = (): void => {
        const word: Reads = { say: `reads`, page: location.href, yes: isReadable(document, location) };
        const text = JSON.stringify(word);
        if (text !== this.said && (word.yes || this.said !== undefined)) {
            this.say(word);
        }
        this.said = text;
    };
}
