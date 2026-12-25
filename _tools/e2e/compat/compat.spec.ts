import { PrismaClient } from "@intentic/prisma";
import { insidePath, page as pages } from "@intentic/sandbox-contract/app-routes";
import { sandboxIdFromToken, sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { type BrowserContext, expect, type Page, type Request, test } from "@playwright/test";
import { PrismaPg } from "@prisma/adapter-pg";
import { GOOGLE_BUTTON, newPerson, type Person, signInToGoogle } from "../signin/google.js";
import { ENV_GOOGLE_KEY, stackDatabase, stackUrls } from "../signin/tier.js";
import { type DaemonUnderTest, daemonUnderTest } from "./compat-tier.js";

// TODAY'S EDITOR AGAINST THE SANDBOX OWNERS RUN. A person signs in to this commit's web build, is given a sandbox served
// by the released daemon (a row on the platform pointing at it, as `ic sandbox connect` leaves one), and opens the pages
// most of a day is spent on: the agent board, the files, a chat, and the Sandbox page. Each must draw with nothing
// failing on the way: no call the daemon refused, no read that failed, no uncaught error, and not the "too old" page,
// which would mean the release owners run is below the floor this editor supports (OLDEST_SUPPORTED_DAEMON).
//
// What it does not do is use them: a turn needs a model, and a written file proves nothing a read does not. Its claim is
// the one the deploy needs: the editor that is about to ship opens on the sandboxes that are already out there.

const SANDBOX_ID = `compat-sandbox`;
const SANDBOX_NAME = `Released sandbox`;

// The pages, and what each has to show before it counts as drawn: the board's cards and buttons, the files' tabs, a
// chat's box to type in, the Sandbox page's overview under the sandbox's own name (its card's heading: the hub's own
// heading names the place, "Sandbox settings", not whose it is). Read off the page's structure and the seeded
// name rather than its words, so a reworded label does not fail a check about versions.
// Each at its address inside the person's sandbox, which names it: signing in left the account a setup row of its own
// (the wizard's), which an address naming no sandbox would open instead.
const PAGES: readonly { readonly path: string; readonly drawn: (page: Page) => Promise<void> }[] = [
    { path: insidePath(SANDBOX_ID, pages.agents()), drawn: (page) => expect(page.locator(`main`).getByRole(`button`).first()).toBeVisible() },
    { path: insidePath(SANDBOX_ID, pages.workspace()), drawn: (page) => expect(page.locator(`main`).getByRole(`tablist`).first()).toBeVisible() },
    // A desktop's /chat lands on the board, with the chat docked in the side panel beside it rather than inside `main`:
    // its composer is what counts as drawn.
    { path: insidePath(SANDBOX_ID, pages.chat()), drawn: (page) => expect(page.locator(`textarea[name="draft"]`).first()).toBeVisible() },
    {
        path: insidePath(SANDBOX_ID, pages.sandboxSettings(`overview`)),
        drawn: (page) => expect(page.locator(`main`).getByRole(`heading`, { level: 2, name: SANDBOX_NAME })).toBeVisible(),
    },
];

// A released daemon's own bug, fixed in the daemon since, which no editor can step around: it answered the call before
// the editor could know. Each entry names exactly the release that carries it, so the next release is judged in full.
// 1.466.0 refused a caller with no identity at the Messages lists (403, s2s/askers.ts NOBODY_LISTS), which a daemon with
// its auth off, as this tier runs it, sees on every page (run 50819312516). Where a page stays open long enough for the
// editor's retries to run out, the same refusal is also said as a failed query (run 50949757358).
const KNOWN_DEFECTS = new Map<string, readonly RegExp[]>([
    [
        `1.466.0`,
        [
            /^GET \/s2s\/(?:threads|contacts) answered 403$/u,
            /^query \["s2s-(?:threads|contacts)",[^\]]*\] failed .*This shell names no conversation/u,
        ],
    ],
    // 1.474.0 predates device-bound sessions and has no record of the seeded token at its renewal route. The editor
    // keeps that unbound session and carries on after this refused binding attempt; each page load tries it once.
    [`1.474.0`, [/^POST \/system\/session answered 401$/u]],
]);
const knownDefect = (version: string, trouble: string): boolean => (KNOWN_DEFECTS.get(version) ?? []).some((defect) => defect.test(trouble));

// The same, for a call the release can leave unanswered for good: it is not waited for, while a refusal or a failure of
// it still counts. 1.470.0 read Claude's catalog off a CLI probe with no deadline, so a CLI that hung on a busy runner
// held both of these until a restart, on a page that had drawn (claude-models.ts CLI_PROBE_TIMEOUT_MS, run 51557985581).
const KNOWN_UNANSWERED = new Map<string, readonly string[]>([[`1.470.0`, [`/usage/capacity`, `/providers/claude/models`]]]);

// How long the daemon's traffic must stay quiet before a page counts as settled. Its /events stream never ends and is
// not counted; everything else a page asks on arrival has answered by then.
const QUIET_MS = 2_000;

const googleKey = (): string => {
    const key = process.env[ENV_GOOGLE_KEY];
    if (key === undefined) {
        throw new Error(`the sign-in stack's Google key is missing: run this through compat.playwright.config.ts`);
    }
    return key;
};

// The platform's row for the person's sandbox, as connecting one leaves it: owned by them, seen, and addressed at the
// daemon under test. The connect token is the daemon's own, so its /health names the id the editor checks for.
const giveSandbox = async (person: Person, daemon: DaemonUnderTest): Promise<void> => {
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: stackDatabase() }) });
    try {
        const owner = await prisma.user.findUniqueOrThrow({ where: { email: person.email } });
        await prisma.sandbox.create({
            data: {
                id: SANDBOX_ID,
                name: SANDBOX_NAME,
                ownerId: owner.id,
                token: daemon.connectToken,
                tokenDigest: sha256Hex(daemon.connectToken),
                tunnelId: sandboxIdFromToken(daemon.connectToken) ?? ``,
                daemonUrl: daemon.url,
                lastSeenAt: new Date(),
            },
        });
    } finally {
        await prisma.$disconnect();
    }
};

interface Watch {
    // Everything that went wrong, each in one line, for the assertion to print whole.
    readonly troubles: string[];
    // How many /events streams the daemon has answered: the connection every read the editor makes waits on. Each page
    // load opens its own.
    readonly streams: () => number;
    // Whether the daemon's traffic, the stream aside, has been quiet for QUIET_MS.
    readonly settled: () => boolean;
    // How many calls reached the daemon, so a run that asked it nothing cannot pass as one where nothing failed.
    readonly calls: () => number;
}

// What a page did against the daemon and in itself, from the moment this is called.
const watch = (page: Page, daemon: DaemonUnderTest): Watch => {
    const troubles: string[] = [];
    const open = new Set<Request>();
    let lastHeard = Date.now();
    let streams = 0;
    let calls = 0;
    let loadingDocument = false;
    const ours = (request: Request): boolean => request.url().startsWith(daemon.url);
    const named = (request: Request): string => `${request.method()} ${new URL(request.url()).pathname}`;
    // Background telemetry flushes (/logs/client, /extensions/usage) run on timers and do not represent page work
    // holding up settlement. Their failures and calls are still recorded.
    const background = (request: Request): boolean => {
        const path = new URL(request.url()).pathname;
        return path === `/logs/client` || path === `/extensions/usage` || (KNOWN_UNANSWERED.get(daemon.version) ?? []).includes(path);
    };
    page.on(`framenavigated`, (frame) => {
        if (frame === page.mainFrame() && loadingDocument) {
            // A keepalive report from the document we left can outlive navigation without Playwright reporting
            // its completion. It is no longer work this page is waiting for; its eventual failures are still heard.
            open.clear();
            lastHeard = Date.now();
            loadingDocument = false;
        }
    });
    page.on(`request`, (request) => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
            loadingDocument = true;
        }
        if (ours(request)) {
            calls += 1;
            if (!background(request)) {
                open.add(request);
                lastHeard = Date.now();
            }
        }
    });
    page.on(`response`, (response) => {
        const request = response.request();
        if (!ours(request)) {
            return;
        }
        // A stream answers its headers and stays open for as long as the page does; it is not traffic still owed.
        if ((response.headers()[`content-type`] ?? ``).includes(`text/event-stream`)) {
            open.delete(request);
            streams += response.ok() && new URL(request.url()).pathname.endsWith(`/events`) ? 1 : 0;
        }
        if (response.status() >= 400) {
            troubles.push(`${named(request)} answered ${response.status()}`);
        }
    });
    const done = (request: Request): void => {
        if (open.delete(request)) {
            // Only a tracked daemon call affects its quiet window, never preview probes or a retired document.
            lastHeard = Date.now();
        }
    };
    page.on(`requestfinished`, done);
    page.on(`requestfailed`, (request) => {
        done(request);
        // A navigation cancels what the page it left was still asking; that is the browser, not the daemon.
        const failure = request.failure()?.errorText ?? ``;
        if (ours(request) && !failure.includes(`ERR_ABORTED`)) {
            troubles.push(`${named(request)} failed: ${failure}`);
        }
    });
    page.on(`console`, (message) => {
        // Every read that finally failed is logged by the editor's query cache as `query <key> failed`.
        if (/^query .* failed/u.test(message.text())) {
            troubles.push(message.text());
        }
    });
    page.on(`pageerror`, (error) => troubles.push(`uncaught: ${error.message}`));
    return { troubles, streams: () => streams, settled: () => open.size === 0 && Date.now() - lastHeard >= QUIET_MS, calls: () => calls };
};

const signIn = async (context: BrowserContext, person: Person): Promise<Page> => {
    await signInToGoogle(context, person, googleKey());
    const page = await context.newPage();
    await page.goto(`${stackUrls().web}/login`);
    await page.getByRole(`button`, { name: GOOGLE_BUTTON }).click();
    await expect(page).not.toHaveURL(/\/login(?:[?#]|$)/u);
    return page;
};

// The sandbox's own sign-in, as an earlier one leaves it: the session the editor keeps per sandbox in this browser
// (sandboxSession.ts, `intentic.session.<id>`, inside the signed-in account's own drawer `intentic@<account>/`, which
// the browser's pointer `intentic.signedInAs` names). The daemon runs with its auth off, so the token is never checked; what is
// spared is the exchange (`POST /system/session`), which a daemon that verifies nobody refuses, and which the sign-in
// tier and the daemon's own suites cover. Far enough out that the editor never asks to renew it for age. A daemon
// from before device keys refuses the one binding attempt instead, which KNOWN_DEFECTS names for its exact release.
const SESSION_DAYS = 30;
const keepSandboxSession = async (page: Page, person: Person): Promise<void> => {
    // All visits share this origin's storage. Seed it here, where storage is available, rather than in each blank tab.
    // A key outside the drawer is nobody's once one is open, and the editor would never read it.
    await page.evaluate(
        ({ key, session }) => {
            const account = localStorage.getItem(`intentic.signedInAs`);
            localStorage.setItem(account === null ? key : `intentic@${account}/${key}`, JSON.stringify(session));
        },
        {
            key: `intentic.session.${SANDBOX_ID}`,
            session: { token: `compat`, expiresAt: Date.now() + SESSION_DAYS * 86_400_000, email: person.email },
        },
    );
};

// WHAT THE VERSION CARD SAYS ABOUT THE RELEASED SANDBOX (VersionDrift, on the Sandbox page). A wholesale
// disagreement, most of the routes both sides print differing in what a call needs, is never an ordinary release gap:
// it is a contract built from other source or another zod, and every sandbox out there would open on "far apart". That
// fails. A partial one is how a page ahead of the last release reads every day (a route it added, an enum that grew),
// and failing on it would stop every deploy until the next release; it is recorded on the run instead, so the
// gap the next release closes is one look away. The hosted editor ships with the release (ship-web.sh), so no new
// sandbox meets this page's drift.
const judgeDrift = async (page: Page, daemon: DaemonUnderTest): Promise<void> => {
    const card = page.locator(`[data-drift-scope]`);
    if ((await card.count()) === 0) {
        return;
    }
    const scope = await card.first().getAttribute(`data-drift-scope`);
    const said = ((await card.first().textContent()) ?? ``).replace(/\s+/gu, ` `).trim();
    test.info().annotations.push({ type: `drift`, description: `${scope ?? `unknown`} against ${daemon.version}: ${said}` });
    expect(scope, `the editor reads ${daemon.version} as a wholly different contract: ${said}`).not.toBe(`wholesale`);
};

test(`today's editor opens its main pages on the released sandbox with nothing failing`, async ({ browser }) => {
    const daemon = daemonUnderTest();
    test.info().annotations.push({ type: `daemon`, description: `${daemon.version} at ${daemon.url}` });
    const person = newPerson(`compat`);
    // Each visit must load this build from the server. The offline worker can intercept startup chunks (and bypass
    // Playwright's Google routes); its cache is outside the editor/daemon compatibility this tier measures.
    const context = await browser.newContext({ locale: `en-US`, viewport: { width: 1280, height: 800 }, serviceWorkers: `block` });
    const signInPage = await signIn(context, person);
    await giveSandbox(person, daemon);
    await keepSandboxSession(signInPage, person);
    await signInPage.close();

    const visits: Watch[] = [];
    for (const { path, drawn } of PAGES) {
        // Each visit owns its traffic. A reload can strand an unloading page's keepalive log request without a
        // completion event (run 39960347465); it must not keep the next page busy forever.
        const page = await context.newPage();
        const seen = watch(page, daemon);
        visits.push(seen);
        await test.step(path, async () => {
            const before = seen.streams();
            await page.goto(`${stackUrls().web}${path}`);
            await expect.poll(seen.streams, { message: `the editor never opened the daemon's /events stream on ${path}` }).toBeGreaterThan(before);
            // Below the floor the editor draws one page instead of any of these, and the release owners run must never
            // be. Waited for beside the quiet, since a daemon that old never goes quiet: with no roster revision on its
            // heartbeats, the editor reads its whole roster again every two seconds (daemon-floor.ts says so).
            // The DOM is watched beside the poll, never asked from inside it: a query on a page busy parsing its chunks
            // took up to 27s, which left three samples in the minute and a quiet window nobody saw (run 51557985581).
            let tooOld = false;
            page.locator(`[data-too-old]`)
                .first()
                .waitFor({ state: `attached`, timeout: 60_000 })
                .then(
                    () => (tooOld = true),
                    // allow(silent-catch): never drawn, or the page closed first; either way it is not the too-old page
                    () => false,
                );
            const outcome = (): string => (seen.settled() ? `settled` : tooOld ? `too old` : `busy`);
            // The sample that ended the wait is the one judged: a second look reads another moment, and a page's next
            // refetch landing right after the quiet window read as `busy` and failed as "too old" (run 38919885439).
            let ended = `busy`;
            await expect
                .poll(() => (ended = outcome()), { message: `the daemon's traffic never went quiet on ${path}`, timeout: 60_000 })
                .not.toBe(`busy`);
            expect(ended, `the editor calls ${daemon.version} too old for it`).toBe(`settled`);
            // Nor any other gate (connecting, warming, refused): the page itself, drawn.
            await expect(page.locator(`[data-sandbox-gate]`)).toHaveCount(0);
            await drawn(page);
            await judgeDrift(page, daemon);
        });
        await page.close();
    }
    expect(
        visits.flatMap((seen) => seen.troubles).filter((trouble) => !knownDefect(daemon.version, trouble)),
        `what went wrong against ${daemon.version}`,
    ).toEqual([]);
    expect(
        visits.reduce((total, seen) => total + seen.calls(), 0),
        `calls the pages made to the daemon`,
    ).toBeGreaterThan(PAGES.length * 4);
    await context.close();
});
