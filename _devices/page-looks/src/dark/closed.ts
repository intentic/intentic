// STYLESHEETS OF ANOTHER SITE'S, which the engine draws with and will not show the page. Their text is fetched again, which
// most answer from the cache, and stands in the page's as a sheet of ours just where theirs was; theirs is switched off.

export type FetchText = (url: string) => Promise<string | undefined>;

interface Stand {
    readonly theirs: CSSStyleSheet;
    readonly ours: CSSStyleSheet;
}

/** `text` as it reads from anywhere: the addresses in it are its own site's. */
const addressed = (text: string, base: string): string => {
    const whole = (address: string): string => {
        try {
            return /^(?:data:|#)/i.test(address) ? address : new URL(address, base).href;
        } catch {
            // allow(silent-catch): an address that is none is left as it was written.
            return address;
        }
    };
    return text
        .replace(/@charset\s+[^;]+;/gi, ``)
        .replace(
            /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/gi,
            (_, double?: string, single?: string, bare?: string) => `url("${whole(double ?? single ?? bare ?? ``)}")`,
        )
        .replace(/@import\s+(?:"([^"]+)"|'([^']+)')/gi, (_, double?: string, single?: string) => `@import url("${whole(double ?? single ?? ``)}")`);
};

// A page waits for its look no longer than this before it is shown without.
const HELD_MS = 1200;

export class ClosedSheets {
    private readonly stands: Stand[] = [];
    /** The text of each made here, which no element holds. */
    readonly sources = new WeakMap<CSSStyleSheet, string>();
    private readonly hold = new CSSStyleSheet();
    private waiting = 0;

    constructor(
        private readonly fetchText: FetchText,
        /** Ours is in: its rules are to be looked at. */
        private readonly arrived: () => void,
    ) {
        this.hold.replaceSync(`html{visibility:hidden!important}`);
    }

    add(sheet: CSSStyleSheet): void {
        const owner = sheet.ownerNode;
        if (sheet.href === null || !(owner instanceof Element)) {
            return;
        }
        this.waiting += 1;
        // Shown light for as long as its text takes, it would flash.
        if (document.readyState !== `complete`) {
            document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.hold];
            setTimeout(() => this.release(), HELD_MS);
        }
        void this.stand(sheet, sheet.href, owner).finally(() => {
            this.waiting -= 1;
            if (this.waiting === 0) {
                this.release();
            }
        });
    }

    private async stand(sheet: CSSStyleSheet, href: string, owner: Element): Promise<void> {
        const text = await this.fetchText(href);
        if (text === undefined || !owner.isConnected) {
            return;
        }
        const ours = document.createElement(`style`);
        ours.media = sheet.media.mediaText;
        ours.textContent = addressed(text, href);
        owner.after(ours);
        if (ours.sheet !== null && ours.sheet.cssRules.length > 0) {
            this.stands.push({ theirs: sheet, ours: ours.sheet });
            sheet.disabled = true;
            this.arrived();
            return;
        }
        // The page forbids styles written in it, which one that is made is not. It counts after all of the page's own: near
        // enough where a page's are all of another site's, as they are where it forbids this.
        ours.remove();
        const made = new CSSStyleSheet({ media: sheet.media.mediaText });
        made.replaceSync(addressed(text, href));
        this.sources.set(made, text);
        const root = owner.getRootNode() as Document | ShadowRoot;
        this.stands.push({ theirs: sheet, ours: made });
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, made].toSorted((a, b) => this.placeOf(a) - this.placeOf(b));
        sheet.disabled = true;
        this.arrived();
    }

    /** Where the sheet one stands in for is among the page's, whichever text came first. */
    private placeOf(ours: CSSStyleSheet): number {
        const theirs = this.stands.find((stand) => stand.ours === ours)?.theirs;
        return theirs === undefined ? Number.MAX_SAFE_INTEGER : [...document.styleSheets].indexOf(theirs);
    }

    private release(): void {
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== this.hold);
    }

    aside(): void {
        this.stands.forEach(({ theirs, ours }) => {
            theirs.disabled = false;
            ours.disabled = true;
        });
    }

    back(): void {
        this.stands.forEach(({ theirs, ours }) => {
            theirs.disabled = true;
            ours.disabled = false;
        });
    }
}
