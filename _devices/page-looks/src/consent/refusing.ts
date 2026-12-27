import AutoConsent, { type ConsentState, type ContentScriptMessage, type RuleBundle } from "@duckduckgo/autoconsent";

// TELLS A SITE NO where it asks about cookies: finds its notice and presses what refuses, by the rules DuckDuckGo's browsers
// go by (`@duckduckgo/autoconsent`), and where none knows the site, by a button that says so in one of many languages. It
// never presses one that agrees. Some thousand rules are for any site and a thousand more each for one, so the app hands
// over those for this address (`browser/blocker/consent.rs`).

export interface Asks {
    /** The rules for this document; none where nothing is to be refused. */
    rules(): Promise<RuleBundle | undefined>;
    /** What `code` comes to in the page's own world: some notices take an answer only from there. */
    run(code: string): Promise<boolean>;
    /** The site was told no. */
    refused(): void;
    /** Nothing more is asked of the notice, and whether it was answered. Said once, and once more where a late one was. */
    over(isAnswered: boolean): void;
}

/** A page with no notice by then has none, as far as hiding goes: one that comes later is still answered. */
const OVER_MS = 8000;
/** What answers a notice takes it away, and this long over it at the most. */
const CLEARS_MS = 1200;
/** Looked for this often, half a second apart at the least and as the page changes. */
const LOOKS = 20;
/** A notice in a frame is all there is in it, and is there at once. */
const LOOKS_IN_FRAME = 4;

const QUIET = { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false };
const BUSY: ReadonlySet<ConsentState["lifecycle"]> = new Set([`openPopupDetected`, `runningOptOut`]);

/** What it hides itself goes into sheets no page can find by looking through its own elements. */
class Sheets {
    private readonly before = new CSSStyleSheet();
    private readonly after = new CSSStyleSheet();

    private wear(): void {
        const own = [this.before, this.after];
        document.adoptedStyleSheets = [...document.adoptedStyleSheets.filter((sheet) => !own.includes(sheet)), ...own];
    }

    private add(sheet: CSSStyleSheet, rule: string): boolean {
        try {
            sheet.insertRule(rule, sheet.cssRules.length);
        } catch {
            // a selector this engine does not know.
            return false;
        }
        this.wear();
        return true;
    }

    prehide(selector: string): boolean {
        return this.add(this.before, `${selector}{opacity:0!important;z-index:-1!important;pointer-events:none!important}`);
    }

    undoPrehide(): void {
        this.before.replaceSync(``);
    }

    hide(selector: string, method?: string): boolean {
        const how = method === `opacity` ? `opacity:0` : `display:none`;
        return this.add(this.after, `${selector}{${how}!important;z-index:-1!important;pointer-events:none!important}`);
    }

    stylesheet(rules: string): boolean {
        // More than one may be written in it, and a sheet takes them one at a time.
        const read = new CSSStyleSheet();
        read.replaceSync(rules);
        return [...read.cssRules].map((rule) => this.add(this.after, rule.cssText)).some(Boolean);
    }
}

export const refuse = async (asks: Asks): Promise<void> => {
    const page = document;
    const isTop = window.top === window;
    const rules = await asks.rules();
    // The window may have gone on to another document meanwhile (page.ts).
    if (rules === undefined || page !== document) {
        asks.over(false);
        return;
    }
    let lifecycle: ConsentState["lifecycle"] = `loading`;
    let isOver = false;
    let isLate = false;
    const over = (isAnswered: boolean): void => {
        if (page === document && (!isOver || isAnswered)) {
            isOver = true;
            asks.over(isAnswered);
        }
    };
    const heard = async (message: ContentScriptMessage): Promise<void> => {
        switch (message.type) {
            case `eval`:
                await consent.receiveMessageCallback({ type: `evalResp`, id: message.id, result: await asks.run(message.code) });
                break;
            case `report`:
                lifecycle = message.state.lifecycle;
                // One that succeeded only led on to another notice; where it was the last, `autoconsentDone` says so.
                if (lifecycle === `nothingDetected` || lifecycle === `optOutFailed` || (isLate && lifecycle === `optOutSucceeded`)) {
                    over(false);
                }
                break;
            case `autoconsentDone`:
                // Some it can only hide.
                if (message.isCosmetic) {
                    over(false);
                } else {
                    asks.refused();
                    setTimeout(() => over(true), CLEARS_MS);
                }
                break;
            default:
        }
    };
    const consent = new AutoConsent(heard);
    const sheets = new Sheets();
    Object.assign(consent.domActions, {
        prehide: (selector: string) => sheets.prehide(selector),
        undoPrehide: () => sheets.undoPrehide(),
        hide: (selector: string, method?: string) => sheets.hide(selector, method),
        stylesheet: (rules: string) => sheets.stylesheet(rules),
    });
    consent.initialize(
        { autoAction: `optOut`, detectRetries: isTop ? LOOKS : LOOKS_IN_FRAME, heuristicMode: `reject`, detectMultipleCmps: true, logs: QUIET },
        rules,
    );
    setTimeout(() => {
        isLate = true;
        // One being answered says itself how that ended.
        if (!BUSY.has(lifecycle)) {
            over(false);
        }
    }, OVER_MS);
};
