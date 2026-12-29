// WHAT THE PERSON TOOK OUT OF A SITE'S PAGES BY HAND (2026-12-29): a chat bubble, a banner, a box asking for an address. The
// app keeps a selector for each, by site, and hands a page those of its own as it begins; they hold whether or not adverts
// are let through there.

/** One of them, as `hidden.rs` keeps it. */
export interface Gone {
    readonly at: string;
    /** It stood over the page, which its site let nobody scroll meanwhile. */
    readonly frees?: boolean;
}

/** In a layer, an important rule is over every important one of the page's own. */
const LAYER = `h${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => (byte % 36).toString(36)).join(``)}`;
/** A page that sets the sheets it wears drops this one: looked after as the page changes, this often at most. */
const AGAIN_MS = 500;

const rulesOf = ({ at, frees }: Gone): string[] => [
    `${at}{display:none!important}`,
    // Only while the thing is there: a site may keep its pages from scrolling for reasons of its own.
    ...(frees === true ? [`html:has(${at}),html:has(${at})>body{overflow:auto!important;position:static!important}`] : []),
];

export class Hidden {
    private readonly page = document;
    private readonly sheet = new CSSStyleSheet();
    private watcher: MutationObserver | undefined;
    private waits = false;

    /** These are out, and nothing else. */
    set(gone: readonly Gone[]): void {
        const known = gone.filter(({ at }) => CSS.supports(`selector(${at})`));
        this.sheet.replaceSync(`@layer ${LAYER}{${known.flatMap(rulesOf).join(`\n`)}}`);
        this.watcher?.disconnect();
        this.watcher = undefined;
        if (known.length > 0) {
            this.wear();
            this.watcher = new MutationObserver(() => this.soon());
            this.watcher.observe(this.page, { childList: true, subtree: true });
        }
    }

    private soon(): void {
        if (this.waits) {
            return;
        }
        this.waits = true;
        setTimeout(() => {
            this.waits = false;
            this.wear();
        }, AGAIN_MS);
    }

    private wear(): void {
        // Its window may have gone on to another document (page.ts), which no sheet of this one can be worn by.
        if (this.page === document && !document.adoptedStyleSheets.includes(this.sheet)) {
            document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
        }
    }
}
