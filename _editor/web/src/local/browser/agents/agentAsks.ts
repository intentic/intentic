import { oneLine } from "@intentic/base/one-line";
import type { useT } from "@intentic/ui/i18n";
import type { LocalBrowserAsk, LocalBrowserDeed } from "../../../app/environments/localHost";
import { shownAddress, shownSite } from "./agentSites";

// What a sandbox's agents ask in this browser, in the reader's language: the app hands each question over in parts.

export type AskAnswer = `read` | `act` | `yes` | `no`;

type T = ReturnType<typeof useT>;

export interface AskWords {
    readonly question: string;
    /** The agent's own reason, or the address it is on. Never translated, being somebody's words. */
    readonly said?: string;
    /** What a yes comes to, where the question does not say it. */
    readonly means?: string;
}

// A page chose these words and an agent typed these: long enough to be told apart, short enough to leave the answers in sight.
const LONGEST = 120;
const clipped = (text: string): string => oneLine(text, LONGEST);

const deedAsked = ({ kind, what = ``, text = ``, submit }: LocalBrowserDeed, name: string, t: T): string => {
    const named = { name, what: clipped(what), text: clipped(text) };
    switch (kind) {
        case `click`:
            return t(`local.browser.asks.click`, named);
        case `type`:
            return submit === true ? t(`local.browser.asks.typeEnter`, named) : t(`local.browser.asks.type`, named);
        case `choose`:
            return t(`local.browser.asks.choose`, named);
        case `press`:
            return t(`local.browser.asks.press`, named);
        case `secret`:
            return t(`local.browser.asks.secret`, named);
        case `upload`:
            return t(`local.browser.asks.upload`, named);
        case `try`:
            // Its text is how many minutes a yes holds; none where each script is asked about.
            return text === `` ? t(`local.browser.asks.try`, named) : t(`local.browser.asks.tryFor`, { name, count: Number(text) }, Number(text));
        default:
            // One a newer file server asks about, which this page has no words for.
            return t(`local.browser.asks.other`, named);
    }
};

export const askWords = (ask: LocalBrowserAsk, t: T): AskWords => {
    const { name } = ask;
    switch (ask.kind) {
        case `site`:
            return { question: t(`local.browser.asks.site`, { name, site: shownSite(ask.site) }), said: clipped(ask.why) };
        case `signIn`: {
            const site = shownSite(ask.site);
            return { question: t(`local.browser.asks.signIn`, { name, site }), means: t(`local.browser.asks.signInMeans`, { site }) };
        }
        case `lend`: {
            const site = shownSite(ask.site);
            return {
                question: t(`local.browser.asks.lend`, { name, site, account: clipped(ask.account) }),
                means: t(`local.browser.asks.lendMeans`, { site }),
            };
        }
        case `script`: {
            const { name: script, description, sites } = ask.script;
            const named = { name, script: clipped(script) };
            return {
                question: ask.update ? t(`local.browser.asks.scriptUpdate`, named) : t(`local.browser.asks.script`, named),
                ...(description === `` ? {} : { said: clipped(description) }),
                // Every site, however many: a yes is to all of them.
                means: t(`local.browser.asks.scriptMeans`, { sites: sites.map(shownSite).join(`, `) }),
            };
        }
        case `pair`:
            return { question: t(`local.browser.asks.pair`, { name, host: ask.host }), means: t(`local.browser.asks.pairMeans`) };
        case `deed`:
            return {
                question: deedAsked(ask.deed, name, t),
                said: URL.canParse(ask.about) ? shownAddress(ask.about) : ask.about,
                ...(ask.deed.kind === `try` ? { means: t(`local.browser.asks.tryMeans`) } : {}),
            };
    }
};

/** The answers a question takes, the yes last. */
export const answersOf = (ask: LocalBrowserAsk, t: T): readonly { readonly answer: AskAnswer; readonly label: string }[] => {
    const no = { answer: `no`, label: t(`ui.action.no`) } as const;
    switch (ask.kind) {
        case `site`:
            return [no, { answer: `read`, label: t(`local.browser.agentsRead`) }, { answer: `act`, label: t(`local.browser.agentsAct`) }];
        case `signIn`:
            return [no, { answer: `yes`, label: t(`local.browser.asks.handOver`) }];
        case `lend`:
            return [no, { answer: `yes`, label: t(`ui.action.signIn`) }];
        case `script`:
            return [no, { answer: `yes`, label: ask.update ? t(`ui.action.update`) : t(`local.browser.asks.install`) }];
        case `pair`:
            return [no, { answer: `yes`, label: t(`local.browser.asks.letIn`) }];
        case `deed`:
            return [no, { answer: `yes`, label: t(`local.browser.asks.allow`) }];
    }
};
