// DIRECT WINDOWS INSTALLER STREAMING: Microsoft Store's EXE package validator refuses HTTP redirects, while GitHub
// Releases always answers asset URLs with a 302 to a short-lived signed S3 URL. This route gives each release an
// immutable direct URL on intentic.dev (`/releases/v<version>/Intentic-<version>-x64-setup.exe`), follows GitHub's
// redirect inside the Worker, and streams the exact signed bytes as 200 OK (or 206 Partial Content) with no redirect.
// `-x64-store-setup.exe` is the one the Store is given: the same app, with WebView2 inside (build-desktop.sh).

const RELEASE_INSTALLER_PATH =
    /^\/releases\/v(?<version>\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\/(?<fileName>Intentic-\k<version>-x64-(?:store-)?setup\.exe)$/u;
const GITHUB_DOWNLOAD_BASE = "https://github.com/intentic/intentic/releases/download";
const FORWARDED_REQUEST_HEADERS = ["range", "if-range", "if-none-match", "if-modified-since"] as const;
const FORWARDED_RESPONSE_HEADERS = ["content-length", "content-range", "etag", "last-modified"] as const;

export interface ParsedReleaseInstaller {
    readonly version: string;
    readonly fileName: string;
    readonly upstreamUrl: string;
}

/** Matches only an immutable release path whose tag version and installer filename version agree. */
export function parseReleaseInstallerPath(pathname: string): ParsedReleaseInstaller | undefined {
    const match = RELEASE_INSTALLER_PATH.exec(pathname);
    const version = match?.groups?.["version"];
    const fileName = match?.groups?.["fileName"];
    if (version === undefined || fileName === undefined) {
        return undefined;
    }
    return {
        version,
        fileName,
        upstreamUrl: `${GITHUB_DOWNLOAD_BASE}/v${version}/${fileName}`,
    };
}

/**
 * Streams a versioned Windows installer directly without redirecting, or returns `undefined` when the path is not a
 * versioned installer route.
 */
export async function serveReleaseInstaller(request: Request, url: URL, fetcher: typeof fetch = fetch): Promise<Response | undefined> {
    const parsed = parseReleaseInstallerPath(url.pathname);
    if (parsed === undefined) {
        return undefined;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed.\n", {
            status: 405,
            headers: { allow: "GET, HEAD", "content-type": "text/plain; charset=utf-8" },
        });
    }

    const upstreamHeaders = new Headers({ "user-agent": "intentic-site-worker" });
    for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) {
            upstreamHeaders.set(name, value);
        }
    }

    let upstream: Response;
    try {
        upstream = await fetcher(parsed.upstreamUrl, {
            method: request.method,
            headers: upstreamHeaders,
            redirect: "follow",
        });
    } catch {
        return new Response("Upstream release download unreachable.\n", {
            status: 502,
            headers: { "content-type": "text/plain; charset=utf-8" },
        });
    }

    if (upstream.status === 404) {
        return new Response("No such Intentic release installer.\n", {
            status: 404,
            headers: { "content-type": "text/plain; charset=utf-8" },
        });
    }
    if (!upstream.ok && upstream.status !== 206 && upstream.status !== 304) {
        return new Response(`Upstream release download answered ${upstream.status}.\n`, {
            status: 502,
            headers: { "content-type": "text/plain; charset=utf-8" },
        });
    }

    const headers = new Headers({
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${parsed.fileName}"`,
        "accept-ranges": upstream.headers.get("accept-ranges") ?? "bytes",
        "cache-control": "public, max-age=31536000, immutable",
    });
    for (const name of FORWARDED_RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) {
            headers.set(name, value);
        }
    }

    return new Response(request.method === "HEAD" || upstream.status === 304 ? null : upstream.body, {
        status: upstream.status,
        headers,
    });
}
