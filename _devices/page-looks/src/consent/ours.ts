import type { AutoConsentCMPRule } from "@duckduckgo/autoconsent";

// Notices the published rules do not know, in their own terms. What is general enough belongs with them.

/** Wirtualna Polska's (wp.pl, o2, money.pl, pudelek.pl …), which answers a no by asking for money or a yes. It is told no, and
 *  its second question is taken away with the lock and the blur it lays on the page. It asks again on every page. */
const WP = `[role="dialog"][aria-label="Plansza informacyjna WP"]`;

export const OURS: readonly AutoConsentCMPRule[] = [
    {
        name: `wirtualna-polska`,
        prehideSelectors: [`div:has(> ${WP})`],
        detectCmp: [{ exists: WP }],
        detectPopup: [{ visible: WP }],
        optOut: [
            { waitForThenClick: `${WP} button[data-a11y="button"]` },
            { hide: `div:has(> ${WP})` },
            { stylesheet: `body:has(> div > ${WP}) { overflow: auto !important } body:has(> div > ${WP}) > * { filter: none !important }` },
        ],
        optIn: [],
    },
    {
        name: `ikea`,
        runContext: { urlPattern: `^https://www\\.ikea\\.com/` },
        prehideSelectors: [`ikea-cookie-consent`],
        detectCmp: [{ exists: `ikea-cookie-consent` }],
        detectPopup: [{ visible: [`ikea-cookie-consent`, `#consent-banner-reject-optional`] }],
        optOut: [{ waitForThenClick: [`ikea-cookie-consent`, `#consent-banner-reject-optional`] }],
        optIn: [],
    },
    {
        name: `empik`,
        runContext: { urlPattern: `^https://www\\.empik\\.com/` },
        prehideSelectors: [`div:has(> [class*="CookiesConsentsBannerRodo"])`],
        detectCmp: [{ exists: `[class*="CookiesConsentsBannerRodo"]` }],
        detectPopup: [{ visible: `#rodo-dialog-desc` }],
        optOut: [
            { waitForThenClick: `xpath///*[@id="rodo-dialog-desc"]//button[contains(., "Dostosuj zgody")]` },
            { waitFor: `xpath///*[@role="dialog"]//button[contains(., "Zapisz ustawienia")]` },
            { click: `input[id^="cookie-consent-switch"]:checked`, all: true, optional: true },
            { click: `xpath///*[@role="dialog"]//button[contains(., "Zapisz ustawienia")]` },
        ],
        optIn: [],
    },
];
