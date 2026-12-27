// NOTICES THAT ASK ABOUT COOKIES, as the public lists name them: out of sight from the first moment, but still there, since
// one that is not there cannot be told no (refusing.ts). Once that is over, what is left of them is gone altogether.

/** Whether the notices are still being answered, are to go, or were told no and are the site's own again: it asks no more,
 *  and what it opens now the person asked for. */
type Stage = "asked" | "over" | "answered";

const WAITING = `opacity:0!important;pointer-events:none!important`;
const GONE = `display:none!important`;

const isShown = (selector: string): boolean => {
    try {
        return [...document.querySelectorAll(selector)].some((one) => one.getClientRects().length > 0);
    } catch {
        // a selector of another engine's: it hides nothing here either.
        return false;
    }
};

export class Veil {
    readonly sheet = new CSSStyleSheet();
    private readonly selectors = new Set<string>();
    private stage: Stage = `asked`;

    /** `layer` puts a rule where none of the page's own is over it. */
    constructor(private readonly layer: (rules: string) => string) {}

    add(selectors: Iterable<string>): void {
        if (this.stage === `answered`) {
            return;
        }
        const before = this.selectors.size;
        for (const selector of selectors) {
            this.selectors.add(selector);
        }
        if (this.selectors.size !== before) {
            this.draw();
        }
    }

    /** Nothing more is asked of them: they go. Not where one was answered, unless it is still there. */
    lift(isAnswered: boolean): void {
        if (this.stage === `answered`) {
            return;
        }
        if (isAnswered) {
            // As they are but for this sheet: one it took away already is not one the answer did.
            this.draw(WAITING);
            for (const selector of this.selectors) {
                if (!isShown(selector)) {
                    this.selectors.delete(selector);
                }
            }
        }
        this.stage = isAnswered ? `answered` : `over`;
        this.draw();
    }

    private draw(style = this.stage === `asked` ? WAITING : GONE): void {
        this.sheet.replaceSync(this.layer([...this.selectors].map((selector) => `${selector}{${style}}`).join(`\n`)));
    }
}
