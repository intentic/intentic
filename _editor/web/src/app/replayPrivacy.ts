import type { CapturedNetworkRequest, PostHogConfig } from "posthog-js";
import { areaWord, NO_PRODUCT_WORDS, type ProductWords, tileWord } from "./analyticsEvents/productWords";
import { maskText } from "./replayText";

// Default-deny replays keep layout/interactions, UI copy, quantities and scrubbed setup diagnostics; replayText.ts masks other text/attributes.
// Always mask addresses/paths; keep identifiers/data-* only as bare lowercase words or numbers, and `data-area`/`data-tile` only as the
// product's own (analyticsEvents/productWords.ts). Block editors, terminals, pixels and frames.
// Explicitly disable canvas, console, network/body/header and vitals-attribution recording rather than inheriting PostHog project settings.
// Capture changes must also update the privacy policy in legal.ts.

// Elements blocked whole. `.monaco-editor` covers the editor and both sides of its diff, `.xterm` a terminal in either
// renderer. The rest draw pixels or another document, which no text mask reaches.
const BLOCKED = [`.monaco-editor`, `.monaco-diff-editor`, `.xterm`, `canvas`, `img`, `picture`, `image`, `video`, `audio`, `iframe`, `object`, `embed`];

// A conversation's turns, blocked whole on a touch screen: its every text node is masked to asterisks anyway, and
// serialising and masking a transcript's DOM as it mounts and streams cost a phone about a third more main thread to
// open a chat (measured at 4× CPU throttle). The replay keeps a box of the same size where the turns were.
const TOUCH_BLOCKED = [`.chat-turns`];

// Attributes whose value is words a reader sees (or a screen reader speaks): allowed only if we wrote them.
const WORDS = new Set([
    `alt`,
    `aria-description`,
    `aria-label`,
    `aria-placeholder`,
    `aria-roledescription`,
    `aria-valuetext`,
    `data-placeholder`,
    `data-tip`,
    `data-tooltip`,
    `label`,
    `placeholder`,
    `title`,
]);

// Attributes whose value is an address, or a path a view hangs on an element. `data-drop-dir`, `data-home-tile` and
// `data-chat-tab` are often one lowercase word (a top-level folder, a conversation id) and would pass the keyword rule
// below, so they are named. The gap is a new `data-*` that carries a path and happens to be one lowercase word.
const LOCATORS = new Set([
    `action`,
    `cite`,
    `data`,
    `data-chat-tab`,
    `data-drop-dir`,
    `data-file`,
    `data-home-tile`,
    `data-path`,
    `data-uri`,
    `download`,
    `formaction`,
    `href`,
    `poster`,
    `src`,
    `srcset`,
    `xlink:href`,
]);

// Attributes that name or point at another element or a choice. Kept only while they read as a keyword.
const TOKENS = new Set([`aria-activedescendant`, `aria-controls`, `aria-describedby`, `aria-labelledby`, `aria-owns`, `for`, `id`, `list`, `name`, `value`]);

// One to four lowercase words joined by a hyphen or a space, or a short number: `folder`, `warn`, `small text`, `3`.
// A path, a file name, an id with digits or an underscore, and a sentence with capitals are none of these.
const KEYWORD = /^(?:[a-z][a-z-]{0,23}(?: [a-z][a-z-]{0,23}){0,3}|\d{1,6})$/;

const stars = (text: string): string => text.replace(/\S/g, `*`);

/**
 * The rule for one attribute's value, in a replay and in a click event alike. `words` are the product's own names
 * (analyticsEvents/productWords.ts), which the two attributes that say where a click was may keep: `data-area` only as
 * one of the shell's regions, `data-tile` only as a place the product names, any other tile as `extension`.
 */
export const attributeMask =
    (words: ProductWords = NO_PRODUCT_WORDS) =>
    (name: string, value: string, element?: Element): string => {
        const key = name.toLowerCase();
        if (key === `data-area`) {
            return areaWord(value) ?? stars(value);
        }
        if (key === `data-tile`) {
            return tileWord(value, words);
        }
        return maskOther(key, value, element);
    };

const maskOther = (key: string, value: string, element?: Element): string => {
    if (WORDS.has(key)) {
        return maskText(value);
    }
    if (LOCATORS.has(key)) {
        // A fragment names an element of this document (`<use href="#glyph">`), and a `<link>` is the app's own.
        return value.startsWith(`#`) || element?.localName === `link` ? value : stars(value);
    }
    if (TOKENS.has(key) || (key.startsWith(`data-`) && !key.startsWith(`data-v-`))) {
        return KEYWORD.test(value) ? value : stars(value);
    }
    // A thumbnail set as a background carries its address in the style.
    return key === `style` ? value.replace(/url\([^)]*\)/gi, `url()`) : value;
};

/** `attributeMask` with no product names: every tile is `extension`. */
export const maskAttribute = attributeMask();

/**
 * What `posthog.init` gets so that a replay never holds the workspace, see the head of this file. `redactAddress` is
 * `addressRedactor` from eventPrivacy.ts, which the recorder runs the address of the page it records through; `words`
 * the product's own names, which `attributeMask` keeps.
 */
export const replayPrivacy = (
    redactAddress: (address: string) => string,
    screen: { readonly touch?: boolean; readonly words?: ProductWords } = {},
) =>
    ({
        session_recording: {
            maskAllInputs: true,
            maskTextSelector: `*`,
            maskTextFn: (text: string, element?: HTMLElement | null) => maskText(text, element),
            maskAttributeFn: screen.words === undefined ? maskAttribute : attributeMask(screen.words),
            blockSelector: [...BLOCKED, ...(screen.touch === true ? TOUCH_BLOCKED : [])].join(`,`),
            captureCanvas: { recordCanvas: false },
            recordBody: false,
            recordHeaders: false,
            // The page load's own performance entry is dropped, since its URL is the full address. A `name` alone is the page
            // being recorded, and any request the recorder keeps would come through here too.
            maskCapturedNetworkRequestFn: (request: CapturedNetworkRequest): CapturedNetworkRequest | undefined =>
                request.isInitial === true ? undefined : { ...request, name: redactAddress(request.name) },
        },
        enable_recording_console_log: false,
        // Attribution is what puts a CSS selector of the element and a resource URL on a web vitals event.
        capture_performance: { network_timing: false, web_vitals_attribution: false },
    }) satisfies Partial<PostHogConfig>;
