import {
    closeWindow,
    hurrySetInterval,
    hurrySetTimeout,
    noAlertIf,
    noEval,
    noEvalIf,
    preventAddEventListener,
    preventRequestAnimationFrame,
    preventSetInterval,
    preventSetTimeout,
    preventWindowOpen,
} from "./scriptlets/calls.js";
import { noDetector, noPopAds, noWebRtc } from "./scriptlets/detectors.js";
import { hrefSanitizer, removeAttribute, removeClass, removeNodeText, setAttribute } from "./scriptlets/elements.js";
import {
    intenticAnswer,
    intenticBody,
    intenticCookie,
    intenticFinder,
    intenticHurry,
    intenticKeep,
    intenticMeant,
    intenticMeet,
    intenticParser,
    intenticPrune,
    intenticPruneText,
    intenticStop,
    intenticStore,
    intenticUntimed,
    intenticValue,
    intenticWhen,
    intenticWrap,
} from "./scriptlets/helpers.js";
import { removeCookie, setCookie, setCookieReload, setLocalStorageItem, setSessionStorageItem } from "./scriptlets/keeping.js";
import { jsonPrune, jsonPruneFetch, jsonPruneXhr, preventFetch, preventXhr } from "./scriptlets/requests.js";
import { abortCurrentScript, abortOnPropertyRead, abortOnPropertyWrite, abortOnStackTrace, setConstant } from "./scriptlets/stopping.js";

// WHAT A FILTER LIST MAY RUN ON A PAGE (`example.com##+js(name, …)`): small functions that make a site's own advert code
// find nothing to do. The lists name them after uBlock Origin's, whose documentation says what each does; these are ours.
//
// The app hands them out as TEXT, put into the page's own world before its first script (`blocker.rs`). So each is a
// `function` that reaches for nothing but its arguments, the page, and the helpers it names in `uses`, which are given to
// the page beside it under their own names. Arguments are always texts, and any may be missing.
//
// None that a list has to be trusted for (`trusted-…`, replacing a site's code with the list's) is here: a list can switch
// things off on a page and never write to it.

/** One a page's script may be given: `run`'s text under `name`, and under every other name lists have for it. */
interface Scriptlet {
    readonly name: string;
    readonly aliases: readonly string[];
    readonly uses: readonly ((...args: never[]) => unknown)[];
    readonly run: (...args: never[]) => unknown;
}

const scriptlet = (run: Scriptlet[`run`], uses: Scriptlet[`uses`], name: string, ...aliases: string[]): Scriptlet => ({ name, aliases, uses, run });

const pruning = [intenticFinder, intenticWrap, intenticParser, intenticPrune];
const responses = [...pruning, intenticPruneText, intenticMeant];

export const SCRIPTLETS: readonly Scriptlet[] = [
    scriptlet(abortOnPropertyRead, [intenticStop, intenticMeet], `abort-on-property-read`, `aopr`),
    scriptlet(abortOnPropertyWrite, [intenticStop, intenticMeet], `abort-on-property-write`, `aopw`),
    scriptlet(abortOnStackTrace, [intenticStop, intenticMeet, intenticFinder], `abort-on-stack-trace`, `aost`),
    scriptlet(abortCurrentScript, [intenticStop, intenticMeet, intenticFinder], `abort-current-script`, `acs`, `abort-current-inline-script`, `acis`),
    scriptlet(setConstant, [intenticMeet, intenticValue], `set-constant`, `set`),
    scriptlet(preventAddEventListener, [intenticFinder, intenticWrap], `prevent-addEventListener`, `addEventListener-defuser`, `aeld`),
    scriptlet(
        preventSetTimeout,
        [intenticFinder, intenticWrap, intenticUntimed],
        `prevent-setTimeout`,
        `no-setTimeout-if`,
        `nostif`,
        `setTimeout-defuser`,
        `std`,
    ),
    scriptlet(
        preventSetInterval,
        [intenticFinder, intenticWrap, intenticUntimed],
        `prevent-setInterval`,
        `no-setInterval-if`,
        `nosiif`,
        `setInterval-defuser`,
        `sid`,
    ),
    scriptlet(
        preventRequestAnimationFrame,
        [intenticFinder, intenticWrap],
        `prevent-requestAnimationFrame`,
        `no-requestAnimationFrame-if`,
        `norafif`,
    ),
    scriptlet(hurrySetTimeout, [intenticFinder, intenticWrap, intenticHurry], `adjust-setTimeout`, `nano-setTimeout-booster`, `nano-stb`),
    scriptlet(hurrySetInterval, [intenticFinder, intenticWrap, intenticHurry], `adjust-setInterval`, `nano-setInterval-booster`, `nano-sib`),
    scriptlet(preventWindowOpen, [intenticFinder, intenticWrap], `prevent-window-open`, `window.open-defuser`, `nowoif`, `no-window-open-if`),
    scriptlet(hrefSanitizer, [intenticKeep], `href-sanitizer`),
    scriptlet(removeNodeText, [intenticFinder, intenticWhen], `remove-node-text`, `rmnt`),
    scriptlet(setLocalStorageItem, [intenticFinder, intenticAnswer, intenticStore], `set-local-storage-item`),
    scriptlet(setSessionStorageItem, [intenticFinder, intenticAnswer, intenticStore], `set-session-storage-item`),
    scriptlet(setCookie, [intenticAnswer, intenticCookie], `set-cookie`),
    scriptlet(setCookieReload, [intenticAnswer, intenticCookie], `set-cookie-reload`),
    scriptlet(removeCookie, [intenticFinder], `remove-cookie`, `cookie-remover`),
    scriptlet(removeAttribute, [intenticWhen, intenticKeep], `remove-attr`, `ra`),
    scriptlet(removeClass, [intenticWhen, intenticKeep], `remove-class`, `rc`),
    scriptlet(setAttribute, [intenticKeep, intenticAnswer], `set-attr`),
    scriptlet(noWebRtc, [], `nowebrtc`),
    scriptlet(preventFetch, [intenticFinder, intenticWrap, intenticMeant, intenticBody], `prevent-fetch`, `no-fetch-if`),
    scriptlet(preventXhr, [intenticFinder, intenticWrap, intenticMeant, intenticBody], `prevent-xhr`, `no-xhr-if`),
    scriptlet(jsonPrune, pruning, `json-prune`),
    scriptlet(jsonPruneFetch, responses, `json-prune-fetch-response`),
    scriptlet(jsonPruneXhr, responses, `json-prune-xhr-response`),
    scriptlet(noEval, [intenticWrap], `noeval`),
    scriptlet(noEvalIf, [intenticFinder, intenticWrap], `prevent-eval-if`, `noeval-if`),
    scriptlet(closeWindow, [intenticFinder], `close-window`, `window-close-if`),
    scriptlet(noAlertIf, [intenticFinder, intenticWrap], `noalert-if`, `no-alert-if`, `alert-buster`),
    scriptlet(noPopAds, [], `popads-dummy`),
    scriptlet(noDetector, [], `nofab`, `nobab`),
];
