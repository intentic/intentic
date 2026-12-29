import { isWithinLeft } from "./lines.js";

// WHAT A PAGE IS WRITTEN IN, said to the app: the language it gives itself and some of its words, by which the app finds out
// whether that is so (translate/tongues.rs) and whether it is one the person reads. Nothing of it goes any further.

export interface Written {
    readonly say: `written`;
    readonly page: string;
    readonly lang: string | null;
    readonly text: string;
}

/** So much is looked at, and with less than this the page has yet to write itself. */
const MOST = 3000;
const FEW = 300;
const LATER_MS = [1500, 5000];

function* textsOf(root: Node): Generator<Text> {
    for (const node of root.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
            yield node as Text;
        } else if (node instanceof Element && !isWithinLeft(node)) {
            if (node.shadowRoot !== null) {
                yield* textsOf(node.shadowRoot);
            }
            yield* textsOf(node);
        }
    }
}

/** Some of the words of `root`, from its beginning; `wordsOf` has what a text of it was before it was translated. */
const someOf = (root: Node | null, wordsOf: (node: Text) => string): string => {
    const some: string[] = [];
    let length = 0;
    for (const node of root === null ? [] : textsOf(root)) {
        const words = wordsOf(node).replaceAll(/\s+/gu, ` `).trim();
        if (words !== ``) {
            some.push(words);
            length += words.length + 1;
        }
        if (length >= MOST) {
            break;
        }
    }
    return some.join(` `).slice(0, MOST);
};

/** What the page is about says it better than what is round that, which is as often in the language of whoever made its site. */
const sampled = (wordsOf: (node: Text) => string): string => {
    const main = someOf(document.querySelector(`main, article, [role="main"]`), wordsOf);
    return main.length >= FEW ? main : someOf(document.body, wordsOf);
};

export class Writing {
    private said: string | undefined;
    private waits: ReturnType<typeof setTimeout>[] = [];

    constructor(
        private readonly say: (word: Written) => void,
        private readonly wordsOf: (node: Text) => string,
        private readonly lang: () => string | null,
    ) {}

    begin(): void {
        this.said = undefined;
        if (document.readyState === `loading`) {
            document.addEventListener(`DOMContentLoaded`, this.look, { once: true });
        } else {
            this.look();
        }
    }

    listen(): void {
        addEventListener(`pageshow`, this.back);
    }

    private readonly back = ({ persisted }: PageTransitionEvent): void => {
        if (persisted) {
            this.begin();
        }
    };

    /** The page went on to another address without a new document: what it has there comes a moment later. */
    readonly again = (): void => {
        this.said = undefined;
        this.later(0);
    };

    private later(from: number): void {
        this.waits.forEach(clearTimeout);
        this.waits = LATER_MS.slice(from).map((wait) => setTimeout(this.look, wait));
    }

    private readonly look = (): void => {
        const text = sampled(this.wordsOf);
        if (this.said === undefined && text.length < FEW) {
            this.later(0);
        }
        const word: Written = { say: `written`, page: location.href, lang: this.lang(), text };
        const said = JSON.stringify(word);
        // Once it has said enough, what the page changes is not its language.
        if (this.said === undefined || (said !== this.said && this.said.length < said.length)) {
            this.said = said;
            this.say(word);
        }
    };
}
