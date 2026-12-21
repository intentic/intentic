import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The popup, opened in an ordinary tab for design work and store screenshots: the same popup.js/popup.html the
// extension ships, `chrome` replaced by a stub, so a wiring bug still shows. Not shipped: pack.mjs excludes it by name.
// pnpm --filter @intentic/webext build && node _devices/webext/scripts/preview.mjs → dist/preview.html, to open in any
// browser

const here = import.meta.dirname;
const dist = join(here, "..", "dist");

// The state a listing screenshot should show: connected, working, and something waiting for the person, all
// visible at once. The other states are for design work: preview.html#asking, #scripts, #paused, #offline, #quiet, #front,
// #offered, #welcome, #saving (the ask to turn saving sign-ins on), and with two sandboxes paired #several, #another (a second one offering to connect), #many (a
// long site list). Add ?tab=sites|sandboxes|scripts|activity|settings to open on that tab.
const now = Date.now();
const SANDBOX = "https://sandbox-4f2a91c7b8e0.intentic.dev";
const SECOND = "https://sandbox-9c03d5e1a27b.intentic.dev";
const scopes = { read: "on", act: "on", screenshot: "off", cookies: "off", scripts: "off", confirm: "sensitive" };
// Sample logos, as a sandbox's daemon hands them over: image data URLs (an owner's upload, or a preset SVG).
const svgLogo = (fill, body) =>
    `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${fill}"/>${body}</svg>`)}`;
const LOGO = svgLogo("#2a1f14", '<path d="M16 6c3 4.3 4.6 8 4.6 11.4 0 3-1.5 5.6-4.6 7.6-3.1-2-4.6-4.6-4.6-7.6C11.4 14 13 10.3 16 6z" fill="#e07b27"/>');
const LOGO_2 = svgLogo("#1d3b5c", '<path d="M8 22 14 10l4 7 3-4 4 9z" fill="#8fc1ff"/>');
const working = {
    sandboxes: [{ url: SANDBOX, name: "intentic", link: "open", scopes, agentWindowOpen: true, logo: LOGO }],
    grants: [
        { origin: "https://github.com/*", mode: "act" },
        { origin: "https://acme.atlassian.net/*", mode: "act" },
        { origin: "https://docs.stripe.com/*", mode: "read" },
    ],
    pending: [{ sandbox: SANDBOX, origin: "https://mail.google.com/*", reason: "To read the invoice thread you asked me to summarise.", at: now - 24_000 }],
    offered: undefined,
    paused: false,
    settings: { openOnAsk: true, workIn: "own-window" },
    passwords: { kind: "on", version: "0.0.0.1", enabled: true, browser: "Brave", browserSaving: "quieted" },
    passwordsNudge: undefined,
    asking: [],
    scripts: { availability: "ready", toggle: '"Allow User Scripts"', rows: [], requests: [] },
    log: [
        { at: now - 8_000, tool: "click", detail: "Clicked e14", ok: true, sandbox: SANDBOX },
        { at: now - 21_000, tool: "fill", detail: "Typed 86 characters into e9", ok: true, sandbox: SANDBOX },
        { at: now - 44_000, tool: "snapshot", detail: "Looked over the page", ok: true, sandbox: SECOND },
        { at: now - 51_000, tool: "open", detail: "Opened github.com/intentic/intentic/pulls", ok: true, sandbox: SANDBOX },
        { at: now - 70_000, tool: "owner", detail: "Allowed github.com to read and act", ok: true },
        {
            at: now - 92_000,
            tool: "snapshot",
            detail: "Looked over the page",
            ok: false,
            note: "Not allowed on mail.google.com. Call ask_access with a plain reason and stop: the person allows it in their browser, or does not.",
        },
        { at: now - 95_000, tool: "tabs", detail: "Listed your tabs", ok: true },
        { at: now - 180_000, tool: "describe", detail: "Checked what it may do here", ok: true },
        { at: now - 3_600_000, tool: "connection", detail: "Connected to intentic", ok: true, sandbox: SANDBOX },
    ],
};
const several = {
    ...working,
    sandboxes: [
        { url: SANDBOX, name: "intentic", link: "open", scopes, agentWindowOpen: true, logo: LOGO },
        { url: SECOND, name: "marketing", link: "closed", scopes: { ...scopes, act: "off" }, agentWindowOpen: false, logo: LOGO_2 },
    ],
    pending: [{ sandbox: SECOND, origin: "https://x.com/*", reason: "To draft the launch thread you asked for.", at: now - 12_000 }],
};
// A list the size people's grow to, with the tab in front among them.
const MANY_SITES = [
    ["http://192.168.0.103:9120", "act"],
    ["https://api.intentic.dev", "read"],
    ["https://api.slack.com", "read"],
    ["https://app.intentic.dev", "act"],
    ["https://chatgpt.com", "act"],
    ["https://chrome.google.com", "act"],
    ["https://community.fly.io", "act"],
    ["https://console.cloud.google.com", "act"],
    ["https://console.firebase.google.com", "act"],
    ["https://dash.cloudflare.com", "act"],
    ["https://github.com", "act"],
    ["https://mail.google.com", "read"],
    ["https://news.ycombinator.com", "read"],
    ["https://www.producthunt.com", "act"],
    ["https://www.reddit.com", "act"],
    ["https://stripe.com", "read"],
    ["https://dashboard.stripe.com", "act"],
    ["https://x.com", "act"],
    ["https://www.linkedin.com", "read"],
    ["https://fly.io", "act"],
    ["https://docs.google.com", "act"],
    ["https://claude.ai", "act"],
];
const many = {
    ...several,
    pending: [],
    sandboxes: [several.sandboxes[0], { ...several.sandboxes[1], link: "open" }],
    grants: MANY_SITES.map(([origin, mode]) => ({ origin: `${origin}/*`, mode })),
};
const STATES = {
    working,
    several,
    many,
    another: {
        ...working,
        pending: [],
        offered: { url: SECOND, name: "marketing", from: "https://app.intentic.dev", paired: false },
    },
    quiet: { ...working, pending: [] },
    // An agent's update to a script the person installed, reviewed as a diff, beside the scripts already running.
    scripts: {
        ...working,
        pending: [],
        sandboxes: [{ ...working.sandboxes[0], scopes: { ...scopes, scripts: "on" } }],
        scripts: {
            availability: "ready",
            toggle: '"Allow User Scripts"',
            rows: [
                { id: "us_1", name: "PR sizes", version: "1.1", description: "Shows each pull request's size in the list.", sites: ["https://github.com/*"], connects: ["https://api.github.com"], from: "userscripts/pr-sizes.user.js", by: "intentic", on: true, stopped: undefined, autoUpdate: false, hash: "3f2a9c1be04d", errors: 0, lastError: undefined, updatedAt: now - 3_600_000 },
                { id: "us_2", name: "Quiet Jira", version: "", description: "", sites: ["https://acme.atlassian.net/*"], connects: [], from: undefined, by: "intentic", on: true, stopped: undefined, autoUpdate: true, hash: "9be01c2a77f0", errors: 2, lastError: "TypeError: Cannot read properties of null (reading 'remove')", updatedAt: now - 86_400_000 },
            ],
            requests: [
                {
                    id: "rq_1",
                    sandbox: SANDBOX,
                    kind: "update",
                    name: "PR sizes",
                    version: "1.2",
                    description: "Shows each pull request's size in the list.",
                    sites: ["https://github.com/*"],
                    connects: ["https://api.github.com"],
                    runAt: "document_idle",
                    from: "userscripts/pr-sizes.user.js",
                    hash: "c41d0e8a92b7",
                    source: "// ==UserScript==\n// @name PR sizes\n// @version 1.2\n// @match https://github.com/*/pulls*\n// @connect api.github.com\n// ==/UserScript==\nfor (const row of document.querySelectorAll('.js-issue-row')) {\n    row.dataset.size = 'large';\n}",
                    previous: "// ==UserScript==\n// @name PR sizes\n// @version 1.1\n// @match https://github.com/*/pulls*\n// @connect api.github.com\n// ==/UserScript==\nfor (const row of document.querySelectorAll('.js-issue-row')) {\n    row.dataset.size = 'big';\n}",
                    newConnects: [],
                    at: now - 12_000,
                },
            ],
        },
    },
    // A question on a page in the agent's own window, behind the person's: answered from here.
    asking: {
        ...working,
        pending: [],
        asking: [
            {
                id: "a1",
                sandbox: SANDBOX,
                tabId: 31,
                origin: "https://github.com/*",
                question: 'Your agent wants to click "Merge pull request". Allow it?',
                at: now - 6_000,
            },
        ],
    },
    front: { ...working, pending: [], settings: { openOnAsk: true, workIn: "front-tab" } },
    paused: { ...working, pending: [], paused: true },
    offline: {
        ...working,
        pending: [],
        sandboxes: [{ url: SANDBOX, name: "intentic", link: "closed", scopes: { ...scopes, act: "off" }, agentWindowOpen: false, logo: LOGO }],
    },
    offered: {
        ...working,
        sandboxes: [],
        pending: [],
        grants: [],
        log: [],
        offered: { url: SANDBOX, name: "intentic", from: "https://app.intentic.dev", paired: false },
    },
    welcome: { ...working, sandboxes: [], pending: [], grants: [], log: [] },
    // Saving sign-ins not on yet, and the badge asking for it (background/passwords/nudge.ts).
    saving: {
        ...working,
        pending: [],
        passwords: { kind: "off", turnedOff: false, enabled: false, browser: "Brave", browserSaving: "unknown" },
        passwordsNudge: "no-native",
    },
};

const stub = `<script>
// The stub. Everything the popup reaches for, and nothing else — which is also a readable list of what a
// popup is allowed to touch.
const STATES = ${JSON.stringify(STATES)};
const state = STATES[location.hash.slice(1)] ?? STATES.working;
// Read, then dropped: a state named like a tab's panel (#scripts) would otherwise scroll the page to that panel.
history.replaceState(null, "", location.pathname + location.search);
const openOn = new URLSearchParams(location.search).get("tab");
if (openOn !== null) {
    localStorage.setItem("intentic.popup.tab", openOn);
}
const listener = { addListener: () => undefined };
window.chrome = {
    runtime: {
        id: "preview",
        sendMessage: async (message) => (message.type === "state" ? state : { ok: true }),
        // No favicon cache outside the extension: each site keeps its lettered stand-in.
        getURL: (path) => "about:blank#" + path,
        onMessage: listener,
    },
    tabs: {
        query: async () => [{ id: 1, url: "https://news.ycombinator.com/item?id=1", title: "Hacker News" }],
        create: async () => undefined,
        onActivated: listener,
        onUpdated: listener,
    },
    // Granted permissions kept for the page's life, so a switch that reads them back (Downloads) stays where it was put.
    permissions: {
        granted: false,
        async request() { return (this.granted = true); },
        async remove() { this.granted = false; return true; },
        async contains() { return this.granted; },
        onAdded: listener,
        onRemoved: listener,
    },
    storage: { onChanged: listener },
};
</script>`;

const html = readFileSync(join(dist, "popup.html"), "utf8").replace(
    '<script src="popup.js"></script>',
    `${stub}\n        <script src="popup.js"></script>`,
);
writeFileSync(join(dist, "preview.html"), html);

// The store shot: the same popup at the exact 1280×800 a listing needs, in an iframe so a reviewer sees the real
// popup, not an artist's impression.
// Screenshot at 1280×800, or: (cd dist && python3 -m http.server 8791), capture http://127.0.0.1:8791/store-shot.html
const shot = `<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8" />
        <title>Intentic — store shot</title>
        <link rel="stylesheet" href="faces.css" />
        <style>
            html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; }
            body {
                display: flex; align-items: center; gap: 72px; padding: 0 90px; box-sizing: border-box;
                background: radial-gradient(120% 120% at 15% 10%, #15100b 0%, #0c0907 60%);
                color: #efe3cd; font: 300 16px/1.5 "Public Sans", system-ui, sans-serif;
            }
            h1 { font-size: 40px; font-weight: 500; line-height: 1.15; margin: 0 0 18px; letter-spacing: -0.02em; }
            p { margin: 0 0 14px; color: #b7a68d; max-width: 30ch; font-size: 18px; }
            b { color: #efe3cd; font-weight: 500; }
            .accent { color: #f59b3f; }
            .mark { width: 64px; height: 64px; margin: 0 0 26px; display: block; }
            iframe { width: 380px; height: 560px; border: 0; border-radius: 14px; background: #fff; box-shadow: 0 30px 80px rgba(0,0,0,.55); }
        </style>
    </head>
    <body>
        <div>
            <img class="mark" src="icons/icon-128.png" alt="" />
            <h1>Your agent,<br /><span class="accent">in your browser.</span></h1>
            <p>It works on the sites <b>you allow</b> — one at a time, granted here, revoked in Chrome.</p>
            <p>It works in <b>a window of its own</b>, behind yours: every action is drawn on its page, and anything that spends money or deletes something asks you first.</p>
            <p>Pause it in one click.</p>
        </div>
        <iframe src="preview.html" title="The extension's popup"></iframe>
    </body>
</html>`;
writeFileSync(join(dist, "store-shot.html"), shot);
console.log("dist/preview.html: the popup at its real 380px width.");
console.log("dist/store-shot.html: the listing screenshot, at 1280x800.");
