import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Ceilings on what this extension ships to a store, checked on every build because the regression that matters is
// silent: one `import { z } from "zod"` in anything the background bundle reaches re-adds ~330 kB of zod locales, and
// one import from the contract's barrel instead of `@intentic/sandbox-contract/webext` re-adds ~440 kB of the daemon's
// unrelated wire surface. Both type-check, both pass the tests, and neither is visible in a diff.
// Raise a number here only with the reason the bundle legitimately grew; the headroom is deliberate, not spare.

const BUDGETS = {
    // ~200 kB today: zod's runtime, @orpc's client/server, the page driver, the tools and Passwords' native port.
    // 2026-11-11: up 2 kB for the in-page overlays' stylesheet and mark (page/overlay.ts), the popup's own materials.
    // 2026-11-12: up 9 kB (260.6 to 269.2) for actions that say what became of them (tools/page.ts) and fill's steps
    // into rich editors (@intentic/browser's in-page/typing.ts), injected as source and worded for the agent.
    // 2026-11-12: up 24 kB for site kits (src/background/kits/): ChatGPT's chatgpt_image is 23.4 kB minified, nearly all
    // of it its in-page steps and the sentences it answers an agent with.
    // 2026-11-12: up 8 kB for wait_for's long waits, the in-page watch (page/waiting.ts) and the rounds and the answers
    // the agent reads (tools/page-wait.ts).
    // 2026-11-12: up 20 kB for moving files between pages and the sandbox: save_media, upload_file and the capture of
    // the agent's downloads (tools/media*.ts, page/media-driver.ts), 19.5 kB of it measured.
    // 2026-11-12: 325.5 kB with all four together and their review fixes (refusal wording, save_media's type rules,
    // the kit's tab release); the ceiling leaves 3.5 kB.
    // 2026-11-14: up 20 kB (325.5 to 345.5, measured against main's build) for the ChatGPT kit's chatgpt_send and
    // chatgpt_read: the sandbox's project (kits/chatgpt/project*.ts), the chat engine with files and tools (chat.ts),
    // and the answers it words (answers.ts). The ceiling again leaves 3.5 kB.
    // 2026-11-14: 347.1 kB (up 1.6 kB) once the ChatGPT kit moved into @intentic/site-kits behind a host interface
    // (kits/chatgpt/chrome-host.ts), so the sandbox's own browser can run it too; the ceiling now leaves 1.9 kB.
    // 2026-11-24: 349.7 kB (up 1.9 kB from main's 347.8) for the security fixes: a site's own cookies in both session
    // directions (tools/site-cookies.ts), offers taken only from the editor's origin (content/app-origins.ts), the
    // secret-field rule in page reads, and storage narrowed to trusted contexts. The ceiling leaves 1.8 kB.
    // 2026-12-14: 347.3 kB (down 3.5 kB from 350.9) with chatgpt_image retired for the daemon's make_image; the chat
    // engine it began as stays for chatgpt_send, so only its tool, its words and its input left. The ceiling, lowered
    // to match, leaves 1.7 kB.
    // 2026-12-21: 356.3 kB (up 7.3 kB from 349.0, measured against main's sources) for saving sign-ins that switches on:
    // the once-only nudge and its page's commands (passwords/nudge.ts), the browser's own "Save password?"
    // (passwords/browser-saving.ts), the status each hello to Passwords carries and its negotiation (passwords/passwords.ts, passwords/native.ts), and
    // a two-step sign-in's user name (passwords/sign-in-steps.ts). The ceiling again leaves 1.7 kB.
    // 2026-12-23: 358.1 kB (up 0.9 kB from 357.2, measured against main's sources) for the file and script code moved to
    // @intentic/browser and the contract, which Intentic Browser runs too: what it needs to work on both (a page that
    // is reached by its own means, an error said on WebKit as well as V8). The ceiling leaves 1.9 kB.
    // 2026-12-25: 361.7 kB (up 4.0 kB from 357.7, measured against main's sources) for web components in page reads: the
    // roles, slotted names and labels of controls in shadow DOM (@intentic/browser's in-page/page-actions.ts, 3.5 kB of
    // it) and the sensitive-button check across shadow roots (in-page/describing.ts). The ceiling leaves 1.8 kB.
    // 2027-01-02: 365.7 kB (up 8.7 kB from 357.0, measured against main's sources) for less work per wake and per page
    // read: one storage read where there were several (store.ts, scripts/kept.ts, 2.0 kB), scripts left registered when
    // nothing about them changed (scripts/runtime.ts, passwords/passwords.ts, 1.4 kB), and page reads and captures that
    // stop at the first answer (@intentic/browser's page-actions.ts and files.ts, the ChatGPT kit's page-hands.ts,
    // tools/fit-capture.ts, 2.9 kB); the rest is under 0.5 kB a file. The ceiling leaves 1.8 kB.
    "background.js": 367_500,
    // Injected into the editor's pages (app.intentic.dev), so it stays a few constants and a listener. 374 bytes before
    // 2026-11-24, when it gained the app-origin check.
    "pair-bridge.js": 4_000,
    // The popup's own script; it holds no schema surface. 20.6 kB on 2026-10-28, up from 16.9 kB, for the Sandboxes
    // section that lists every paired sandbox and pairs another (sandboxes-section.ts).
    // 2026-11-04: up for Scripts (scripts-section.ts, line-diff.ts), the install card with its code and an update's diff.
    "popup.js": 36_000,
    // Injected on all sites while Passwords is on: capture, fill UI, and toast only (no zod).
    "passwords.js": 18_000,
    // The Passwords page (passwords.html), opened once to turn saving on: the popup's DOM helpers and its Passwords
    // words, no schema surface.
    "passwords-page.js": 6_000,
};

const dist = join(import.meta.dirname, "..", "dist");
const over = [];
const sizes = [];
for (const [file, budget] of Object.entries(BUDGETS)) {
    const bytes = statSync(join(dist, file)).size;
    sizes.push(`${file} ${(bytes / 1000).toFixed(1)} kB / ${(budget / 1000).toFixed(0)} kB`);
    if (bytes > budget) {
        over.push(`${file} is ${(bytes / 1000).toFixed(1)} kB, over its ${(budget / 1000).toFixed(0)} kB budget.`);
    }
}

// An unexpected file in dist/ is uploaded to the store as-is: a stray source map or scratch file ships to users.
// `fonts/` and `faces.css` are the app's own faces for the popup (Public Sans, and JetBrains Mono for a script's code,
// ~100 kB together), from _tools/scripts/fonts.mjs.
const EXPECTED = new Set([
    "background.js",
    "pair-bridge.js",
    "passwords.js",
    "passwords-page.js",
    "passwords.html",
    "popup.js",
    "popup.html",
    "faces.css",
    "look.css",
    "fonts",
    "manifest.json",
    "icons",
]);
const strays = readdirSync(dist).filter((entry) => !EXPECTED.has(entry));

if (over.length > 0 || strays.length > 0) {
    for (const line of over) {
        console.error(line);
    }
    if (strays.length > 0) {
        console.error(`dist/ holds files the store upload does not expect: ${strays.join(", ")}`);
    }
    console.error(
        "See what is in it with: bun build _devices/webext/src/background/main.ts --minify --metafile-md=/tmp/webext-size.md --outfile=/tmp/webext-size.js",
    );
    process.exit(1);
}

console.log(`dist: ${sizes.join(", ")}`);
