import { INSTALL_SCRIPTS, PLATFORM_WEB_ORIGIN } from "@intentic/constants";
import { DESKTOP_ROUTES } from "./src/lib/desktop-downloads";
import { createReleaseResolver } from "./src/lib/release";
import liveJson from "./content/live.json";
import { type LiveContent, type LiveSwitch, parseLiveContent } from "./src/lib/live";
import { cacheControlFor } from "./src/lib/worker/cache-policy";
import { createLiveContentResolver } from "./src/lib/worker/live-resolver";
import { pcSummaryResponse } from "./src/lib/worker/pc-summary";
import { serveOsRelease } from "./src/lib/worker/os-releases";
import { packedHeaders, packedPage, standsAsBuilt } from "./src/lib/worker/packed-page";
import { serveReleaseInstaller } from "./src/lib/worker/release-installer";
import { injectPs1, injectSh, parseVerbRoute, refusalScript, resolveVerbRequest, scriptUrlOf, type VerbRequest } from "./src/lib/worker-verbs";
import { aiFetchOf, sendAiFetch } from "./src/lib/ai-fetch";
import { handleSiteWire, type WireEnv } from "./src/lib/site-wire";

// The Worker's bindings: the static assets, and the site counter's PostHog key and salt (lib/site-wire.ts), set as Worker
// secrets; the counter sends nothing without the key.
interface WorkerEnv extends WireEnv {
    readonly ASSETS: { fetch: typeof fetch };
}

// Cloudflare's two-letter country for the visitor, or undefined where it does not know (`XX`, Tor, a local run).
const countryOf = (request: Request): string | undefined => {
    const country = request.cf?.country;
    return country === undefined || country === "" || country === "XX" ? undefined : country;
};

// Vanity install-script paths, from @intentic/constants' table, which the app also writes into its one-liners.
const SCRIPTS: Record<string, string> = Object.fromEntries(Object.values(INSTALL_SCRIPTS).map((script) => [script.path, script.file]));

// /product/<verb> became /features/<verb>, and the feature pages then became the docs pages below; kept since URLs,
// unlike labels, get bookmarked elsewhere. "delegate" was the self-hosting page, which is /server/ now.
const MOVED_VERBS: Record<string, string> = {
    orchestrate: "run",
    empower: "connect",
    supervise: "review",
};

// Pages moved or retired, matched exactly not by prefix. /developers/http moved into the generated /api/ page; /earn
// was the revenue-share offer, retired when intentic went free, and a Hacker News post still links to it.
const MOVED_PAGES: Record<string, string> = {
    "/developers/http": "/api/",
    "/earn": "/pricing/",
    "/desk": "/",
    // The feature pages retired on 2026-12-21: Product became the things a reader gets (the machines, the devices, the
    // extensions), and each feature's address goes to the docs page that explains it. The index goes home, whose tour
    // is the same four subjects. Self-hosting was a feature page before that; a reader's own server has a page again.
    "/features": "/",
    "/features/run": "/docs/parallel-agents/",
    "/features/connect": "/docs/capabilities/",
    "/features/automate": "/docs/automations/",
    "/features/review": "/docs/review/",
    "/features/host": "/server/",
    "/product/delegate": "/server/",
    // The /developers book, then the docs' Build shelf: the how-to is a guide each now, and the fields stayed lookup pages.
    "/developers": "/docs/extension-kit/",
    "/developers/build": "/docs/build-extension/",
    "/developers/manifest": "/docs/build/manifest/",
    "/developers/host": "/docs/build/host/",
    "/developers/publish": "/docs/publish-extension/",
    "/developers/verify": "/docs/publish-extension/",
    "/developers/maintain": "/docs/publish-extension/",
    "/docs/build": "/docs/extension-kit/",
    "/docs/build/extension": "/docs/build-extension/",
    "/docs/build/publish": "/docs/publish-extension/",
    "/docs/build/verify": "/docs/publish-extension/",
    "/docs/build/maintain": "/docs/publish-extension/",
    "/docs/extensions": "/docs/install-extension/",
    "/docs/extensions/publish": "/docs/publish-extension/",
    // The docs became the map of the parts and one short guide per task (2026-12-23), so a page about several things at
    // once lands on the one that answers what it was opened for.
    "/docs/architecture": "/docs/security/",
    "/docs/sandboxing": "/docs/security/",
    "/docs/glossary": "/docs/",
    "/docs/way-in": "/docs/relay/",
    "/docs/worksite": "/docs/",
    "/docs/big-picture": "/docs/",
    "/docs/first-task": "/docs/quickstart/",
    "/docs/joining": "/docs/invite/",
    "/docs/reference-architecture": "/docs/autonomous-employees/",
};

/** A moved address split at its fragment: a page merged into another lands on its section, so the hash rides after
 *  the query string rather than inside the path. */
function splitMoved(moved: string): { path: string; hash: string } {
    const at = moved.indexOf("#");
    return at === -1 ? { path: moved, hash: "" } : { path: moved.slice(0, at), hash: moved.slice(at) };
}

/** A moved page's Markdown mirror moves with it: /a/b.md follows /a/b/, and a section's index /a/ is served as /a.md. */
function movedMirror(pathname: string): string | undefined {
    if (!pathname.endsWith(".md")) {
        return undefined;
    }
    const page = MOVED_PAGES[pathname.slice(0, -".md".length)];
    if (page === undefined) {
        return undefined;
    }
    const { path } = splitMoved(page);
    return path === "/" ? "/index.md" : `${path.replace(/\/$/u, "")}.md`;
}

function movedPath(pathname: string): string | undefined {
    const exact = MOVED_PAGES[pathname.replace(/\/$/u, "")] ?? movedMirror(pathname);
    if (exact !== undefined) {
        return exact;
    }
    let moved: string | undefined;
    if (pathname === "/product" || pathname.startsWith("/product/")) {
        // An old verb resolves through the retired feature page it became; anything else under it goes home.
        const verb = pathname.slice("/product".length).replace(/^\//u, "").split("/")[0]?.replace(/\.md$/u, "") ?? "";
        const feature = `/features${verb === "" ? "" : `/${MOVED_VERBS[verb] ?? verb}`}`;
        moved = MOVED_PAGES[feature] ?? "/";
    } else if (pathname.startsWith("/features/")) {
        // A feature page from before the four (chat, workspace, fleet…) has no page of its own any more.
        moved = "/";
    }
    if (moved === undefined) {
        return undefined;
    }
    // trailingSlash: "always": a moved page needs the slashed form; real files (.md, llms.txt) keep their name.
    return /\.[a-z0-9]+$/iu.test(moved) || moved.endsWith("/") ? moved : `${moved}/`;
}

// A request for a page rather than a file: a GET (or HEAD) whose last segment has no extension, or that a browser sent
// asking for HTML.
function isNavigation(request: Request, url: URL): boolean {
    if (request.method !== "GET" && request.method !== "HEAD") {
        return false;
    }
    return !/\.[a-z0-9]+$/iu.test(url.pathname) || request.headers.get("accept")?.includes("text/html") === true;
}

// HSTS on every https response, so a return visit skips the plaintext hop; `preload` is intentionally unset.
const HSTS = "max-age=31536000; includeSubDomains";

// /sitemap.xml is where naive tools guess; the real document is /sitemap-index.xml, named in robots.txt.
const SITEMAP_ALIAS = "/sitemap.xml";

// A `.md` mirror cannot carry `<link rel=canonical>`, so this sets it via header, pointing at the matching page;
// otherwise the pair reads as duplicate content.
function canonicalForMarkdown(pathname: string): string | undefined {
    if (!pathname.endsWith(".md")) {
        return undefined;
    }
    const withoutExt = pathname.slice(0, -".md".length);
    return withoutExt === "/index" ? "/" : `${withoutExt}/`;
}

// Desktop download URLs never carry a version; the resolved file does. Path table shared with the dev server.

// Resolved download and the release label share one resolver, so the version /download/ shows is the one a route serves.
const releases = createReleaseResolver((input, init) => fetch(input, init));
const resolveDownload = releases.resolveDownload;

// What /desktop/latest.json answers: the version and date the download routes would serve right now.
const LATEST_JSON_PATH = "/desktop/latest.json";

async function latestReleaseJson(): Promise<Response> {
    const release = await releases.latestRelease();
    // 503 not 200-with-nothing: the page treats anything but a version as "keep the label that was built in".
    return Response.json(release, {
        status: release === null ? 503 : 200,
        headers: { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" },
    });
}

const liveContent = createLiveContentResolver((input, init) => fetch(input, init));
// The document this deploy's pages were built with, as LiveNotice.astro read it.
const builtContent = parseLiveContent(liveJson);

// Switch controls matched by what a control already looks like (`a.btn` to the app host, or a download href).
const APP_HOST = new URL(PLATFORM_WEB_ORIGIN).host;
const WORKSPACE_CONTROLS = `a.btn[href*="${APP_HOST}"]`;
const DOWNLOAD_CONTROLS = "a[data-download-cta], a[href^='/desktop/'], a[href^='/os/']";

// Closes an `<a>`: removes `href` (inert and unfocusable everywhere, stronger than styling) rather than repointing it,
// and sets the reason as its `title`; the notice strip carries the visible explanation.
const disable = (control: LiveSwitch) => ({
    element(element: HTMLRewriterElement) {
        element.removeAttribute("href");
        element.setAttribute("aria-disabled", "true");
        element.setAttribute("data-live-disabled", "");
        if (control.reason !== "") {
            element.setAttribute("title", control.reason);
        }
    },
});

// Overrides the built page with the live document; every handler edits existing markup only, and `setInnerContent`
// escapes by default. Marked `must-revalidate`, since a cached notice could otherwise not be taken down.
function withLiveContent(response: Response, live: LiveContent): Response {
    const { notice, switches } = live;
    let rewriter = new HTMLRewriter()
        .on("[data-live-notice]", {
            element(element) {
                if (notice.active) {
                    element.removeAttribute("hidden");
                } else {
                    element.setAttribute("hidden", "");
                }
                element.setAttribute("data-tone", notice.tone);
            },
        })
        .on("[data-live-notice-message]", {
            element(element) {
                element.setInnerContent(notice.message);
            },
        })
        .on("[data-live-notice-link]", {
            element(element) {
                if (notice.active && notice.href !== "") {
                    element.removeAttribute("hidden");
                    element.setAttribute("href", notice.href);
                    element.setInnerContent(notice.linkLabel);
                } else {
                    element.setAttribute("hidden", "");
                }
            },
        });
    if (!switches.workspace.enabled) {
        rewriter = rewriter.on(WORKSPACE_CONTROLS, disable(switches.workspace));
    }
    if (!switches.download.enabled) {
        rewriter = rewriter.on(DOWNLOAD_CONTROLS, disable(switches.download));
    }
    const headers = new Headers(response.headers);
    headers.set("cache-control", "public, max-age=0, must-revalidate");
    return rewriter.transform(new Response(response.body, { status: response.status, statusText: response.statusText, headers }));
}

// Redirects http to https and www to the bare domain, folding in any moved path so a legacy link takes one hop, not
// two. Without this every page had a crawlable twin (plaintext, or on www) splitting search signals.
function httpsRedirect(url: URL): Response | undefined {
    const www = url.hostname.startsWith("www.");
    if (url.protocol !== "http:" && !www) {
        return undefined;
    }
    const secure = new URL(url.href);
    secure.protocol = "https:";
    if (www) {
        secure.hostname = url.hostname.slice("www.".length);
    }
    const moved = movedPath(url.pathname);
    if (moved === undefined) {
        secure.pathname = url.pathname;
    } else {
        const { path, hash } = splitMoved(moved);
        secure.pathname = path;
        secure.hash = hash;
    }
    return Response.redirect(secure.href, 301);
}

// The asset layer adds a page's trailing slash with a 307, which tells a crawler the slashless URL may come back, so
// every link to /docs held its signals apart from /docs/. Only that exact hop is made permanent; any other redirect stands.
function permanentSlash(response: Response, url: URL): Response {
    const location = response.headers.get("location");
    if (response.status !== 307 || location === null) {
        return response;
    }
    const target = new URL(location, url);
    if (target.origin !== url.origin || target.pathname !== `${url.pathname}/`) {
        return response;
    }
    return Response.redirect(target.href, 301);
}

// The one piece of the Worker's execution context used here: work that may finish after the response has gone.
interface WorkerContext {
    waitUntil(promise: Promise<unknown>): void;
}

export default {
    async fetch(request: Request, env: WorkerEnv, ctx?: WorkerContext): Promise<Response> {
        const url = new URL(request.url);

        // The site counter answers before anything else: no live notice, redirect or asset is any of its business.
        if (url.pathname === "/wire/site") {
            return handleSiteWire(request, env, countryOf(request));
        }

        const secure = httpsRedirect(url);
        if (secure !== undefined) {
            return secure;
        }

        const packing = packedPage(request, url, env.ASSETS);
        const response = await route(request, url, env);

        // Rewrite only documents; `/demo/` is skipped since it is an app with no notice strip or controls to rewrite.
        // Assets and redirects can return while GitHub is slow or a notice refresh is in flight.
        const isDocument = response.headers.get("content-type")?.includes("text/html") === true;
        const live = isDocument && !url.pathname.startsWith("/demo") ? await liveContent() : undefined;
        const packed = isDocument && response.status === 200 && standsAsBuilt(live, builtContent) ? await packing : undefined;
        const shaped = live !== undefined && packed === undefined ? withLiveContent(response, live) : response;

        // An AI assistant or crawler reading a page is counted after the response, so the count never delays it.
        const aiFetch = aiFetchOf(request.headers.get("user-agent") ?? "", url.pathname, shaped.status, request.cf?.verifiedBotCategory);
        if (aiFetch !== undefined) {
            ctx?.waitUntil(sendAiFetch(env, url.origin, aiFetch));
        }

        // Header sets are immutable on a response that came from fetch(), so this is a copy either way.
        const headers = packed === undefined ? new Headers(shaped.headers) : packedHeaders(shaped.headers);
        headers.set("strict-transport-security", HSTS);
        const cacheControl = cacheControlFor(url.pathname, shaped.status);
        if (cacheControl !== undefined) {
            headers.set("cache-control", cacheControl);
        }
        const { status, statusText } = shaped;
        return packed === undefined
            ? new Response(shaped.body, { status, statusText, headers })
            : new Response(packed, { status, statusText, headers, encodeBody: "manual" });
    },
};

// Desktop download route, split out from `route` since it is the only branch that makes its own decision rather than
// just picking an asset.
async function desktopDownload(
    download: (typeof DESKTOP_ROUTES)[string],
    request: Request,
    url: URL,
    env: { ASSETS: { fetch: typeof fetch } },
): Promise<Response> {
    // The switch is the route's: these URLs are published everywhere, so a dimmed button alone would not stop it.
    const live = await liveContent();
    if (live?.switches.download.enabled === false) {
        return Response.redirect(new URL("/download/", url).href, 302);
    }
    const staged = await env.ASSETS.fetch(new Request(new URL(`/desktop/${download.staged}`, url), request));
    if (staged.ok) {
        const headers = new Headers(staged.headers);
        headers.set("content-disposition", `attachment; filename="${download.staged}"`);
        return new Response(staged.body, { status: staged.status, headers });
    }
    // Keyed on the staged name, not the route, so /desktop and /desktop/windows share one resolution.
    return Response.redirect(await resolveDownload(download.asset, download.staged, download.instead), 302);
}

async function route(request: Request, url: URL, env: WorkerEnv): Promise<Response> {
    if (url.pathname === SITEMAP_ALIAS) {
        return Response.redirect(new URL("/sitemap-index.xml", url).href, 301);
    }

    // Checked before the asset layer, so a moved path never hits its would-be 404; the query string rides along.
    const moved = movedPath(url.pathname);
    if (moved !== undefined) {
        const { path, hash } = splitMoved(moved);
        return Response.redirect(new URL(`${path}${url.search}${hash}`, url).href, 301);
    }

    if (url.pathname === LATEST_JSON_PATH) {
        return latestReleaseJson();
    }

    const releaseInstaller = await serveReleaseInstaller(request, url);
    if (releaseInstaller !== undefined) {
        return releaseInstaller;
    }

    if (url.pathname === "/os/pcs/summary.json") {
        return pcSummaryResponse(request.method);
    }

    const osRelease = await serveOsRelease(request, url);
    if (osRelease !== undefined) {
        return osRelease;
    }

    const download = DESKTOP_ROUTES[url.pathname.replace(/\/$/, "")];
    if (download !== undefined) {
        return desktopDownload(download, request, url, env);
    }

    const canonical = canonicalForMarkdown(url.pathname);
    if (canonical !== undefined) {
        const asset = await env.ASSETS.fetch(request);
        if (asset.status !== 200) {
            return asset;
        }
        return new Response(asset.body, {
            status: asset.status,
            headers: {
                "content-type": "text/markdown; charset=utf-8",
                link: `<${new URL(canonical, url).href}>; rel="canonical"`,
            },
        });
    }

    // Matches vanity paths slash-insensitively; non-vanity requests fall through with the original request.
    const vanity = url.pathname !== "/" && url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;

    // History-mode SPA fallback: serves the demo's document for any /demo/ navigation that misses a real file, at the
    // address asked for, so the app's router reads the path and query. A navigation is a GET with no file extension,
    // whatever it accepts: an AI fetcher sends `*/*`, and a missing `.js` must stay a 404. The document is fetched by its
    // folder, since the asset layer answers `/demo/index.html` with a 307 to `/demo/`, losing the path and query.
    if (url.pathname.startsWith("/demo") && isNavigation(request, url)) {
        const asset = await env.ASSETS.fetch(request);
        return asset.status === 404 ? env.ASSETS.fetch(new Request(new URL("/demo/", url), request)) : asset;
    }

    const file = SCRIPTS[vanity];
    if (file === undefined) {
        // The one-liner routes (`/<verb>/<arg>`); the flat paths above keep answering exactly as before.
        const userAgent = request.headers.get("user-agent");
        const verbRoute = parseVerbRoute(url.pathname, userAgent);
        if (verbRoute !== undefined) {
            return serveVerb(verbRoute, url, env, userAgent);
        }
        return permanentSlash(await env.ASSETS.fetch(request), url);
    }
    const asset = await env.ASSETS.fetch(new Request(new URL(`/scripts/${file}`, url), request));
    return new Response(asset.body, { status: asset.status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

// A one-liner's script, per verb and shell, never cached: the body differs by User-Agent and carries the argument.
const VERB_HEADERS = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", vary: "user-agent" };

async function serveVerb(verbRoute: VerbRequest, url: URL, env: { ASSETS: { fetch: typeof fetch } }, userAgent: string | null): Promise<Response> {
    const resolved = resolveVerbRequest(verbRoute);
    if ("error" in resolved) {
        const script = refusalScript(verbRoute.shell, resolved.error, userAgent);
        return script === undefined
            ? new Response(`${resolved.error}\n`, { status: 400, headers: VERB_HEADERS })
            : new Response(script, { status: 200, headers: VERB_HEADERS });
    }
    const file = verbRoute.shell === "ps1" ? resolved.files.ps1 : resolved.files.sh;
    const asset = await env.ASSETS.fetch(new Request(new URL(`/scripts/${file}`, url)));
    if (!asset.ok) {
        return new Response(`The ${verbRoute.verb} script is not on this site right now.\n`, { status: 404, headers: VERB_HEADERS });
    }
    const script = await asset.text();
    const body = verbRoute.shell === "ps1" ? injectPs1(script, resolved) : injectSh(script, resolved, scriptUrlOf(url.host, verbRoute));
    return new Response(body, { status: 200, headers: VERB_HEADERS });
}
