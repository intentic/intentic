// WHERE INTENTIC OS COMES FROM. Every installed machine asks `https://intentic.dev/os/system` for its updates, an address
// that is in its read-only image and so has to outlive any host: this Worker sends each file on to where it lies today, a
// GitHub release a version (`os-<version>`) and one a channel (`os-beta`, whose files are written over by each release,
// .github/workflows/os-release.yml). Nothing here is trusted by a machine, which checks two signatures and every block.
//
//   /os/system/<channel>.json, .sig, .slh.sig   what the channel's newest release is (_hosts/os/image/feed.sh)
//   /os/system/<version>/root.img, kernel.efi,   a release's own files, which never change; the last is for PCs with an older
//                        nvidia-580.img          NVIDIA card alone
//   /os/system/arm64/...                        a separate server feed. No stick link or NVIDIA part.
//   /os/stick                                   the newest release as a USB stick's image, for a person

const GITHUB_DOWNLOAD_BASE = "https://github.com/intentic/intentic/releases/download";
// The better one first: `/os/stick` hands out a beta only while nothing is stable.
const CHANNELS = ["stable", "beta"] as const;
const CHANNEL_FILE = /^\/os\/system\/(?<arm>arm64\/)?(?<channel>stable|beta)\.(?<kind>json|sig|slh\.sig)$/u;
const RELEASE_FILE = /^\/os\/system\/(?<arm>arm64\/)?(?<version>\d+\.\d+\.\d+\.\d+)\/(?<file>root\.img|kernel\.efi|nvidia-580\.img)$/u;
const VERSION = /^\d+\.\d+\.\d+\.\d+$/u;
export const STICK_PATH = "/os/stick";

/** Where a machine's request leads, or nothing for a path that is none of the feed's. */
export function osFeedTarget(pathname: string): { readonly url: string; readonly lasts: boolean } | undefined {
    const note = CHANNEL_FILE.exec(pathname)?.groups;
    if (note !== undefined) {
        return { url: `${GITHUB_DOWNLOAD_BASE}/os-${note["arm"] ? "arm64-" : ""}${note["channel"]}/release.${note["kind"]}`, lasts: false };
    }
    const part = RELEASE_FILE.exec(pathname)?.groups;
    if (part === undefined || (part["arm"] && part["file"] === "nvidia-580.img")) {
        return undefined;
    }
    return { url: `${GITHUB_DOWNLOAD_BASE}/os-${part["arm"] ? "arm64-" : ""}${part["version"]}/${part["file"]}`, lasts: true };
}

export interface OsRelease {
    version: string;
    channel: (typeof CHANNELS)[number];
}

/** The release a person is offered: the newest stable one, else the newest beta. Nothing while there is none, or nobody answers. */
export async function newestOsRelease(fetcher: typeof fetch = fetch): Promise<OsRelease | undefined> {
    for (const channel of CHANNELS) {
        try {
            const answer = await fetcher(`${GITHUB_DOWNLOAD_BASE}/os-${channel}/release.json`, { headers: { "user-agent": "intentic-site" } });
            const note: { release?: { version?: unknown } } = answer.ok ? await answer.json() : {};
            const version = note.release?.version;
            if (typeof version === "string" && VERSION.test(version)) {
                return { version, channel };
            }
        } catch {
            // The other channel may still answer.
        }
    }
    return undefined;
}

const sentTo = (location: string, seconds: number): Response =>
    new Response(null, { status: 302, headers: { location, "cache-control": seconds === 0 ? "no-store" : `public, max-age=${seconds}` } });

/** Answers a path of Intentic OS's releases, or `undefined` when it is another's. */
export async function serveOsRelease(request: Request, url: URL, fetcher: typeof fetch = fetch): Promise<Response | undefined> {
    const target = osFeedTarget(url.pathname);
    const isStick = url.pathname.replace(/\/$/u, "") === STICK_PATH;
    if (target === undefined && !isStick) {
        return undefined;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed.\n", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    if (target !== undefined) {
        return sentTo(target.url, target.lasts ? 86_400 : 0);
    }
    const newest = await newestOsRelease(fetcher);
    if (newest !== undefined) {
        return sentTo(`${GITHUB_DOWNLOAD_BASE}/os-${newest.version}/Intentic-OS-${newest.version}.img`, 0);
    }
    return new Response("There is no release of Intentic OS to download right now.\n", {
        status: 503,
        headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
}
