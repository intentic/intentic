import { type AutoConsentCMPRule, type CompactCMPRuleset, decodeRules, encodeRules } from "@duckduckgo/autoconsent";
import published from "@duckduckgo/autoconsent/rules/compact-rules.json";
import { OURS } from "./ours.js";

// The rules by which sites are told no, as `page/consent.json` in the app's bundle: two thousand, half of them for one site
// each. The app picks a page's by its address (`browser/blocker/consent.rs`) and reads nothing else of them, so what is
// handed on is here in the text it is handed on as.

export interface Refusals {
    /** For any page, and for any frame of one. */
    readonly page: string;
    readonly frame: string;
    readonly sites: readonly {
        /** The addresses it is for, as a regular expression. */
        readonly at: string;
        readonly page: boolean;
        readonly frame: boolean;
        readonly rule: string;
    }[];
}

/** What the app's own reader of expressions does not know (Rust's `regex`): such a rule goes to every page, and looks itself. */
const looksAround = /\(\?<?[=!]/;

/** Without its own test, and written out: the library reads each field only as it is asked for it. */
const plain = ({ name, runContext, cosmetic, intermediate, prehideSelectors, detectCmp, detectPopup, optOut, minimumRuleStepVersion }: AutoConsentCMPRule): AutoConsentCMPRule => ({
    name,
    ...(runContext === undefined ? {} : { runContext }),
    ...(cosmetic === undefined ? {} : { cosmetic }),
    ...(intermediate ? { intermediate } : {}),
    ...(prehideSelectors === undefined ? {} : { prehideSelectors }),
    ...(minimumRuleStepVersion === undefined ? {} : { minimumRuleStepVersion }),
    detectCmp,
    detectPopup,
    optOut,
    optIn: [],
});

export const refusals = (): Refusals => {
    // SAFETY: the shape the package's own reader is given it in; a file of JSON says less of its tuples.
    const rules = [...OURS, ...decodeRules(published as unknown as CompactCMPRuleset)].map(plain);
    const isOnPage = ({ runContext }: AutoConsentCMPRule): boolean => runContext?.main !== false;
    const isInFrame = ({ runContext }: AutoConsentCMPRule): boolean => runContext?.frame === true;
    const at = ({ runContext }: AutoConsentCMPRule): string | undefined => {
        const pattern = runContext?.urlPattern;
        return pattern === undefined || looksAround.test(pattern) ? undefined : pattern;
    };
    const anywhere = rules.filter((rule) => at(rule) === undefined);
    const written = (some: AutoConsentCMPRule[]): string => JSON.stringify(encodeRules(some, null, { selfTests: false }));
    return {
        page: written(anywhere.filter(isOnPage)),
        frame: written(anywhere.filter(isInFrame)),
        sites: rules.flatMap((rule) => {
            const pattern = at(rule);
            return pattern === undefined ? [] : [{ at: pattern, page: isOnPage(rule), frame: isInFrame(rule), rule: JSON.stringify(rule) }];
        }),
    };
};
