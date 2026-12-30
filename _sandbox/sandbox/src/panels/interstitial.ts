import { PLATFORM_SITE_ORIGIN } from "@intentic/constants";
import { escapeHtml } from "@intentic/base/format";

// What a page may add under its message: one button-like link (`href` raw, escaped here; `label` text, pre-escaped),
// and one inline script the page runs as it loads (a constant of the caller's, never anything a visitor sent).
export interface InterstitialExtras {
    readonly action?: { readonly label: string; readonly href: string };
    readonly script?: string;
}

// THE APP'S LOOK FOR A PAGE THIS SERVER WRITES WHOLE, shared with the page a connector's sign-in ends on
// (capabilities/mcp-oauth/mcp-sign-in.routes.ts): Sunset, or Light for a reader whose system asks for it, the editor's
// tokens resolved by hand as the desktop app's offline page does. The face is named and never fetched.
export const PAGE_STYLE =
    `:root{color-scheme:dark;--canvas:#090c15;--ink:#efe3cd;--muted:#b7a68d;--subtle:#a8977c;--link:#e5c489;` +
    `--plaque:#bfb39f linear-gradient(180deg,rgb(255 252 244/.2),rgb(255 252 244/0) 55%,rgb(0 0 0/.05));--plaque-ink:#1d160e;--plaque-edge:rgb(30 24 16/.5);` +
    `--plaque-lift:inset 0 1px 0 rgb(255 252 244/.42),0 1px 2px rgb(6 4 2/.45),0 4px 12px -6px rgb(6 4 2/.6)}` +
    `@media (prefers-color-scheme:light){:root{color-scheme:light;--canvas:#f5ede7;--ink:#29201a;--muted:#62564e;--subtle:#78665c;--link:#9e4502;` +
    `--plaque:rgb(242 172 124/.28);--plaque-ink:#994b00;--plaque-edge:rgb(188 92 0/.2);--plaque-lift:none}}` +
    `body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--canvas);color:var(--ink);font:15px/1.55 "Public Sans",ui-sans-serif,system-ui,sans-serif;-webkit-font-smoothing:antialiased}` +
    `main{box-sizing:border-box;width:min(100%,28rem);padding:2rem 1.25rem;text-align:center;overflow-wrap:anywhere}` +
    `.lotus{display:block;width:2.25rem;height:2.25rem;margin:0 auto 1rem}` +
    `h1{margin:0 0 .5rem;font-size:1.25rem;line-height:1.3;font-weight:600;letter-spacing:-.012em;text-wrap:balance}` +
    `p{margin:0;color:var(--muted);text-wrap:pretty}` +
    `a:focus-visible{outline:2px solid var(--link);outline-offset:3px;border-radius:4px}`;

// The product's mark, the lotus as the editor draws it (_editor/ui AppBrand.vue).
export const LOTUS =
    `<svg class="lotus" viewBox="0 -1.3 32 32" fill="#e07b27" aria-hidden="true">` +
    `<path d="M8.4 25.6c-3.2 0-5.6-1-7.2-3 3.6-1.2 6.6-.7 9 1.4z" opacity=".42"/>` +
    `<path d="M23.6 25.6c3.2 0 5.6-1 7.2-3-3.6-1.2-6.6-.7-9 1.4z" opacity=".42"/>` +
    `<path d="M16 9.5c2.1 3 3.2 5.7 3.2 8.1 0 2.2-1.1 4.1-3.2 5.6-2.1-1.5-3.2-3.4-3.2-5.6 0-2.4 1.1-5.1 3.2-8.1z" transform="rotate(-74 16 22.6)" opacity=".55"/>` +
    `<path d="M16 9.5c2.1 3 3.2 5.7 3.2 8.1 0 2.2-1.1 4.1-3.2 5.6-2.1-1.5-3.2-3.4-3.2-5.6 0-2.4 1.1-5.1 3.2-8.1z" transform="rotate(74 16 22.6)" opacity=".55"/>` +
    `<path d="M16 6.4c2.4 3.4 3.6 6.4 3.6 9.1 0 2.5-1.2 4.6-3.6 6.3-2.4-1.7-3.6-3.8-3.6-6.3 0-2.7 1.2-5.7 3.6-9.1z" transform="rotate(-39 16 21.7)" opacity=".78"/>` +
    `<path d="M16 6.4c2.4 3.4 3.6 6.4 3.6 9.1 0 2.5-1.2 4.6-3.6 6.3-2.4-1.7-3.6-3.8-3.6-6.3 0-2.7 1.2-5.7 3.6-9.1z" transform="rotate(39 16 21.7)" opacity=".78"/>` +
    `<path d="M16 3.4c2.8 4 4.2 7.5 4.2 10.6 0 2.9-1.4 5.4-4.2 7.3-2.8-1.9-4.2-4.4-4.2-7.3 0-3.1 1.4-6.6 4.2-10.6z"/>` +
    `</svg>`;

// What the link and the way to Intentic under the message wear.
const STYLE =
    `${PAGE_STYLE}a.go{display:inline-block;margin-top:1.5rem;padding:.5rem 1rem;border:1px solid var(--plaque-edge);border-radius:8px;background:var(--plaque);box-shadow:var(--plaque-lift);color:var(--plaque-ink);font-size:.875rem;line-height:1.25rem;font-weight:500;text-decoration:none}` +
    `a.go:hover{filter:brightness(1.08)}a.go:focus-visible{border-radius:8px}` +
    `a.cta{display:inline-block;margin-top:2.25rem;color:var(--subtle);font-size:.8125rem;text-decoration:none}a.cta b{color:var(--link);font-weight:600}a.cta:hover{text-decoration:underline;text-underline-offset:.2em}`;

// Branded status page for every response on the sandbox's public HTTP surface; inlined since this server ships no
// assets. `message` is text content, pre-escaped at the call site; literal quotes must stay literal. `refreshSeconds`
// reloads the page by itself, for a state that is about to change (a server starting).
export const interstitial = (title: string, message: string, refreshSeconds?: number, extras: InterstitialExtras = {}): string =>
    `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refreshSeconds === undefined ? "" : `<meta http-equiv="refresh" content="${String(Math.max(1, Math.round(refreshSeconds)))}">`}<title>${title}</title><style>${STYLE}</style></head><body><main>${LOTUS}<h1>${title}</h1><p>${message}</p>${extras.action === undefined ? "" : `<a class="go" id="go" href="${escapeHtml(extras.action.href)}">${extras.action.label}</a><br>`}<a class="cta" href="${PLATFORM_SITE_ORIGIN}" target="_blank" rel="noopener">Preview powered by <b>Intentic</b>: build &amp; share your own →</a></main>${extras.script === undefined ? "" : `<script>${extras.script}</script>`}</body></html>`;

// Terminal answer for a public request: a status page instead of content. The proxy and outbox both resolve a request
// to one of these or something to serve.
export interface Refusal {
    readonly status: number;
    readonly title: string;
    readonly message: string;
    // Seconds after which the page reloads itself; absent for a state that will not change by waiting.
    readonly refreshSeconds?: number;
}
