// WHAT IS ANSWERED IN PLACE of a request that is not made, where a list says a site needs an answer (`redirect=noopjs`):
// a picture of nothing, a script that does nothing, or one with the names an advert or counting library would have made,
// each doing nothing, so the site's own code goes on. Named after uBlock Origin's, as the lists do; these are ours.

/* oxlint-disable eslint/no-underscore-dangle -- these are the names the libraries have */

import { NOTHINGS } from "./nothings.js";

// oxlint-disable-next-line typescript/no-explicit-any -- a page's own globals, which have no types here
type Any = any;

export interface StandIn {
    readonly name: string;
    readonly aliases: readonly string[];
    readonly kind: string;
    /** Its bytes in base64, or its text. */
    readonly body: { readonly base64: string } | { readonly text: string };
}

/* LIBRARIES, each a function run as the script's whole text. */

const analytics = (): void => {
    const page = window as Any;
    const nothing = (): void => {};
    const tracker = new Proxy({}, { get: (_, name) => (name === `get` ? () => `` : nothing) });
    const name = page.GoogleAnalyticsObject ?? `ga`;
    const waiting = page[name]?.q ?? [];
    const ga: Any = (...given: Any[]): void => {
        const last = given.at(-1);
        // A page waits for its hit to be counted before it goes on: `hitCallback`, or a function given alone.
        const then = typeof last === `object` && last !== null ? last.hitCallback : typeof given[0] === `function` ? given[0] : undefined;
        if (typeof then === `function`) {
            setTimeout(() => then(tracker), 1);
        }
    };
    Object.assign(ga, { create: () => tracker, getByName: () => tracker, getAll: () => [tracker], remove: nothing, loaded: true });
    page[name] = ga;
    for (const given of waiting) {
        ga(...given);
    }
    page.dataLayer?.hide?.end?.();
};

const oldAnalytics = (): void => {
    const page = window as Any;
    const nothing = (): void => {};
    const tracker: Any = new Proxy({}, { get: (_, name) => (name === `_getLinkerUrl` ? (url: string) => url : nothing) });
    page._gat = { _getTracker: () => tracker, _getTrackerByName: () => tracker, _createTracker: () => tracker, _anonymizeIp: nothing };
    const push = (...given: Any[]): number => {
        for (const one of given) {
            if (typeof one === `function`) {
                one();
            } else if (Array.isArray(one) && one[0] === `_set` && one[1] === `hitCallback` && typeof one[2] === `function`) {
                one[2]();
            }
        }
        return 0;
    };
    const waiting = Array.isArray(page._gaq) ? page._gaq : [];
    page._gaq = { push, _createAsyncTracker: () => tracker, _getAsyncTracker: () => tracker };
    push(...waiting);
};

const tagManager = (): void => {
    const page = window as Any;
    page.ga ??= () => {};
    const layer = page.dataLayer;
    if (typeof layer !== `object` || layer === null) {
        return;
    }
    layer.hide?.end?.();
    // What a page hands over with a function to be told by is told at once.
    const told = (one: Any): void => {
        if (typeof one?.eventCallback === `function`) {
            setTimeout(one.eventCallback, 1);
        }
    };
    if (Array.isArray(layer)) {
        for (const one of layer) {
            told(one);
        }
        const push = layer.push.bind(layer);
        layer.push = (...given: Any[]) => {
            given.forEach(told);
            return push(...given);
        };
    }
};

const publisherTags = (): void => {
    const page = window as Any;
    const nothing = (): void => {};
    const none = (): null => null;
    // Every call the library's things answer with themselves, but for those that ask for something.
    const chained = (known: Record<string, Any>): Any => {
        const made: Any = new Proxy(known, {
            get: (of, name) => (name in of ? of[name as string] : name === `then` || typeof name === `symbol` ? undefined : () => made),
        });
        return made;
    };
    const slot = (path: string, id: string): Any =>
        chained({
            getAdUnitPath: () => path,
            getSlotElementId: () => id ?? ``,
            getTargeting: () => [],
            getTargetingKeys: () => [],
            getAttributeKeys: () => [],
            getCategoryExclusions: () => [],
            get: none,
            getHtml: none,
            getResponseInformation: none,
            getSizes: () => [],
        });
    const slots: Any[] = [];
    const define = (path: string, _size: unknown, id: string): Any => {
        const made = slot(path, id);
        slots.push(made);
        return made;
    };
    const service = chained({
        getSlots: () => slots,
        getTargeting: () => [],
        getTargetingKeys: () => [],
        getAttributeKeys: () => [],
        get: none,
        refresh: nothing,
        clear: () => true,
        isInitialLoadDisabled: () => false,
        getCorrelator: () => ``,
    });
    const sizes: Any = { addSize: () => sizes, build: () => [] };
    const waiting = page.googletag?.cmd ?? [];
    const run = (...given: Any[]): number => {
        for (const one of given) {
            try {
                one();
            } catch (error) {
                console.error(error);
            }
        }
        return 1;
    };
    page.googletag = Object.assign(page.googletag ?? {}, {
        apiReady: true,
        pubadsReady: true,
        cmd: { push: run },
        companionAds: () => service,
        content: () => service,
        defineOutOfPageSlot: (path: string, id: string) => define(path, [], id),
        defineSlot: define,
        destroySlots: () => true,
        disablePublisherConsole: nothing,
        display: nothing,
        enableServices: nothing,
        getVersion: () => ``,
        openConsole: nothing,
        pubads: () => service,
        setAdIframeTitle: nothing,
        setConfig: nothing,
        sizeMapping: () => sizes,
        enums: new Proxy({}, { get: () => new Proxy({}, { get: () => 0 }) }),
    });
    run(...(Array.isArray(waiting) ? waiting : []));
};

const adsense = (): void => {
    const page = window as Any;
    page.adsbygoogle = { loaded: true, length: 0, push: () => 1 };
    // A page that looks whether its places were filled finds each with something in it, of no size.
    const fill = (): void => {
        for (const [at, place] of [...document.querySelectorAll<HTMLElement>(`.adsbygoogle`)].entries()) {
            if (place.querySelector(`iframe`) === null) {
                const frame = document.createElement(`iframe`);
                frame.id = `aswift_${at}`;
                frame.style.cssText = `height:0!important;max-height:0!important;max-width:0!important;width:0!important;border:0`;
                place.setAttribute(`data-adsbygoogle-status`, `done`);
                place.append(frame);
            }
        }
    };
    if (document.readyState === `loading`) {
        document.addEventListener(`DOMContentLoaded`, fill, { once: true });
    } else {
        fill();
    }
};

const amazonAds = (): void => {
    const page = window as Any;
    const nothing = (): void => {};
    page.amznads ??= new Proxy({}, { get: (_, name) => (/^(?:get|has)/.test(String(name)) ? () => `` : nothing) });
    page.amzn_ads ??= nothing;
    page.aax_write ??= nothing;
    page.aax_render_ad ??= nothing;
};

const amazonBids = (): void => {
    const page = window as Any;
    const waiting = page.apstag?._Q ?? [];
    const nothing = (): void => {};
    const bids = (_: unknown, then?: Any): Promise<Any[]> => {
        if (typeof then === `function`) {
            setTimeout(() => then([]), 1);
        }
        return Promise.resolve([]);
    };
    page.apstag = {
        _Q: { push: (given: Any) => (given?.[0] === `f` ? bids(...(Array.from(given[1]) as [Any, Any])) : undefined) },
        fetchBids: bids,
        init: (_: unknown, then?: Any) => typeof then === `function` && setTimeout(then, 1),
        setDisplayBids: nothing,
        targetingKeys: () => [],
        renderImp: nothing,
        debug: nothing,
    };
    for (const given of waiting) {
        page.apstag._Q.push(given);
    }
};

const beacon = (): void => {
    const page = window as Any;
    page.COMSCORE = { purge: () => (page._comscore = []), beacon: () => {} };
    page._comscore = [];
};

const chartbeat = (): void => {
    (window as Any).pSUPERFLY = new Proxy({}, { get: () => () => {} });
};

const fingerprint2 = (): void => {
    const nobody = (): string => Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(``);
    class Fingerprint2 {
        static get(options: Any, then?: Any): void {
            const heard = then ?? options;
            setTimeout(() => heard?.([]), 1);
        }
        static getPromise(): Promise<Any[]> {
            return Promise.resolve([]);
        }
        static x64hash128(): string {
            return nobody();
        }
        get(then: Any): void {
            setTimeout(() => then?.(nobody(), []), 1);
        }
    }
    const page = window as Any;
    page.Fingerprint2 = Fingerprint2;
    page.Fingerprint = Fingerprint2;
};

const fingerprint3 = (): void => {
    const nobody = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join(``);
    const agent = { get: () => Promise.resolve({ visitorId: nobody, confidence: { score: 0 }, components: {}, version: `3` }) };
    (window as Any).FingerprintJS = { load: () => Promise.resolve(agent), hashComponents: () => nobody, componentsToDebugString: () => `` };
};

const prebid = (): void => {
    const page = window as Any;
    page.canRunAds = true;
    page.isAdBlockActive = false;
};

const widgets = (): void => {
    const page = window as Any;
    const nothing = (): void => {};
    page.OBR = { extern: new Proxy({}, { get: () => nothing }) };
    page.OB_PROXY_CLICK ??= nothing;
};

/** What `videoAds` is made of. Given to it as text, as it is to the page itself: neither can reach for anything here. */
const videoAdParts = () => {
    const nothing = (): void => {};
    // What is asked of a thing with no answer here is answered by nothing, whatever it is called.
    const loose = <Thing extends object>(thing: Thing): Thing =>
        new Proxy(thing, {
            get: (of, name, self) => (name in of || typeof name === `symbol` || name === `then` ? Reflect.get(of, name, self) : nothing),
        });
    class Heard {
        readonly heard = new Map<string, Set<Any>>();
        addEventListener(types: string | string[], listener: Any, _options?: unknown, scope?: Any): void {
            for (const type of [types].flat()) {
                const all = this.heard.get(type) ?? new Set();
                all.add(scope === undefined || scope === null ? listener : listener.bind(scope));
                this.heard.set(type, all);
            }
        }
        removeEventListener(types: string | string[], listener: Any): void {
            for (const type of [types].flat()) {
                this.heard.get(type)?.delete(listener);
            }
        }
        dispatchEvent(event: Any): void {
            for (const listener of this.heard.get(event.type) ?? []) {
                try {
                    (listener.handleEvent ?? listener).call(listener, event);
                } catch (error) {
                    console.error(error);
                }
            }
        }
        hasEventListener(type: string): boolean {
            return (this.heard.get(type)?.size ?? 0) > 0;
        }
        destroy(): void {
            this.heard.clear();
        }
    }
    class AdError extends Error {
        constructor(
            readonly kind = `adLoadError`,
            readonly code = 1009,
        ) {
            super(`The VAST response document is empty.`);
        }
        getErrorCode(): number {
            return this.code;
        }
        getVastErrorCode(): number {
            return 303;
        }
        getType(): string {
            return this.kind;
        }
        getMessage(): string {
            return this.message;
        }
        getInnerError(): null {
            return null;
        }
        static readonly ErrorCode = new Proxy({} as Record<string, number>, { get: (_, name) => (name === `VAST_EMPTY_RESPONSE` ? 1009 : 900) });
        static readonly Type = { AD_LOAD: `adLoadError`, AD_PLAY: `adPlayError` };
    }
    class AdErrorEvent {
        readonly type = `adError`;
        constructor(
            readonly error: AdError,
            readonly context?: unknown,
        ) {}
        getError(): AdError {
            return this.error;
        }
        getUserRequestContext(): unknown {
            return this.context ?? {};
        }
        static readonly Type = { AD_ERROR: `adError` };
    }
    return { loose, Heard, AdError, AdErrorEvent };
};

const videoAds = (parts: typeof videoAdParts): void => {
    // Google's video adverts (IMA): the site's player asks for one, is told there is none to show, and plays its video.
    const page = window as Any;
    if (page.google?.ima?.VERSION !== undefined) {
        return;
    }
    const { loose, Heard, AdError, AdErrorEvent } = parts();
    class AdsLoader extends Heard {
        readonly settings = settings;
        getSettings(): unknown {
            return this.settings;
        }
        getVersion(): string {
            return `3.700.0`;
        }
        contentComplete(): void {}
        requestAds(_request: unknown, context?: unknown): void {
            setTimeout(() => this.dispatchEvent(new AdErrorEvent(new AdError(), context)), 1);
        }
    }
    class AdDisplayContainer {
        readonly made = document.createElement(`div`);
        constructor(container?: Element | string | null) {
            this.made.style.cssText = `display:none!important`;
            (typeof container === `string` ? document.getElementById(container) : container)?.append?.(this.made);
        }
        initialize(): void {}
        destroy(): void {
            this.made.remove();
        }
    }
    // oxlint-disable-next-line typescript/no-extraneous-class -- a site makes one with `new`, and there is nothing in it
    const plain = (): Any => class {};
    const Plain = plain();
    const settings = loose({
        getCompanionBackfill: () => ``,
        getDisableCustomPlaybackForIOS10Plus: () => false,
        getLocale: () => ``,
        getNumRedirects: () => 0,
        getPlayerType: () => ``,
        getPlayerVersion: () => ``,
        getPpid: () => ``,
        isCookiesEnabled: () => false,
    });
    const looseClass = (of: Any): Any => new Proxy(of, { construct: (made, given) => loose(Reflect.construct(made, given) as object) });
    const events = (
        `AD_BREAK_READY AD_BUFFERING AD_CAN_PLAY AD_METADATA AD_PROGRESS ALL_ADS_COMPLETED CLICK COMPLETE ` +
        `CONTENT_PAUSE_REQUESTED CONTENT_RESUME_REQUESTED DURATION_CHANGE EXPANDED_CHANGED FIRST_QUARTILE IMPRESSION ` +
        `INTERACTION LINEAR_CHANGED LOADED LOG MIDPOINT PAUSED RESUMED SKIPPABLE_STATE_CHANGED SKIPPED STARTED ` +
        `THIRD_QUARTILE USER_CLOSE VIDEO_CLICKED VIDEO_ICON_CLICKED VIEWABLE_IMPRESSION VOLUME_CHANGED VOLUME_MUTED`
    ).split(` `);
    const inOne = (name: string): string => name.toLowerCase().replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase());
    page.google ??= {};
    page.google.ima = {
        VERSION: `3.700.0`,
        settings,
        AdDisplayContainer: looseClass(AdDisplayContainer),
        AdError,
        AdErrorEvent,
        AdEvent: Object.assign(plain(), { Type: Object.fromEntries(events.map((name) => [name, inOne(name)])) }),
        AdsLoader: looseClass(AdsLoader),
        AdsManager: looseClass(Heard),
        AdsManagerLoadedEvent: Object.assign(plain(), { Type: { ADS_MANAGER_LOADED: `adsManagerLoaded` } }),
        AdsRenderingSettings: Plain,
        AdsRequest: looseClass(Plain),
        CompanionAdSelectionSettings: Object.assign(plain(), {
            CreativeType: { ALL: `All`, FLASH: `Flash`, IMAGE: `Image` },
            ResourceType: { ALL: `All`, HTML: `Html`, IFRAME: `IFrame`, STATIC: `Static` },
            SizeCriteria: {
                IGNORE: `IgnoreSize`,
                SELECT_EXACT_MATCH: `SelectExactMatch`,
                SELECT_NEAR_MATCH: `SelectNearMatch`,
                SELECT_FLUID: `SelectFluid`,
            },
        }),
        ImaSdkSettings: Object.assign(looseClass(Plain), {
            CompanionBackfillMode: { ALWAYS: `always`, ON_MASTER_AD: `on_master_ad` },
            VpaidMode: { DISABLED: 0, ENABLED: 1, INSECURE: 2 },
        }),
        OmidAccessMode: { DOMAIN: `domain`, FULL: `full`, LIMITED: `limited` },
        OmidVerificationVendor: { 1: `OTHER`, OTHER: 1 },
        UiElements: { AD_ATTRIBUTION: `adAttribution`, COUNTDOWN: `countdown` },
        ViewMode: { FULLSCREEN: `fullscreen`, NORMAL: `normal` },
        dai: { api: new Proxy({}, { get: () => looseClass(Heard) }) },
    };
};

/* THE LIST. */

const text = (name: string, kind: string, body: string, ...aliases: string[]): StandIn => ({ name, aliases, kind, body: { text: body } });
const library = (name: string, run: () => void, ...aliases: string[]): StandIn =>
    text(name, `application/javascript`, `(${run.toString()})();`, ...aliases);

export const STAND_INS: readonly StandIn[] = [
    ...NOTHINGS,
    text(`noop.txt`, `text/plain`, ``, `nooptext`),
    text(`noop.js`, `application/javascript`, `(function(){})();`, `noopjs`, `silent-noeval.js`, `blank-js`),
    text(`noop.css`, `text/css`, ``, `noopcss`, `blank-css`),
    text(`noop.html`, `text/html`, `<!doctype html><html><head><title></title></head><body></body></html>`, `noopframe`),
    text(`noop.json`, `application/json`, `{}`, `noopjson`),
    text(`noop-vmap1.xml`, `text/xml`, `<vmap:VMAP xmlns:vmap="http://www.iab.net/videosuite/vmap" version="1.0"></vmap:VMAP>`, `noopvmap-1.0`),
    text(`noop-vast4.xml`, `text/xml`, `<VAST version="4.0"></VAST>`, `noopvast-4.0`, `noopvast-3.0`, `noopvast-2.0`),
    text(`empty`, `text/plain`, ``),
    library(`google-analytics_analytics.js`, analytics, `google-analytics.com/analytics.js`),
    library(`google-analytics_ga.js`, oldAnalytics, `google-analytics.com/ga.js`),
    library(
        `google-analytics_cx_api.js`,
        () => void ((window as Any).cxApi = new Proxy({}, { get: () => () => 0 })),
        `google-analytics.com/cx/api.js`,
    ),
    library(`googletagmanager_gtm.js`, tagManager, `googletagmanager.com/gtm.js`),
    library(`googletagservices_gpt.js`, publisherTags, `googletagservices.com/gpt.js`),
    library(`googlesyndication_adsbygoogle.js`, adsense, `googlesyndication.com/adsbygoogle.js`),
    text(`google-ima.js`, `application/javascript`, `(${videoAds.toString()})(${videoAdParts.toString()});`, `google-ima3`),
    library(`amazon_ads.js`, amazonAds, `amazon-adsystem.com/aax2/amzn_ads.js`),
    library(`amazon_apstag.js`, amazonBids),
    library(`scorecardresearch_beacon.js`, beacon, `scorecardresearch.com/beacon.js`),
    library(`chartbeat.js`, chartbeat, `static.chartbeat.com/chartbeat.js`),
    library(`doubleclick_instream_ad_status.js`, () => void ((window as Any).google_ad_status = 1), `doubleclick.net/instream/ad_status.js`),
    library(`fingerprint2.js`, fingerprint2),
    library(`fingerprint3.js`, fingerprint3),
    library(`outbrain-widget.js`, widgets, `widgets.outbrain.com/outbrain.js`),
    library(`prebid-ads.js`, prebid),
    library(
        `popads.js`,
        () => {
            for (const name of [`PopAds`, `popns`]) {
                Object.defineProperty(window, name, { value: Object.freeze({}) });
            }
        },
        `popads.net.js`,
    ),
];
