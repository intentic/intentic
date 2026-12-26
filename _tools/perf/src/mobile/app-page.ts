import type { Phone } from "./phone.js";

// The page as the Android app holds it: one page, loaded once and then sent from view to view
// (`_editor/android-app`, web/WebHost.kt). The app's half is stood in for by the two objects it and the page speak
// through, so a view's time runs from the app's ask to the word that brings the app's cover down.

/** What the app loads the page with (WebHost.kt `load`). */
export const APP_QUERY = `embed=native&look=light&phone=pair&newagent=sheet&back=app&paste=app&share=app&settings=notifications,language`;

declare global {
    interface Window {
        /** The page's half of the bridge (`_editor/web`, router/nativeHandoff.ts). */
        intenticEmbed?: { readonly open: (path: string) => boolean };
        /** What the page told the app, each with when. */
        perfTold?: { readonly at: number; readonly kind: string; readonly path?: string }[];
        /** When each daemon and platform call was made. */
        perfCalls?: number[];
        /** How the view on screen fills, sampled from the ask. */
        perfFill?: { readonly at: number; readonly text: number; readonly waiting: number }[];
        perfFillStop?: () => void;
    }
}

/** The app's side of the bridge, and a daemon `latency` ms away: the demo answers from the page itself, at once. */
export function standInForApp(latency: number): void {
    const told: NonNullable<Window["perfTold"]> = [];
    const calls: number[] = [];
    window.perfTold = told;
    window.perfCalls = calls;
    Object.defineProperty(window, `intenticNative`, {
        configurable: true,
        value: { postMessage: (message: string) => void told.push({ at: performance.now(), ...JSON.parse(message) }) },
    });
    const far = (answer: typeof fetch): typeof fetch => {
        const asked = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const url = input instanceof Request ? input.url : String(input);
            if (!url.includes(`demo.invalid`)) {
                return answer(input, init);
            }
            calls.push(performance.now());
            if (latency > 0) {
                await new Promise((resolve) => setTimeout(resolve, latency));
            }
            return answer(input, init);
        };
        return Object.assign(asked, { preconnect: () => undefined });
    };
    // Over the demo's own fetch, as it installs it (page-scripts.ts `inflateTranscript` says why at the assignment).
    let current = globalThis.fetch;
    let wrapped = false;
    Object.defineProperty(globalThis, `fetch`, {
        configurable: true,
        enumerable: true,
        get: () => current,
        set: (next: typeof fetch) => {
            current = wrapped ? next : far(next);
            wrapped = true;
        },
    });
}

export interface Opened {
    /** From the app's ask to the page's word that the view is drawn, when the app's cover comes down. */
    readonly drawn: number;
    /** From the ask until the view holds nearly all it will and waits for nothing: when it can be used. */
    readonly filled: number;
    /** Calls to the sandbox and the platform it made. */
    readonly calls: number;
}

// How long a view is watched: past the slowest first drawing on a slowed phone.
const WATCH_MS = 6_000;

/** Sends the page to `path` as the app does, and watches it fill. */
export const openInApp = async (phone: Phone, path: string): Promise<Opened> => {
    const asked = await phone.page.evaluate((to) => {
        const fill: NonNullable<Window["perfFill"]> = [];
        window.perfFill = fill;
        const at = performance.now();
        const look = (): void => {
            const waits = [...document.querySelectorAll(`[aria-busy="true"], .skeleton`)].filter((element) => element.getClientRects().length > 0);
            fill.push({ at: performance.now(), text: document.querySelector(`#app`)?.textContent?.length ?? 0, waiting: waits.length });
        };
        const timer = setInterval(look, 50);
        window.perfFillStop = () => clearInterval(timer);
        if (window.intenticEmbed?.open(to) !== true) {
            throw new Error(`the page refused ${to}`);
        }
        return at;
    }, path);
    await phone.page.waitForTimeout(WATCH_MS);
    return phone.page.evaluate((from) => {
        window.perfFillStop?.();
        const fill = window.perfFill ?? [];
        const last = fill.at(-1);
        const least = Math.min(...fill.slice(-10).map((sample) => sample.waiting));
        // Backwards from the end, to the last moment it held clearly less than it does now, or still waited.
        const short = fill.findLastIndex((sample) => sample.text < (last?.text ?? 0) * 0.9 || sample.waiting > least);
        const drawn = window.perfTold?.find((message) => message.kind === `drawn` && message.at > from);
        return {
            drawn: drawn === undefined ? -1 : Math.round(drawn.at - from),
            filled: Math.round((fill[short + 1]?.at ?? from) - from),
            calls: (window.perfCalls ?? []).filter((call) => call > from).length,
        };
    }, asked);
};
